import pg from "pg";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { guests, reservations, services, tableAllocations, tables, venues } from "../src/db/schema";
import { explainSlot, getAvailability } from "../src/lib/reservations";
import { addDays, localDateTime, toTimestamp } from "../src/lib/time";

// An availability grid reads the venue's tables and bookings once and judges every start in memory. The
// explanation of one slot reads the database for that slot, as a write does, so the two must agree on each one.

const ZONE = "Europe/Madrid";
const DATE = addDays(localDateTime(new Date(), ZONE).date, 3);
const at = (time: string) => toTimestamp(DATE, time, ZONE);

async function book(id: string, from: string, to: string, partySize: number, held: string[], guestId?: string) {
  const row = { venueId: "snap", startsAt: at(from), endsAt: at(to) };
  await db.insert(reservations).values({
    ...row,
    id,
    date: DATE,
    service: "dinner",
    zone: "",
    partySize,
    status: "booked",
    version: 1,
    guestId,
  });
  for (const tableId of held) await db.insert(tableAllocations).values({ ...row, reservationId: id, tableId });
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
  await db.insert(venues).values({
    enabled: true,
    id: "snap",
    timezone: ZONE,
    slotIntervalMinutes: 15,
    overbookingCeiling: 4,
    maxActivePerGuestPerDay: 1,
  });
  await db.insert(services).values({ venueId: "snap", name: "dinner", openStart: "18:00", openEnd: "23:00" });
  await db.insert(tables).values([
    { id: "1", venueId: "snap", name: "T1", seats: 2, zone: "Room" },
    { id: "2", venueId: "snap", name: "T2", seats: 4, zone: "Room" },
    { id: "3", venueId: "snap", name: "T3", seats: 4, zone: "Bar" },
  ]);
  await db.insert(guests).values({ id: "g", venueId: "snap", lastVisitAt: new Date() });
  await book("early", "18:00", "19:30", 6, ["1", "2"]);
  await book("bar", "19:00", "21:00", 4, ["3"]);
  await book("late", "21:00", "23:00", 4, ["2"], "g");
  await book("over", "19:30", "20:30", 3, []);
  await book("moving", "20:00", "21:00", 2, ["1"], "g");
});

describe("availability grid read once", () => {
  it("answers each slot as the explanation of that slot does", async () => {
    const seen = new Set<boolean>();
    const cases = [
      ...[1, 2, 4, 5, 11].map((partySize) => ({ partySize, reservationId: undefined, zone: undefined })),
      ...[undefined, "Room", "Bar"].flatMap((zone) =>
        [2, 4].map((partySize) => ({ partySize, reservationId: "moving", zone })),
      ),
    ];
    for (const { partySize, reservationId, zone } of cases) {
      const grid = await getAvailability(db, "snap", DATE, partySize, reservationId, zone);
      if (typeof grid === "string") throw new Error(grid);
      for (const slot of grid.dinner!) {
        const query = { date: slot.date, time: slot.time, partySize, zone, reservationId };
        const one = await explainSlot(db, "snap", query);
        expect(one, JSON.stringify(query)).toMatchObject({ available: slot.available });
        seen.add(slot.available);
      }
    }
    expect(seen.size).toBe(2);
  });

  it("runs no more queries for more starts", async () => {
    const original = pg.Pool.prototype.query;
    let queries = 0;
    pg.Pool.prototype.query = function (this: pg.Pool, ...args: unknown[]) {
      queries++;
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    } as typeof pg.Pool.prototype.query;
    try {
      await getAvailability(db, "snap", DATE, 2);
      const coarse = queries;
      await db.update(venues).set({ slotIntervalMinutes: 5 });
      queries = 0;
      await getAvailability(db, "snap", DATE, 2);
      expect(queries).toBe(coarse);
    } finally {
      pg.Pool.prototype.query = original;
    }
  });
});
