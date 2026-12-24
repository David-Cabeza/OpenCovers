// The one case of turn times the API cannot make: a create takes no duration. The rest, with the party size limits, is
// in contract/turn-times-party-limits.test.ts.
import { sql } from "drizzle-orm";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { createReservation } from "../src/lib/reservations";

const DATE = "2026-11-12";
const VENUE = "tt-explicit";

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
});

afterEach(() => vi.useRealTimers());

it("lets an explicit duration win over the turn time", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
  await db.insert(venues).values({ enabled: true, id: VENUE, timezone: "Europe/Madrid", turnTimes: [{ upTo: 8, minutes: 150 }] });
  await db.insert(services).values({ venueId: VENUE, name: "dinner", openStart: "19:00", openEnd: "23:00" });
  await db.insert(tables).values({ id: "1", venueId: VENUE, name: "T1", seats: 10 });
  await addKey(db, `read-${VENUE}`, "reader", [VENUE], "read");

  const input = { date: DATE, time: "20:00", durationMinutes: 60, partySize: 8 };
  expect((await createReservation(db, VENUE, input, "explicit-1")).ok).toBe(true);

  const res = await app.request(`/v1/venues/${VENUE}/availability?date=${DATE}&partySize=1`, {
    headers: { apikey: `read-${VENUE}` },
  });
  const { availability } = (await res.json()) as { availability: Record<string, { time: string; available: boolean }[]> };
  const free = Object.values(availability).flat().filter((s) => s.available && s.time > "20:00");
  expect(free.map((s) => s.time).sort()[0]).toBe("21:00");
});
