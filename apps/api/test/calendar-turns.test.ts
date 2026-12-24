import pg from "pg";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { services, tables, venues } from "../src/db/schema";
import { getAvailability, publicDays } from "../src/lib/reservations";
import { addDays, localDateTime } from "../src/lib/time";

// A calendar is computed in memory once its bookings are read. It hands the event loop back between starts, so that
// other requests are answered meanwhile. Computed in one go, or a date at a time, it holds them all up.

const VENUE = "turns";
const ZONE = "Europe/Madrid";
const DATE = addDays(localDateTime(new Date(), ZONE).date, 3);

/** The turns the event loop took while `read` computed, from the answer of its last query on. */
async function turnsAfterReading<T>(read: () => Promise<T>) {
  const original = pg.Pool.prototype.query;
  let turns = 0;
  let reading = true;
  const tick = () => {
    turns++;
    if (reading) setImmediate(tick);
  };
  pg.Pool.prototype.query = async function (this: pg.Pool, ...args: unknown[]) {
    const answer = await (original as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    turns = 0;
    return answer;
  } as unknown as typeof pg.Pool.prototype.query;
  try {
    setImmediate(tick);
    const result = await read();
    return { result, turns };
  } finally {
    reading = false;
    pg.Pool.prototype.query = original;
  }
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE events, idempotency_keys, table_allocations, reservations, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
  await db.insert(venues).values({ enabled: true, id: VENUE, timezone: ZONE, slotIntervalMinutes: 15 });
  await db.insert(services).values({ venueId: VENUE, name: "all day", openStart: "12:00", openEnd: "23:00" });
  await db.insert(tables).values({ id: "1", venueId: VENUE, name: "T1", seats: 4 });
});

describe("the turns a calendar read gives to other requests", () => {
  it("gives one for every start of a day", async () => {
    const { result, turns } = await turnsAfterReading(() => getAvailability(db, VENUE, DATE, 2));

    const starts = Object.values(result).flat().length;
    expect(starts).toBe(44);
    expect(turns).toBeGreaterThanOrEqual(starts);
  });

  it("keeps giving them across the dates of the public calendar, which computes three at a time", async () => {
    const rules = {
      services: null,
      weekdays: null,
      minPartySize: 1,
      maxPartySize: 8,
      leadTimeMinutes: 0,
      maxAdvanceDays: null,
      maxOpenBookingsPerContact: null,
    };
    const dates = Array.from({ length: 6 }, (_, i) => addDays(DATE, i));

    const { result, turns } = await turnsAfterReading(() => publicDays(db, VENUE, dates, 2, rules));

    expect(result.map((day) => day.status)).toEqual(dates.map(() => "available"));
    expect(turns).toBeGreaterThanOrEqual((dates.length * 44) / 3);
  });
});
