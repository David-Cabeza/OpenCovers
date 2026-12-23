import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { events, services, tables, venues } from "../src/db/schema";
import { createReservation } from "../src/lib/reservations";
import { runRetention } from "../src/lib/retention";
import {
  PARK,
  dropParkTrigger,
  holdPark,
  installPruneParkTrigger,
  parked,
  waitUntil,
  waitingOnParked,
} from "./event-park";

const VENUE = "prune-twice";
const DAY_MS = 86_400_000;

async function book(table: string, actor: string) {
  const res = await createReservation(
    db,
    VENUE,
    { date: "2027-01-01", time: "20:00", durationMinutes: 120, partySize: 2, tableIds: [table], origin: { channel: "api", actor } },
    `${VENUE}-${table}`,
  );
  if (!res.ok) throw new Error(`booking failed: ${res.code}`);
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(sql`TRUNCATE TABLE venues, idempotency_keys RESTART IDENTITY CASCADE`);
  await db.insert(venues).values({ enabled: true, id: VENUE, timezone: "Europe/Madrid", retentionDays: 30 });
  await db.insert(services).values([{ venueId: VENUE, name: "all", openStart: "00:00", openEnd: "24:00" }]);
  await db.insert(tables).values(["1", "2", "3"].map((id) => ({ id, venueId: VENUE, name: `T${id}`, seats: 4 })));
  await installPruneParkTrigger();
});

afterAll(dropParkTrigger);

describe("two retention runs that prune the same events at once", () => {
  it("both finish without a failed step, and only the expired events are gone", async () => {
    // Events 1 and 2 are past the retention period, and event 3 is inside it.
    await book("1", PARK);
    await book("2", PARK);
    await db.update(events).set({ occurredAt: new Date(Date.now() - 31 * DAY_MS) }).where(eq(events.venueId, VENUE));
    await book("3", "x");

    const hold = await holdPark();
    const first = runRetention(db);
    await waitUntil(async () => (await parked()) === 1, "the first run to stop inside its prune");
    const second = runRetention(db);
    await waitUntil(async () => (await waitingOnParked()) === 1, "the second run to wait for the first");
    await hold.release();
    const results = await Promise.all([first, second]);

    expect(results.map((r) => r.failures)).toEqual([[], []]);
    const left = await db.select({ seq: events.seq }).from(events).where(eq(events.venueId, VENUE));
    expect(left).toEqual([{ seq: 3 }]);
    const [venue] = await db.select({ watermark: venues.eventsWatermark }).from(venues).where(eq(venues.id, VENUE));
    expect(venue.watermark).toBe(2);
  });
});
