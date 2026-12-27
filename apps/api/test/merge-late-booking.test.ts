import pg from "pg";
import { and, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { guestAudit, guests, idempotencyKeys, reservations, services, tables, venues } from "../src/db/schema";
import { mergeGuest, unmergeGuest } from "../src/lib/guests";
import { createReservation } from "../src/lib/reservations";
import { erase } from "../src/lib/venue";

// A merge moves every booking of the source guest, including one that committed after the merge read its bookings and
// before it locked the guests. It locks the reservations first (the order erasure takes), so such a booking is not
// locked yet when the guests are: moving it then waits for whoever holds it, and an erasure that holds it waits for a
// reservation the merge holds (40P01). The merge starts over instead, with that booking in its first read.
// The merge is stopped from outside, after its reservation locks and before its guest locks, by a key share lock on the
// two guests (it does not block a booking, which updates the source guest without changing its key).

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

/**
 * EVA with one booking whose id sorts high, and ANA with one: a booking made later can then sort before it, which is
 * the order both the merge and the erasure lock in.
 */
async function seedGuests(prefix: string) {
  let venueId = "";
  let first = "";
  for (let n = 0; first < "8"; n++) {
    venueId = `${prefix}-${n}`;
    await seedVenue(venueId);
    first = await bookOnNight(venueId, 0, EVA);
  }
  await bookOnNight(venueId, 1, ANA);
  const rows = await db.select().from(guests).where(eq(guests.venueId, venueId));
  return {
    venueId,
    first,
    from: rows.find((g) => g.email === EVA)!.id,
    into: rows.find((g) => g.email === ANA)!.id,
  };
}

/** Holds a lock on the guests from a connection of its own until `release` runs. */
async function holdGuests(venueId: string, ids: string[], mode: "key share" | "update" = "key share") {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query("begin");
  await client.query(`select 1 from guests where venue_id = $1 and id = any($2) for ${mode}`, [venueId, ids]);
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

/** Books until a booking sorts before `first`, the one the merge (and so the erasure) locks last. */
async function bookBefore(venueId: string, first: string): Promise<string[]> {
  const made: string[] = [];
  for (let night = 2; !made.some((id) => id < first); night++) made.push(await bookOnNight(venueId, night, EVA));
  return made;
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE blocked_data, sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
});

describe("a merge with a booking made after it read the source guest's bookings", () => {
  it("moves it with the rest, and a repeat of the merge changes nothing", async () => {
    const { venueId, first, from, into } = await seedGuests("merge-late-moved");
    const release = await holdGuests(venueId, [from, into]);
    const before = await waiting();
    const merging = mergeGuest(db, venueId, from, into, `${venueId}-merge`, "test");
    merging.catch(() => {});
    await until(async () => (await waiting()) > before);
    const late = await bookBefore(venueId, first);
    await release();

    expect(await merging).toEqual({ ok: true, guestId: into });

    const held = await db
      .select({ id: reservations.id, guestId: reservations.guestId })
      .from(reservations)
      .where(and(eq(reservations.venueId, venueId), eq(reservations.erased, false)));
    expect(held.filter((r) => r.guestId === from)).toEqual([]);
    const movedIds = held.filter((r) => r.guestId === into).map((r) => r.id);
    expect(movedIds).toEqual(expect.arrayContaining([first, ...late]));
    expect(movedIds).toHaveLength(late.length + 2);
    const [entry] = await db.select().from(guestAudit).where(and(eq(guestAudit.guestId, from), eq(guestAudit.action, "merged")));
    expect([...(entry.reservationIds ?? [])].sort()).toEqual([first, ...late].sort());
    const [source] = await db.select().from(guests).where(eq(guests.id, from));
    expect(source.mergedInto).toBe(into);
    expect(await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, `${venueId}-merge`))).toHaveLength(1);

    expect(await mergeGuest(db, venueId, from, into, `${venueId}-merge`, "test")).toEqual({ ok: true, guestId: into });
    expect(await db.select().from(guestAudit).where(and(eq(guestAudit.guestId, from), eq(guestAudit.action, "merged")))).toHaveLength(1);
  });

  it("settles against an erasure of the guest that holds that booking, without a deadlock", async () => {
    const { venueId, first, from, into } = await seedGuests("merge-late-erase");
    const release = await holdGuests(venueId, [from, into]);
    let before = await waiting();
    const merging = mergeGuest(db, venueId, from, into, `${venueId}-merge`, "test");
    merging.catch(() => {});
    await until(async () => (await waiting()) > before);
    const late = await bookBefore(venueId, first);
    // The erasure locks the late booking, then waits for the first one, which the merge holds.
    before = await waiting();
    const erasing = erase(db, venueId, from);
    erasing.catch(() => {});
    await until(async () => (await waiting()) > before);
    await release();

    const results = await Promise.allSettled([merging, erasing]);
    const failed = results.flatMap((r) => (r.status === "rejected" ? [`${(r.reason as { cause?: { code?: string } }).cause?.code}: ${String(r.reason)}`] : []));
    expect(failed).toEqual([]);
    const [merged, erased] = results.map((r) => (r as PromiseFulfilledResult<unknown>).value);
    expect(erased).toMatchObject({ erasedReservations: late.length + 1, erasedGuests: 1 });
    // The erasure won: the guest is gone, so the merge started over and found nothing to merge, and wrote nothing.
    expect(merged).toEqual({ ok: false, code: "guest_not_found" });
    expect(await db.select().from(guestAudit).where(and(eq(guestAudit.venueId, venueId), eq(guestAudit.action, "merged")))).toEqual([]);
    expect(await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, `${venueId}-merge`))).toEqual([]);
    const live = await db
      .select({ contact: reservations.guestContact })
      .from(reservations)
      .where(and(eq(reservations.venueId, venueId), eq(reservations.erased, false)));
    expect(live).toEqual([{ contact: ANA }]);
  });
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
    const release = await holdGuests(venueId, [ana], "update");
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
