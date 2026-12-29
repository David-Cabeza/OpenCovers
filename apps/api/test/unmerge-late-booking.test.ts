import pg from "pg";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { guests, reservations, services, tables, venues } from "../src/db/schema";
import { mergeGuest, unmergeGuest } from "../src/lib/guests";
import { createReservation } from "../src/lib/reservations";

// The chain is read while an unmerge of a guest halfway up is stopped from outside, by a lock on the root guest.

const EVA = "eva@example.com";
const ANA = "ana@example.com";

async function seedVenue(venueId: string) {
  await db.insert(venues).values({ id: venueId, timezone: "Europe/Madrid" });
  await db.insert(services).values([{ venueId, name: "dinner", openStart: "00:00", openEnd: "23:59" }]);
  await db.insert(tables).values([{ id: "1", venueId, name: "T1", seats: 2 }]);
}

/** A booking on a night of its own, so it never competes for the table. */
async function bookOnNight(venueId: string, night: number, contact: string) {
  const created = await createReservation(
    db,
    venueId,
    {
      date: new Date(Date.UTC(2026, 10, 13 + night)).toISOString().slice(0, 10),
      time: "21:00",
      durationMinutes: 120,
      partySize: 2,
      tableIds: ["1"],
      guestName: "G",
      guestContact: contact,
    },
    `${venueId}-night-${night}`,
  );
  if (!created.ok) throw new Error(`create failed: ${created.code}`);
  return created.id;
}

/** Holds a lock on the guests from a connection of its own until `release` runs. */
async function holdGuests(venueId: string, ids: string[]) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query("begin");
  await client.query(`select 1 from guests where venue_id = $1 and id = any($2) for update`, [venueId, ids]);
  return async () => {
    await client.query("rollback");
    await client.end();
  };
}

async function waiting(): Promise<number> {
  const r = await db.execute(
    sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
  );
  return Number((r.rows[0] as { n: number }).n);
}

async function until(done: () => Promise<boolean>) {
  for (let i = 0; i < 400; i++) {
    if (await done()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out waiting for the interleaving");
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE blocked_data, sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
});

describe("a booking for a guest at the end of a chain of merges, while the merge halfway up is undone", () => {
  it("goes to the guest its contact reaches once the unmerge ends", async () => {
    const venueId = "unmerge-halfway";
    const BEA = "bea@example.com";
    await seedVenue(venueId);
    for (const [night, contact] of [EVA, BEA, ANA].entries()) await bookOnNight(venueId, night, contact);
    const rows = await db.select().from(guests).where(eq(guests.venueId, venueId));
    const [eva, bea, ana] = [EVA, BEA, ANA].map((contact) => rows.find((g) => g.email === contact)!.id);
    expect(await mergeGuest(db, venueId, eva, bea, `${venueId}-1`, "test")).toEqual({ ok: true, guestId: bea });
    expect(await mergeGuest(db, venueId, bea, ana, `${venueId}-2`, "test")).toEqual({ ok: true, guestId: ana });

    // The unmerge stops on the root with the guest halfway up already locked, and the booking queues behind it.
    const release = await holdGuests(venueId, [ana]);
    const before = await waiting();
    const undoing = unmergeGuest(db, venueId, bea, "test");
    undoing.catch(() => {});
    await until(async () => (await waiting()) === before + 1);
    const booking = bookOnNight(venueId, 3, EVA);
    booking.catch(() => {});
    await until(async () => (await waiting()) === before + 2);
    await release();

    expect(await undoing).toEqual({ ok: true, guestId: bea });
    const [made] = await db.select().from(reservations).where(eq(reservations.id, await booking));
    expect(made.guestId).toBe(bea);
    const chain = await db.select({ id: guests.id, into: guests.mergedInto }).from(guests).where(eq(guests.venueId, venueId));
    expect(new Map(chain.map((g) => [g.id, g.into]))).toEqual(new Map([[eva, bea], [bea, null], [ana, null]]));
  });
});
