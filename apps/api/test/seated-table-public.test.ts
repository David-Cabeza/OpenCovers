// C156 on the public channel: the booking page offers no table where people still sit, and books none.
import { sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.PUBLIC_CHALLENGE_SECRET = "test-secret-for-the-seated-table-bookings-1234";
  process.env.PUBLIC_POW_DIFFICULTY = "0";
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { challengeConfigFromEnv, issueChallenge, solve } from "../src/lib/public-challenge";

const VENUE = "seated-public";
const ADMIN = "seated-public-admin";
const DATE = "2027-06-12";
const config = challengeConfigFromEnv();
// The verifier keeps the real clock, which the faked `Date` does not move.
const REAL_START = Date.now();
let bookingKey: string;

const madrid = (time: string, date = DATE) => vi.setSystemTime(new Date(`${date}T${time}:00+02:00`));

async function call(path: string, init: { method?: string; body?: unknown } = {}) {
  const res = await app.request(`/v1${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: { apikey: ADMIN, "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

const onlineTimes = async () => (await call(`/public/${bookingKey}/availability?date=${DATE}&partySize=2`)).body.times as string[];

function bookOnline(time: string) {
  const challenge = issueChallenge(config, bookingKey, REAL_START - 10_000);
  return call(`/public/${bookingKey}/reservations`, {
    body: { date: DATE, time, partySize: 2, guest: { name: "Ana", contact: "ana@example.com" }, challenge, solution: solve(challenge) },
  });
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(sql`TRUNCATE TABLE events, idempotency_keys, table_allocations, reservations, api_keys, services, tables, venues RESTART IDENTITY CASCADE`);
  await db.insert(venues).values({ enabled: true, id: VENUE, name: "Casa Pública", timezone: "Europe/Madrid" });
  await db.insert(services).values({ venueId: VENUE, name: "dinner", openStart: "18:00", openEnd: "23:30" });
  await db.insert(tables).values({ id: "1", venueId: VENUE, name: "T1", seats: 4 });
  await addKey(db, ADMIN, "seated-public", [VENUE], "admin");
  const online = await call(`/venues/${VENUE}/online-booking`, {
    method: "PUT",
    body: { enabled: true, privacyNoticeUrl: "https://casa.example.com/privacy" },
  });
  expect(online.status, JSON.stringify(online.body)).toBe(200);
  bookingKey = online.body.bookingKey;
});

afterEach(async () => {
  vi.useRealTimers();
  await db.execute(sql`TRUNCATE TABLE events, idempotency_keys, table_allocations, reservations CASCADE`);
});

describe("a booking from the web", () => {
  it("is not offered or given a table whose party has not left, and is once the party is marked", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    madrid("18:00");
    const party = await call(`/venues/${VENUE}/reservations/walk-in`, { body: { partySize: 2 } });
    expect(party.status, JSON.stringify(party.body)).toBe(200);
    expect(await onlineTimes()).toContain("20:15");

    madrid("20:05");
    expect(await onlineTimes()).toEqual([]);
    expect((await bookOnline("20:15")).body.code).toBe("slot_taken");

    await call(`/venues/${VENUE}/reservations/${party.body.id}/status`, { body: { status: "attended" } });
    expect(await onlineTimes()).toContain("20:15");
    expect((await bookOnline("20:15")).status).toBe(200);
  });

  it("finds its table free on a day whose booking somebody tried to seat the day before", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    madrid("12:00", "2027-06-11");
    const booked = await call(`/venues/${VENUE}/reservations`, { body: { date: DATE, time: "22:00", partySize: 2, tables: ["1"] } });
    expect(booked.status, JSON.stringify(booked.body)).toBe(200);
    madrid("20:00", "2027-06-11");
    const early = await call(`/venues/${VENUE}/reservations/${booked.body.id}/status`, { body: { status: "seated" } });
    expect(early.body.code).toBe("not_today");
    madrid("10:00");
    expect(await onlineTimes()).toContain("18:00");
  });
});
