// Deadlocks the lock-order check found that stay open. The ones fixed have their own tests (erasure-lock-order,
// merge-late-booking, merge-chain-lock-order, webhook-lock-order, invitation-redeem-lock-order, demo-purge-lock-order).
// A lock held from outside stops the writers where they cross; PostgreSQL then shows the deadlock.
import pg from "pg";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { reservations, services, tables, venues, guests } from "../src/db/schema";
import { backfillGuests } from "../src/lib/guests";
import { erase } from "../src/lib/venue";
import { createReservation } from "../src/lib/reservations";
import { addDays, localDateTime } from "../src/lib/time";
import { addWaitlist } from "../src/lib/waitlist";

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

describe("deadlocks behind the lock order that are still open", () => {
  // `it.fails` passes while the deadlock is there and fails once it is fixed: then turn it into `it` and drop the entry
  // in ACCEPTED (test/lock-order.ts).
  // backfillGuests runs from `db:migrate`, so this needs a migration run against a database that is being written.
  it.fails("the guest backfill against an erasure by contact", async () => {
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

});
