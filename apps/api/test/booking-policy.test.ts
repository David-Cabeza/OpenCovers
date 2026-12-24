import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";

// What a contract case cannot hold (contract/booking-policy.test.ts): a write past the API, and a booking for a day
// gone by, which no decision has made part of the contract.
const NOON_MADRID = new Date("2026-11-10T12:00:00Z");
const YESTERDAY = "2026-11-09";
const VENUE = "bp";

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
  // With a horizon, so that a rule which closes gone days only where one is set is caught too.
  await db.insert(venues).values({ enabled: true, id: VENUE, timezone: "Europe/Madrid", maxAdvanceDays: 4 });
  await db.insert(services).values({ venueId: VENUE, name: "dinner", openStart: "19:00", openEnd: "23:00" });
  await db.insert(tables).values({ id: "1", venueId: VENUE, name: "T1", seats: 4 });
  await addKey(db, `write-${VENUE}`, "writer", [VENUE], "write");
});

afterEach(() => vi.useRealTimers());

const call = (path: string, body?: unknown) =>
  app.request(`/v1/venues/${VENUE}${path}`, {
    method: body ? "POST" : "GET",
    headers: { apikey: `write-${VENUE}`, "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    body: body ? JSON.stringify(body) : undefined,
  });

it("keeps the database bound when the application is bypassed", async () => {
  await expect(db.update(venues).set({ maxAdvanceDays: -1 }).where(eq(venues.id, VENUE))).rejects.toThrow();
  await expect(db.update(venues).set({ maxActivePerGuestPerDay: 0 }).where(eq(venues.id, VENUE))).rejects.toThrow();
});

describe("create, availability and the explanation agree", () => {
  it("on a day gone by", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOON_MADRID);
    const explained = await (await call(`/availability/explain?date=${YESTERDAY}&time=19:00&partySize=2`)).json();
    expect(explained.available).toBe(true);
    const { availability } = await (await call(`/availability?date=${YESTERDAY}&partySize=2`)).json();
    expect(availability.dinner.find((s: { time: string }) => s.time === "19:00").available).toBe(true);
    expect((await call("/reservations", { date: YESTERDAY, time: "19:00", partySize: 2 })).status).toBe(200);
  });
});
