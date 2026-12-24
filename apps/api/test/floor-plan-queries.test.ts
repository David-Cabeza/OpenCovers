import pg from "pg";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { reservations, tableAllocations, tables, venues } from "../src/db/schema";
import { getFloorPlan } from "../src/lib/reservations";

const AT = { startsAt: new Date("2027-06-12T19:00:00Z"), endsAt: new Date("2027-06-12T21:00:00Z") };

/** A venue with `count` tables, every other one held by a booking. */
async function room(venueId: string, count: number) {
  await db.insert(venues).values({ enabled: true, id: venueId, timezone: "Europe/Madrid" });
  for (let i = 0; i < count; i++) {
    const tableId = String(i);
    await db.insert(tables).values({ id: tableId, venueId, name: `T${i}`, seats: 4 });
    if (i % 2) continue;
    const reservationId = `${venueId}-${i}`;
    const row = { venueId, ...AT };
    await db
      .insert(reservations)
      .values({ ...row, id: reservationId, date: "2027-06-12", service: "dinner", zone: "", partySize: 2, status: "booked", version: 1 });
    await db.insert(tableAllocations).values({ ...row, reservationId, tableId });
  }
}

async function queriesToDraw(venueId: string) {
  const original = pg.Pool.prototype.query;
  let queries = 0;
  pg.Pool.prototype.query = function (this: pg.Pool, ...args: unknown[]) {
    queries++;
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof pg.Pool.prototype.query;
  try {
    const plan = await getFloorPlan(db, venueId, "2027-06-12", "21:30");
    return { queries, tables: plan.length, occupied: plan.filter((t) => t.occupied).length };
  } finally {
    pg.Pool.prototype.query = original;
  }
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE events, idempotency_keys, table_allocations, reservations, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
  await room("one", 1);
  await room("forty", 40);
});

describe("floor plan queries", () => {
  it("runs no more queries for more tables", async () => {
    const one = await queriesToDraw("one");
    const forty = await queriesToDraw("forty");

    expect(one).toMatchObject({ tables: 1, occupied: 1 });
    expect(forty).toMatchObject({ tables: 40, occupied: 20 });
    expect(one.queries).toBeGreaterThan(0);
    expect(forty.queries).toBe(one.queries);
  });
});
