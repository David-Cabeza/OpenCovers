// Pairs of writers that take two locks in opposite orders, where PostgreSQL shows the deadlock. test/lock-order.ts found
// the paths of the first five; the last is an order between two rows of one table, which that check cannot see, and
// property 7 found it. Each test asks for what must hold once the path is fixed, so each fails with 40P01 until then.
// A lock held from outside stops the writers where they cross.
import pg from "pg";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { demoSandboxes, guests, reservations, services, tables, user, venueMemberships, venues } from "../src/db/schema";
import { purgeVenue } from "../src/demo/purge";
import { backfillGuests, mergeGuest } from "../src/lib/guests";
import { createInvitation, redeemInvitation } from "../src/lib/invitations";
import { changeMemberRole } from "../src/lib/members";
import { createReservation } from "../src/lib/reservations";
import { mintLink, reissueLink } from "../src/lib/self-service";
import { transferCreator } from "../src/lib/signup";
import { addDays, localDateTime } from "../src/lib/time";
import { erase } from "../src/lib/venue";
import { addWaitlist } from "../src/lib/waitlist";
import { createWebhook } from "../src/lib/webhooks";

beforeAll(async () => {
  await migrateDb();
});

const date = addDays(localDateTime(new Date(), "Europe/Madrid").date, 5);

const codeOf = (error: unknown): string => {
  const e = error as { code?: string; cause?: unknown; message?: string };
  return e?.code ?? (e?.cause ? codeOf(e.cause) : String(e?.message));
};

/** A writer under way: `outcome` is "ok" or the database's error code. */
function start(writer: Promise<unknown>) {
  const state = { done: false, outcome: writer.then(() => "ok", codeOf) };
  void state.outcome.then(() => (state.done = true));
  return state;
}

