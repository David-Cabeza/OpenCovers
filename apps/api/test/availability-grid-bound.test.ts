import pg from "pg";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { services, tables, venues } from "../src/db/schema";
import { getAvailability, MAX_GRID_STARTS_PER_DATE, publicDays, type OnlineRules } from "../src/lib/reservations";
import { addDays, localDateTime } from "../src/lib/time";

// C8: one availability read evaluates a bounded number of starts per date and keeps a few dates in flight, so a
// venue of many long services on a short interval cannot hold the shared pool (security audit run 2, NV-2).

const PUBLIC: OnlineRules = {
  services: null,
  weekdays: null,
  minPartySize: 1,
  maxPartySize: 20,
  leadTimeMinutes: 0,
  maxAdvanceDays: null,
  maxOpenBookingsPerContact: null,
};
const DATE = addDays(localDateTime(new Date(), "Europe/Madrid").date, 3);

let inFlight = 0;
let peak = 0;
const original = pg.Pool.prototype.query;
const patched = function (this: pg.Pool, ...args: unknown[]) {
  inFlight++;
  peak = Math.max(peak, inFlight);
  const done = () => void inFlight--;
  const result = (original as (...a: unknown[]) => unknown).apply(this, args);
  (result as Promise<unknown>).then(done, done);
  return result;
};

async function seed(id: string, names: string[]) {
  await db.insert(venues).values({ enabled: true, id, timezone: "Europe/Madrid", slotIntervalMinutes: 5 });
  for (const name of names) {
    await db.insert(services).values({ venueId: id, name, openStart: "00:00", openEnd: "00:00", maxPartySize: 6 });
  }
  await db.insert(tables).values({ id: "1", venueId: id, name: "T1", seats: 4, zone: "Room" });
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
  await seed("bound-one", ["all-day"]);
  await seed("bound-two", ["b", "a"]);
});

afterAll(() => {
  pg.Pool.prototype.query = original;
});

describe("availability grid bound", () => {
  it("leaves a 24-hour service every 5 minutes whole", async () => {
    const grid = await getAvailability(db, "bound-one", DATE, 2);
    expect(grid["all-day"]).toHaveLength(288);
  });

  it("evaluates at most the bound per date across services, the later ones by opening then name losing starts", async () => {
    const grid = await getAvailability(db, "bound-two", DATE, 2);
    expect(grid.a).toHaveLength(288);
    expect(grid.b).toHaveLength(MAX_GRID_STARTS_PER_DATE - 288);
    expect(Object.values(grid).flat().length).toBe(MAX_GRID_STARTS_PER_DATE);
  });

  it("keeps at most three dates of a public read in flight", async () => {
    const dates = Array.from({ length: 6 }, (_, i) => addDays(DATE, i));
    pg.Pool.prototype.query = patched as typeof pg.Pool.prototype.query;
    peak = 0;
    try {
      const days = await publicDays(db, "bound-one", dates, 2, PUBLIC);
      expect(days.map((d) => d.date)).toEqual(dates);
    } finally {
      pg.Pool.prototype.query = original;
    }
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(3);
  });
});
