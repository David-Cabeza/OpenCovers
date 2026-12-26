// C127 on the public channel: a guest's party is never split between two zones, on booking or on changing the booking.
import { sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.PUBLIC_CHALLENGE_SECRET = "test-secret-for-the-one-zone-bookings-1234567";
  process.env.PUBLIC_POW_DIFFICULTY = "0";
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { challengeConfigFromEnv, issueChallenge, solve } from "../src/lib/public-challenge";
import { addDays, localDateTime } from "../src/lib/time";

const VENUE = "one-zone";
const ADMIN = "one-zone-admin";
const DATE = addDays(localDateTime(new Date(), "Europe/Madrid").date, 20);
const TIME = "20:00";
const config = challengeConfigFromEnv();
let bookingKey: string;
let guests = 0;

async function call(path: string, init: { method?: string; body?: unknown; token?: string } = {}) {
  const res = await app.request(`/v1${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: {
      ...(path.startsWith("/public/") ? {} : { apikey: ADMIN }),
      ...(init.token ? { "X-Self-Service-Token": init.token } : {}),
      "content-type": "application/json",
      "Idempotency-Key": crypto.randomUUID(),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

const offered = async (partySize: number, zone = "") =>
  (await call(`/public/${bookingKey}/availability?date=${DATE}&partySize=${partySize}${zone}`)).body;

function bookOnline(partySize: number, extra: Record<string, unknown> = {}) {
  const challenge = issueChallenge(config, bookingKey, Date.now() - 10_000);
  const guest = { name: "Ana", contact: `ana${++guests}@example.com` };
  return call(`/public/${bookingKey}/reservations`, {
    body: { date: DATE, time: TIME, partySize, guest, challenge, solution: solve(challenge), ...extra },
  });
}

/** Tonight's bookings as the staff read them, without the ones that only hold a table. */
async function booked() {
  const { reservations } = (await call(`/venues/${VENUE}/agenda?date=${DATE}`)).body;
  return reservations
    .filter((r: any) => r.bookedVia === "widget")
    .map((r: any) => ({ partySize: r.partySize, tables: [...r.tables].sort() }));
}

const take = async (...ids: string[]) => {
  const res = await call(`/venues/${VENUE}/reservations`, { body: { date: DATE, time: TIME, partySize: 1, tables: ids } });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};

beforeAll(async () => {
  await migrateDb();
  await db.execute(sql`TRUNCATE TABLE events, idempotency_keys, table_allocations, reservations, guests, api_keys, services, tables, venue_online_booking, venues RESTART IDENTITY CASCADE`);
  await db.insert(venues).values({ enabled: true, id: VENUE, name: "Casa Dos Zonas", timezone: "Europe/Madrid", slotIntervalMinutes: 60 });
  await db.insert(services).values({ venueId: VENUE, name: "dinner", openStart: "20:00", openEnd: "21:00" });
  await db.insert(tables).values([
    { id: "T1", venueId: VENUE, name: "Terraza 1", seats: 2, zone: "Terraza" },
    { id: "T2", venueId: VENUE, name: "Terraza 2", seats: 2, zone: "Terraza" },
    { id: "S4", venueId: VENUE, name: "Sala 4", seats: 4, zone: "Sala" },
    { id: "S2", venueId: VENUE, name: "Sala 2", seats: 2, zone: "Sala" },
  ]);
  await addKey(db, ADMIN, "one-zone", [VENUE], "admin");
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE TABLE events, idempotency_keys, table_allocations, reservations, guests CASCADE`);
  const online = await call(`/venues/${VENUE}/online-booking`, {
    method: "PUT",
    body: { enabled: true, privacyNoticeUrl: "https://casa.example.com/privacy", publicZones: [] },
  });
  expect(online.status, JSON.stringify(online.body)).toBe(200);
  bookingKey = online.body.bookingKey;
});

describe("a booking of 6 from the web", () => {
  it("takes the two tables of the room", async () => {
    expect((await offered(6)).times).toEqual([TIME]);
    expect((await bookOnline(6)).status).toBe(200);
    expect(await booked()).toEqual([{ partySize: 6, tables: ["S2", "S4"] }]);
  });

  it("is not offered and answers as a taken hour when only two zones together seat it", async () => {
    await take("S2");
    expect((await offered(6)).times).toEqual([]);
    const refused = await bookOnline(6);
    expect([refused.status, refused.body.code]).toEqual([409, "slot_taken"]);
    expect(await booked()).toEqual([]);

    // The same words as with every table taken.
    await take("S4", "T1", "T2");
    expect(await bookOnline(6)).toEqual(refused);
  });

  it("never offers an hour that only two public zones together seat", async () => {
    await call(`/venues/${VENUE}/online-booking`, { method: "PUT", body: { publicZones: ["Terraza", "Sala"] } });
    expect((await offered(6)).slots).toEqual([{ time: TIME, zones: ["Sala"] }]);
    await take("S2");
    expect((await offered(6)).slots).toEqual([]);
    expect((await offered(4)).slots).toEqual([{ time: TIME, zones: ["Terraza", "Sala"] }]);
  });
});

describe("a guest who changes the party on the link", () => {
  it("gets the tables of one zone, or is told there is none and keeps the booking", async () => {
    const { selfServiceToken: token } = (await bookOnline(4)).body;
    expect(await booked()).toEqual([{ partySize: 4, tables: ["S4"] }]);
    await take("S2");
    const refused = await call("/public/self-service/modify", { token, body: { version: 1, partySize: 6 } });
    expect(refused.body.code).toBe("no_suitable_table");
    expect(await booked()).toEqual([{ partySize: 4, tables: ["S4"] }]);
  });

  it("moves to the room when it grows there", async () => {
    const { selfServiceToken: token } = (await bookOnline(4)).body;
    const grown = await call("/public/self-service/modify", { token, body: { version: 1, partySize: 6 } });
    expect(grown.status, JSON.stringify(grown.body)).toBe(200);
    expect(await booked()).toEqual([{ partySize: 6, tables: ["S2", "S4"] }]);
  });
});