/** Waits until `n` sessions wait for a lock, or `writer` has settled: a fixed path may not wait at all. */
async function blocked(n: number, writer: { done: boolean }) {
  for (let i = 0; i < 400; i++) {
    const r = await db.execute(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
    if (writer.done || Number((r.rows[0] as { n: number }).n) >= n) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`never saw ${n} waiters`);
}

async function gate(statement: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query("begin");
  await client.query(statement, values);
  return async () => {
    await client.query("rollback");
    await client.end();
  };
}

async function venueWith(id: string) {
  await db.insert(venues).values({ enabled: true, id, timezone: "Europe/Madrid" });
  await db.insert(services).values({ venueId: id, name: "dinner", openStart: "18:00", openEnd: "23:59" });
  await db.insert(tables).values(["t1", "t2", "t3", "t4"].map((t) => ({ id: t, venueId: id, name: t, seats: 4 })));
}

const account = (id: string) => ({ id, name: id, email: `${id}@example.com`, emailVerified: false, createdAt: new Date(), updatedAt: new Date() });

async function book(venue: string, contact: string, table: string, key: string) {
  const booking = { date, time: "19:00", durationMinutes: 60, partySize: 2, tableIds: [table], guestName: "G", guestContact: contact };
  const made = await createReservation(db, venue, booking, key);
  if (!made.ok) throw new Error(made.code);
  return made.id;
}

const guestIdOf = async (venue: string, email: string) => (await db.select().from(guests).where(eq(guests.venueId, venue))).find((g) => g.email === email)!.id;

describe("deadlocks behind the lock order", () => {
  it("erasure against a merge, with a booking made between the erasure's two passes", async () => {
    const venue = "deadlock-erase-merge";
    await venueWith(venue);
    const old = await book(venue, "g@example.com", "t1", "a");
    await book(venue, "h@example.com", "t2", "b");
    const [from, into] = [await guestIdOf(venue, "g@example.com"), await guestIdOf(venue, "h@example.com")];
    const added = await addWaitlist(db, venue, { partySize: 2, guestName: "G", guestContact: "g@example.com" });
    if (!added.ok) throw new Error("waitlist add failed");
    // Stops the erasure after its reservation locks and before its guest locks.
    const release = await gate("select 1 from waitlist where id = $1 for update", [added.id]);
    const erasing = start(erase(db, venue, from));
    await blocked(1, erasing);
    // The merge locks reservations by id, so the new booking has to sort before the one the erasure holds.
    let late: string | undefined;
    for (let i = 0; !late; i++) {
      await db.execute(sql`delete from table_allocations where venue_id = ${venue} and table_id = 't3'`);
      const made = await book(venue, "g@example.com", "t3", `late-${i}`);
      if (made < old) late = made;
    }
    const merging = start(mergeGuest(db, venue, from, into, "merge", "staff"));
    await blocked(2, merging);
    await release();
    expect([await erasing.outcome, await merging.outcome]).toEqual(["ok", "ok"]);
  });

  it("purging a demo sandbox against a link reissue in it", async () => {
    const venue = "deadlock-purge";
    await venueWith(venue);
    await db.insert(user).values(account("purge-owner"));
    await db.insert(demoSandboxes).values({ userId: "purge-owner", venueId: venue, normalizedEmail: "purge-owner@example.com" });
    const id = await book(venue, "p@example.com", "t1", "a");
    const link = await db.transaction((tx) => mintLink(tx, venue, id, new Date(Date.now() + 86_400_000)));
    // Stops the reissue after it locked the reservation and before it writes the new link.
    const release = await gate("select 1 from self_service_links where id = $1 for update", [link.token.split(".")[0]]);
    const reissuing = start(reissueLink(db, venue, id, "reissue"));
    await blocked(1, reissuing);
    const purging = start(purgeVenue(db, venue));
    await blocked(2, purging);
    await release();
    expect([await reissuing.outcome, await purging.outcome]).toEqual(["ok", "ok"]);
  });

  it("adding a webhook against handing over the owner mark", async () => {
    const venue = "deadlock-webhook";
    await venueWith(venue);
    await db.insert(user).values([{ ...account("owner"), firstSignup: true }, account("heir")]);
    await db.insert(venueMemberships).values([
      { userId: "owner", venueId: venue, role: "admin" },
      { userId: "heir", venueId: venue, role: "admin" },
    ]);
    // Stops the webhook write after its venue lock.
    const release = await gate("lock table webhook_endpoints in share mode");
    const policy = { allowInsecure: false, resolveHost: async () => [{ address: "93.184.216.34", family: 4 as const }] };
    const adding = start(createWebhook(db, venue, "https://example.com/hook", policy, "owner"));
    await blocked(1, adding);
    const handing = start(transferCreator(db, "owner", "heir"));
    await blocked(2, handing);
    await release();
    expect([await adding.outcome, await handing.outcome]).toEqual(["ok", "ok"]);
  });

  it("an admin redeeming an invitation against the demotion of who issued it", async () => {
    const venue = "deadlock-invite";
    await venueWith(venue);
    await db.insert(user).values([account("boss"), account("inviter"), account("zed")]);
    await db.insert(venueMemberships).values(["boss", "inviter", "zed"].map((userId) => ({ userId, venueId: venue, role: "admin" })));
    const made = await createInvitation(db, venue, "inviter", { role: "write" });
    if (!("token" in made)) throw new Error(made.code);
    // Stops the redemption after it claimed the invitation and before it writes the membership.
    await db.execute(sql`create or replace function hold_redeem() returns trigger language plpgsql as $$
      begin perform pg_advisory_xact_lock(4711); return new; end $$`);
    await db.execute(sql`create trigger hold_redeem after update on invitations for each row
      when (new.redeemed_at is not null) execute function hold_redeem()`);
    try {
      const release = await gate("select pg_advisory_xact_lock(4711)");
      const redeeming = start(redeemInvitation(db, made.token, { id: "zed", email: "zed@example.com" }));
      await blocked(1, redeeming);
      const demoting = start(changeMemberRole(db, venue, "boss", "inviter", "read"));
      await blocked(2, demoting);
      await release();
      expect([await redeeming.outcome, await demoting.outcome]).toEqual(["ok", "ok"]);
    } finally {
      await db.execute(sql`drop trigger hold_redeem on invitations`);
      await db.execute(sql`drop function hold_redeem`);
    }
  });

  // backfillGuests runs from `db:migrate`, so this needs a migration run against a database that is being written.
  it("the guest backfill against an erasure by contact", async () => {
    const venue = "deadlock-backfill";
    await venueWith(venue);
    const id = await book(venue, "b@example.com", "t1", "a");
    await db.update(reservations).set({ guestId: null }).where(eq(reservations.id, id));
    const added = await addWaitlist(db, venue, { partySize: 2, guestName: "B", guestContact: "b@example.com" });
    if (!added.ok) throw new Error("waitlist add failed");
    const release = await gate("select 1 from waitlist where id = $1 for update", [added.id]);
    const erasing = start(erase(db, venue, "b@example.com"));
    await blocked(1, erasing);
    const filling = start(backfillGuests(db));
    await blocked(2, filling);
    await release();
    expect([await erasing.outcome, await filling.outcome]).toEqual(["ok", "ok"]);
  });

  // Erasure locks a merged chain child first (ADR-0026), a merge locks its two guests in id order. A merge sent again
  // locks both before it sees that it already ran, so the two cross when the child's id is the larger one.
  it("an erasure against a repeated merge of the guests it erases", async () => {
    const venue = "deadlock-guest-rows";
    await venueWith(venue);
    await book(venue, "g@example.com", "t1", "a");
    await book(venue, "h@example.com", "t2", "b");
    const [root, child] = [await guestIdOf(venue, "g@example.com"), await guestIdOf(venue, "h@example.com")].sort() as [string, string];
    const merged = await mergeGuest(db, venue, child, root, "merge", "staff");
    if (!merged.ok) throw new Error(merged.code);
    // The erasure waits for the child first; the repeated merge takes the root and then waits behind it for the child.
    const release = await gate("select 1 from guests where id = $1 for key share", [child]);
    const erasing = start(erase(db, venue, root));
    await blocked(1, erasing);
    const repeating = start(mergeGuest(db, venue, child, root, "merge", "staff"));
    await blocked(2, repeating);
    await release();
    expect([await erasing.outcome, await repeating.outcome]).toEqual(["ok", "ok"]);
  });
});
