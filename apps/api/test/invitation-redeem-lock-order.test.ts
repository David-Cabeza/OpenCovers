import { and, eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { apiKeys, grants, invitations, user, venueMemberships, venues } from "../src/db/schema";
import { createInvitation, redeemInvitation } from "../src/lib/invitations";
import { changeMemberRole, removeMember } from "../src/lib/members";

// Removal and demotion lock a venue's admin rows and then revoke the invitations the person issued (ADR-0011). A
// redemption claims an invitation and writes the redeemer's membership, so it takes that membership first: the other
// way round, an admin redeeming closed a cycle with them (Postgres aborts one side with 40P01). Each case stops one
// writer half way, starts the other, and lets the first one go.

const PAUSE_KEY = 4711;

const losingAdmin = [
  ["demotion", (venueId: string) => changeMemberRole(db, venueId, `${venueId}-boss`, `${venueId}-inviter`, "read")],
  ["removal", (venueId: string) => removeMember(db, venueId, `${venueId}-boss`, `${venueId}-inviter`)],
] as const;

async function account(id: string) {
  await db.insert(user).values({ id, name: id, email: `${id}@example.com`, emailVerified: false, createdAt: new Date(), updatedAt: new Date() });
  return { id, email: `${id}@example.com` };
}

/** A venue with three admins (`boss`, `inviter`, `redeemer`), and an account that is not a member (`newcomer`). */
async function venue(venueId: string) {
  await db.insert(venues).values({ id: venueId, timezone: "Europe/Madrid" });
  const accounts = await Promise.all(["boss", "inviter", "redeemer", "newcomer"].map((name) => account(`${venueId}-${name}`)));
  const [boss, inviter, redeemer, newcomer] = accounts as [(typeof accounts)[number], (typeof accounts)[number], (typeof accounts)[number], (typeof accounts)[number]];
  await db.insert(venueMemberships).values([boss, inviter, redeemer].map((a) => ({ userId: a.id, venueId, role: "admin" })));
  return { inviter, redeemer, newcomer };
}

async function invite(venueId: string, invitedBy: string) {
  const made = await createInvitation(db, venueId, invitedBy, { role: "write" });
  if (!("token" in made)) throw new Error(made.code);
  return made.token;
}

const roleOf = async (venueId: string, userId: string) =>
  (await db.select().from(venueMemberships).where(and(eq(venueMemberships.venueId, venueId), eq(venueMemberships.userId, userId))))[0]?.role ?? null;

const invitationsOf = (venueId: string) => db.select().from(invitations).where(eq(invitations.venueId, venueId));

async function blocked(n: number) {
  for (let i = 0; i < 400; i++) {
    const r = await db.execute(
      sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
    );
    if (Number((r.rows[0] as { n: number }).n) >= n) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`never saw ${n} waiters`);
}

function start<T>(call: Promise<T>) {
  return call.then(
    (value) => ({ value, error: "" }),
    (error: { cause?: { code?: string } }) => ({ value: undefined, error: error.cause?.code ?? String(error) }),
  );
}

/** Starts `first` and, once it has stopped at the lock taken from outside, `second`. Then the outside lock frees. */
async function cross<A, B>(statement: string, values: unknown[], first: () => Promise<A>, second: () => Promise<B>) {
  const outside = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await outside.connect();
  try {
    await outside.query("begin");
    await outside.query(statement, values);
    const one = start(first());
    await blocked(1);
    const two = start(second());
    await blocked(2);
    await outside.query("rollback");
    return [await one, await two] as const;
  } finally {
    await outside.end();
  }
}

/** The triggers below stop a write after it changed an invitation, while another session holds this. */
const pauseOnInvitation = [`select pg_advisory_xact_lock(${PAUSE_KEY})`, []] as const;

beforeAll(async () => {
  await migrateDb();
  await db.execute(sql`TRUNCATE TABLE idempotency_keys, invitations, "user", venue_memberships, grants, api_keys, venues RESTART IDENTITY CASCADE`);
  await db.execute(sql.raw(`create or replace function pause_invitation() returns trigger language plpgsql as
    $$ begin perform pg_advisory_xact_lock(${PAUSE_KEY}); return new; end $$`));
  await db.execute(sql`create trigger pause_invitation after update on invitations for each row
    when (new.redeemed_at is distinct from old.redeemed_at or new.revoked_at is distinct from old.revoked_at)
    execute function pause_invitation()`);
});

afterAll(async () => {
  await db.execute(sql`drop trigger if exists pause_invitation on invitations`);
  await db.execute(sql`drop function if exists pause_invitation`);
});

describe.each(losingAdmin)("an invitation redeemed against the %s of who issued it", (kind, lose) => {
  it("settles both without a deadlock when an admin redeems first", async () => {
    const venueId = `${kind}-redeem-first`;
    const { inviter, redeemer } = await venue(venueId);
    const token = await invite(venueId, inviter.id);

    const [redeemed, lost] = await cross(...pauseOnInvitation, () => redeemInvitation(db, token, redeemer), () => lose(venueId));

    expect(redeemed).toEqual({ error: "", value: { venueId, role: "write" } });
    expect(lost).toMatchObject({ error: "", value: { ok: true } });
    // Redeemed before the person lost admin, so it was no longer pending and stays as it was.
    expect(await invitationsOf(venueId)).toMatchObject([{ redeemedBy: redeemer.id, revokedAt: null }]);
  });

  it.each(["redeemer", "newcomer"] as const)("refuses the %s who redeems once the invitation is being revoked", async (who) => {
    const venueId = `${kind}-revoked-${who}`;
    const people = await venue(venueId);
    const token = await invite(venueId, people.inviter.id);
    const before = await roleOf(venueId, people[who].id);

    const [lost, redeemed] = await cross(...pauseOnInvitation, () => lose(venueId), () => redeemInvitation(db, token, people[who]));

    expect(lost).toMatchObject({ error: "", value: { ok: true } });
    expect(redeemed).toEqual({ error: "", value: null });
    expect(await roleOf(venueId, people[who].id)).toBe(before);
    expect(await invitationsOf(venueId)).toMatchObject([{ redeemedAt: null, revokedAt: expect.any(Date) }]);
  });

  it("refuses an admin who redeems after the admin rows are taken and before the invitation is revoked", async () => {
    const venueId = `${kind}-not-yet-revoked`;
    const { inviter, redeemer } = await venue(venueId);
    const token = await invite(venueId, inviter.id);
    // A key the inviter gave: revoking it comes before revoking the invitations, and stops on the outside lock.
    await db.insert(apiKeys).values({ hash: venueId, principal: "p", role: "write", createdBy: inviter.id });
    await db.insert(grants).values({ keyHash: venueId, venueId, grantedBy: inviter.id });

    const [lost, redeemed] = await cross(
      "select 1 from grants where venue_id = $1 for update",
      [venueId],
      () => lose(venueId),
      () => redeemInvitation(db, token, redeemer),
    );

    expect(lost).toMatchObject({ error: "", value: { ok: true } });
    expect(redeemed).toEqual({ error: "", value: null });
    expect(await invitationsOf(venueId)).toMatchObject([{ redeemedAt: null, revokedAt: expect.any(Date) }]);
  });
});

describe("one account redeeming two invitations at once", () => {
  it("settles both without a deadlock", async () => {
    const venueId = "two-invitations";
    const { inviter, redeemer } = await venue(venueId);
    const [one, two] = [await invite(venueId, inviter.id), await invite(venueId, inviter.id)];

    const results = await cross(...pauseOnInvitation, () => redeemInvitation(db, one, redeemer), () => redeemInvitation(db, two, redeemer));

    const redeemed = { error: "", value: { venueId, role: "write" } };
    expect(results).toEqual([redeemed, redeemed]);
  });
});
