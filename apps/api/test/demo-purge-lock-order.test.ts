import { sql } from "drizzle-orm";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { demoSandboxes, services, tables, user, venueMemberships, venues } from "../src/db/schema";
import { purgeVenue } from "../src/demo/purge";
import { createInvitation } from "../src/lib/invitations";
import { createReservation } from "../src/lib/reservations";
import { mintLink, reissueLink } from "../src/lib/self-service";
import { addDays, localDateTime } from "../src/lib/time";

// A sandbox can be in use while it goes. A write that holds a row of the venue may still need the venue row for a
// foreign-key check, so a purge that holds the venue row FOR UPDATE and then waits for that row closes a cycle
// (Postgres aborts one side with 40P01). A lock held from outside stops the write where the two cross.

const date = addDays(localDateTime(new Date(), "Europe/Madrid").date, 5);

async function sandbox(venueId: string) {
  const owner = `${venueId}-owner`;
  const email = `${owner}@example.com`;
  await db.insert(venues).values({ id: venueId, timezone: "Europe/Madrid", enabled: true });
  await db.insert(services).values({ venueId, name: "dinner", openStart: "18:00", openEnd: "23:59" });
  await db.insert(tables).values({ id: "t1", venueId, name: "t1", seats: 4 });
  await db.insert(user).values({ id: owner, name: owner, email, emailVerified: false, createdAt: new Date(), updatedAt: new Date() });
  await db.insert(venueMemberships).values({ userId: owner, venueId, role: "admin" });
  await db.insert(demoSandboxes).values({ userId: owner, venueId, normalizedEmail: email });
  return owner;
}

async function waiting(): Promise<number> {
  const r = await db.execute(
    sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
  );
  return Number((r.rows[0] as { n: number }).n);
}

const pause = () => new Promise((r) => setTimeout(r, 10));

function start(call: Promise<unknown>) {
  let done = false;
  const outcome = call.then(
    () => "ok",
    (error: { cause?: { code?: string } }) => error.cause?.code ?? String(error),
  );
  void outcome.then(() => (done = true));
  return { outcome, done: () => done };
}

async function stopped(writer: { done: () => boolean }) {
  for (let i = 0; i < 400; i++) {
    if ((await waiting()) >= 1) return;
    if (writer.done()) throw new Error("the writer did not stop at the outside lock");
    await pause();
  }
  throw new Error("timed out waiting for the writer");
}

/** Gives the purge time to reach the writer's lock. It may wait there, or let go and try again later. */
async function reached(purge: { done: () => boolean }) {
  for (let i = 0; i < 50; i++) {
    if (purge.done() || (await waiting()) >= 2) return;
    await pause();
  }
}

async function outsideLock(statement: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query("begin");
  await client.query(statement, values);
  return async () => {
    await client.query("rollback");
    await client.end();
  };
}

async function rowsOf(venueId: string) {
  const r = await db.execute(sql`
    select (select count(*) from venues where id = ${venueId})::int as venues,
      (select count(*) from reservations where venue_id = ${venueId})::int as reservations,
      (select count(*) from self_service_links where venue_id = ${venueId})::int as links,
      (select count(*) from invitations where venue_id = ${venueId})::int as invitations`);
  return r.rows[0];
}

const NOTHING = { venues: 0, reservations: 0, links: 0, invitations: 0 };

beforeAll(async () => {
  await migrateDb();
});

describe("purging a sandbox while a write is in flight in it", () => {
  it("settles a link reissue, which holds the reservation, without a deadlock", async () => {
    const venueId = "purge-reissue";
    await sandbox(venueId);
    const booking = { date, time: "19:00", durationMinutes: 60, partySize: 2, tableIds: ["t1"], guestName: "G", guestContact: "g@example.com" };
    const made = await createReservation(db, venueId, booking, "purge-reissue-create");
    if (!made.ok) throw new Error(made.code);
    const link = await db.transaction((tx) => mintLink(tx, venueId, made.id, new Date(Date.now() + 86_400_000)));

    // The reissue has locked the reservation and waits here, before it writes the new link.
    const release = await outsideLock("select 1 from self_service_links where id = $1 for update", [link.token.split(".")[0]]);
    const reissuing = start(reissueLink(db, venueId, made.id, "purge-reissue-again"));
    await stopped(reissuing);
    const purging = start(purgeVenue(db, venueId));
    await reached(purging);
    await release();

    expect([await reissuing.outcome, await purging.outcome]).toEqual(["ok", "ok"]);
    expect(await rowsOf(venueId)).toEqual(NOTHING);
  });

  it("settles a new invitation, which holds the inviter's membership, without a deadlock", async () => {
    const venueId = "purge-invite";
    const owner = await sandbox(venueId);

    // The invitation has locked the membership and waits here, before it writes the row that references the venue.
    const release = await outsideLock("lock table invitations in share mode");
    const inviting = start(createInvitation(db, venueId, owner, { role: "write" }));
    await stopped(inviting);
    const purging = start(purgeVenue(db, venueId));
    await reached(purging);
    await release();

    expect([await inviting.outcome, await purging.outcome]).toEqual(["ok", "ok"]);
    expect(await rowsOf(venueId)).toEqual(NOTHING);
  });
});
