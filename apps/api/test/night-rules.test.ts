// C103 (ADR-0031 phase 4): blocked dates, the booking horizon, the per-guest cap and the move cap by service night.
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.PUBLIC_CHALLENGE_SECRET = "test-secret-for-the-public-form-challenge";
  process.env.PUBLIC_POW_DIFFICULTY = "4";
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { challengeConfigFromEnv, issueChallenge, solve } from "../src/lib/public-challenge";
import { addDays, nightOf, toTimestamp } from "../src/lib/time";
import { onTheDay, saturdayAhead } from "./dates";

const MADRID = "Europe/Madrid";
const D = saturdayAhead();
const PREV = addDays(D, -1);
const NEXT = addDays(D, 1);
const AFTER = addDays(D, 2);
const RUN = `nrl-${process.pid}-${Date.now()}`;
// The challenge verifier of the app keeps the real clock, so a challenge is issued on it even under a fake one.
const realNow = Date.now;
// A sweep makes a few hundred requests.
const SWEEP_TIMEOUT = 120_000;

type Hours = { name: string; openStart: string; openEnd: string };
const LATE: Hours = { name: "late", openStart: "19:00", openEnd: "08:00" };
const DINNER: Hours = { name: "dinner", openStart: "19:00", openEnd: "01:00" };
const SMALL_HOURS: Hours = { name: "small-hours", openStart: "00:00", openEnd: "03:00" };

let venueCounter = 0;
let counter = 0;

interface Options extends Partial<typeof venues.$inferInsert> {
  hours?: Hours[];
  tableCount?: number;
}

async function seedVenue({ hours = [LATE], tableCount = 12, ...venue }: Options = {}) {
  const venueId = `${RUN}-${++venueCounter}`;
  await db.insert(venues).values({
    enabled: true,
    id: venueId,
    name: "Casa",
    timezone: MADRID,
    slotIntervalMinutes: 15,
    turnTimes: [{ upTo: 20, minutes: 30 }],
    ...venue,
  });
  await db.insert(services).values(hours.map((h) => ({ venueId, ...h })));
  await db.insert(tables).values(
    Array.from({ length: tableCount }, (_, i) => ({ id: `${venueId}-${i}`, venueId, name: `T${i}`, seats: 4 })),
  );
  for (const role of ["read", "write", "admin"] as const) {
    await addKey(db, `${role}-${venueId}`, `${role}-${venueId}`, [venueId], role);
  }
  return venueId;
}

async function call(venueId: string, path: string, init: { method?: string; body?: unknown; role?: string } = {}) {
  const res = await app.request(`/v1/venues/${venueId}${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: {
      apikey: `${init.role ?? "write"}-${venueId}`,
      "content-type": "application/json",
      "Idempotency-Key": `${RUN}-key-${++counter}`,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

/** `ok`, or the error code. */
const outcome = (res: { status: number; body: any }): string => (res.status < 300 ? "ok" : res.body.code);

const create = (venueId: string, date: string, time: string, guestContact?: string) =>
  call(venueId, "/reservations", { body: { date, time, partySize: 2, ...(guestContact ? { guest: { contact: guestContact } } : {}) } });

async function booked(venueId: string, date: string, time: string, guestContact?: string): Promise<string> {
  const res = await create(venueId, date, time, guestContact);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body.id ?? res.body.reservation.id;
}

const move = (venueId: string, id: string, date: string, time: string, version = 1) =>
  call(venueId, `/reservations/${id}/modify`, { body: { date, time, version } });

const cancel = (venueId: string, id: string) => call(venueId, `/reservations/${id}/cancel`, { body: {} });

async function explain(venueId: string, date: string, time: string, reservationId?: string) {
  const query = new URLSearchParams({ date, time, partySize: "2", ...(reservationId ? { reservationId } : {}) });
  const res = await call(venueId, `/availability/explain?${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as { available: boolean; reasons: { code: string; details: any }[]; nearest: string[] };
}

async function grid(venueId: string, date: string, reservationId?: string) {
  const query = new URLSearchParams({ date, partySize: "2", ...(reservationId ? { reservationId } : {}) });
  const res = await call(venueId, `/availability?${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return Object.values(res.body.availability as Record<string, { date: string; time: string; available: boolean }[]>).flat();
}

const available = async (venueId: string, date: string, time: string, reservationId?: string) =>
  (await grid(venueId, date, reservationId)).find((s) => s.time === time)?.available;

async function online(venueId: string, settings: Record<string, unknown> = {}): Promise<string> {
  const res = await call(venueId, "/online-booking", { method: "PUT", role: "admin", body: { enabled: true, privacyNoticeUrl: "https://casa.example.com/privacy", ...settings } });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.bookingKey;
}

async function publicCreate(key: string, date: string, time: string, contact = `p${++counter}@example.com`) {
  const challenge = issueChallenge(challengeConfigFromEnv(), key, realNow() - 10_000);
  const res = await app.request(`/v1/public/${key}/reservations`, {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({
      date,
      time,
      partySize: 2,
      locale: "en",
      guest: { name: "Guest", contact },
      challenge,
      solution: await solve(challenge),
    }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function publicRead(key: string, date: string) {
  const res = await app.request(`/v1/public/${key}/availability?date=${date}&partySize=2`);
  expect(res.status).toBe(200);
  return (await res.json()) as { times: string[]; reason: string | null; afterMidnight?: { date: string; times: string[] } };
}

function clockAt(date: string, time: string, timezone = MADRID) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(toTimestamp(date, time, timezone));
}

beforeAll(async () => {
  await migrateDb();
});
afterEach(() => vi.useRealTimers());
afterAll(async () => {
  await db.execute(sql`DELETE FROM venues WHERE id LIKE ${`${RUN}%`}`).catch(() => {});
});

describe("blocked dates close the night (C103)", () => {
  it("blocking D refuses its evening and its small hours, and leaves the small hours of D", async () => {
    const v = await seedVenue({ blockedDates: [{ from: D, to: D }] });
    for (const [date, time] of [[D, "21:00"], [NEXT, "00:30"]] as const) {
      expect(await available(v, date === NEXT ? D : date, time)).toBe(false);
      const why = await explain(v, date, time);
      expect(why.reasons.map((r) => r.code)).toEqual(["date_blocked"]);
      expect(why.reasons[0]!.details).toEqual({ from: D, to: D });
      expect(outcome(await create(v, date, time))).toBe("date_blocked");
    }
    expect((await explain(v, D, "00:30")).available).toBe(true);
    expect(outcome(await create(v, D, "00:30"))).toBe("ok");
  });

  it("blocking D+1 leaves the small hours after D", async () => {
    const v = await seedVenue({ blockedDates: [{ from: NEXT, to: NEXT }] });
    expect(outcome(await create(v, NEXT, "21:00"))).toBe("date_blocked");
    expect(await available(v, D, "00:45")).toBe(true);
    expect(outcome(await create(v, NEXT, "00:45"))).toBe("ok");
  });

  it("holds a walk-in to none of it", async () => {
    const v = await seedVenue({ blockedDates: [{ from: D, to: D }] });
    const walked = await onTheDay(NEXT, () => call(v, "/reservations/walk-in", { body: { date: NEXT, time: "00:30", partySize: 2 } }), "00:30");
    expect(outcome(walked)).toBe("ok");
  });

  it("refuses a move into the blocked night and lets one out of it", async () => {
    const v = await seedVenue();
    const outside = await booked(v, PREV, "21:00");
    const inside = await booked(v, NEXT, "00:30");
    await db.execute(sql`UPDATE venues SET blocked_dates = ${JSON.stringify([{ from: D, to: D }])}::jsonb WHERE id = ${v}`);
    expect((await explain(v, NEXT, "01:00", outside)).reasons.map((r) => r.code)).toEqual(["date_blocked"]);
    expect(outcome(await move(v, outside, NEXT, "01:00"))).toBe("date_blocked");
    expect(outcome(await move(v, inside, D, "00:30"))).toBe("ok");
  });

  it("with a day change at 00:00 counts calendar dates, as before", async () => {
    const v = await seedVenue({ dayChangeTime: "00:00", blockedDates: [{ from: D, to: D }] });
    expect(outcome(await create(v, D, "00:30"))).toBe("date_blocked");
    expect(outcome(await create(v, NEXT, "00:30"))).toBe("ok");
  });

  it("reads the night in the venue's zone, west of UTC", async () => {
    const v = await seedVenue({ timezone: "America/New_York", blockedDates: [{ from: D, to: D }] });
    expect(outcome(await create(v, D, "21:00"))).toBe("date_blocked");
    expect(outcome(await create(v, NEXT, "04:45"))).toBe("date_blocked");
    expect(outcome(await create(v, NEXT, "05:00"))).toBe("ok");
    expect(outcome(await create(v, D, "00:30"))).toBe("ok");
  });
});

describe("the horizon counts nights from the current night (C103)", () => {
  it("takes the whole of the last bookable night and nothing of the next", async () => {
    clockAt(addDays(D, -10), "12:00");
    const v = await seedVenue({ maxAdvanceDays: 10 });
    expect(outcome(await create(v, D, "21:30"))).toBe("ok");
    expect(outcome(await create(v, NEXT, "00:00"))).toBe("ok");
    expect(await available(v, D, "00:00")).toBe(true);
    const why = await explain(v, NEXT, "05:00");
    expect(why.reasons.map((r) => r.code)).toEqual(["beyond_booking_horizon"]);
    expect(why.reasons[0]!.details).toEqual({ maxAdvanceDays: 10, latest: D });
    expect(outcome(await create(v, NEXT, "05:00"))).toBe("beyond_booking_horizon");
    const id = await booked(v, PREV, "21:00");
    expect(outcome(await move(v, id, NEXT, "05:00"))).toBe("beyond_booking_horizon");
    expect(outcome(await move(v, id, NEXT, "01:00"))).toBe("ok");
  });

  it("at 00:30 the current night is still the day before", async () => {
    clockAt(NEXT, "00:30");
    const v = await seedVenue({ maxAdvanceDays: 0 });
    expect(outcome(await create(v, NEXT, "00:45"))).toBe("ok");
    const why = await explain(v, NEXT, "21:00");
    expect(why.reasons.map((r) => r.code)).toEqual(["beyond_booking_horizon"]);
    expect(why.reasons[0]!.details).toEqual({ maxAdvanceDays: 0, latest: D });
    expect(outcome(await create(v, NEXT, "21:00"))).toBe("beyond_booking_horizon");
  });

  it("moves on at the day-change time", async () => {
    clockAt(NEXT, "05:00");
    const v = await seedVenue({ maxAdvanceDays: 0 });
    expect(outcome(await create(v, NEXT, "21:00"))).toBe("ok");
  });
});

describe("the per-guest cap counts nights (C103)", () => {
  const one = { maxActivePerGuestPerDay: 1 };

  it("refuses a second booking after midnight and leaves the next evening free", async () => {
    const v = await seedVenue(one);
    await booked(v, D, "20:00", "cap@example.com");
    expect(outcome(await create(v, NEXT, "00:30", "cap@example.com"))).toBe("guest_booking_limit");
    expect(outcome(await create(v, NEXT, "21:00", "cap@example.com"))).toBe("ok");
  });

  it("counts a booking after midnight on the night before", async () => {
    const v = await seedVenue(one);
    await booked(v, NEXT, "00:30", "cap@example.com");
    expect(outcome(await create(v, D, "20:00", "cap@example.com"))).toBe("guest_booking_limit");
    expect(outcome(await create(v, NEXT, "21:00", "cap@example.com"))).toBe("ok");
    expect(outcome(await create(v, D, "00:30", "cap@example.com"))).toBe("ok");
  });

  it("counts a walk-in after midnight on its night", async () => {
    const v = await seedVenue(one);
    const body = { date: NEXT, time: "00:30", partySize: 2, guest: { contact: "cap@example.com" } };
    const walked = await onTheDay(NEXT, () => call(v, "/reservations/walk-in", { body }), "00:30");
    expect(outcome(walked)).toBe("ok");
    expect(outcome(await create(v, D, "20:00", "cap@example.com"))).toBe("guest_booking_limit");
  });

  it("never refuses a move within a night, even from a guest already over the cap", async () => {
    const v = await seedVenue();
    const id = await booked(v, D, "23:30", "cap@example.com");
    await booked(v, D, "20:00", "cap@example.com");
    // One on the other calendar date too, so a count by date would refuse the move.
    await booked(v, NEXT, "00:45", "cap@example.com");
    await db.execute(sql`UPDATE venues SET max_active_per_guest_per_day = 1 WHERE id = ${v}`);
    expect((await explain(v, NEXT, "00:15", id)).available).toBe(true);
    expect(await available(v, D, "00:15", id)).toBe(true);
    expect(outcome(await move(v, id, NEXT, "00:15"))).toBe("ok");
  });

  it("applies to a move that changes the night and keeps the calendar date", async () => {
    const v = await seedVenue(one);
    const id = await booked(v, NEXT, "00:30", "cap@example.com");
    await booked(v, NEXT, "20:00", "cap@example.com");
    const why = await explain(v, NEXT, "21:00", id);
    expect(why.reasons.map((r) => r.code)).toEqual(["guest_booking_limit"]);
    expect(await available(v, NEXT, "21:00", id)).toBe(false);
    expect(outcome(await move(v, id, NEXT, "21:00"))).toBe("guest_booking_limit");
  });

  it("holds the public create to it", async () => {
    const v = await seedVenue({ ...one, hours: [DINNER] });
    const key = await online(v);
    expect((await publicCreate(key, D, "20:00", "web@example.com")).status).toBe(200);
    expect((await publicCreate(key, NEXT, "00:30", "web@example.com")).body.code).toBe("guest_booking_limit");
    expect((await publicCreate(key, NEXT, "21:00", "web@example.com")).status).toBe(200);
  });
});

// Concurrent writes of one guest on both sides of midnight: one night, one lock.
describe("the cap under concurrent writes across midnight (C103)", () => {
  const ROUNDS = 8;

  it("keeps one of two creates", async () => {
    const v = await seedVenue({ maxActivePerGuestPerDay: 1 });
    for (let i = 0; i < ROUNDS; i++) {
      const night = addDays(D, i * 3);
      const contact = `race${i}@example.com`;
      const answers = await Promise.all([
        create(v, night, "23:30", contact),
        create(v, addDays(night, 1), "00:30", contact),
      ]);
      expect(answers.map(outcome).sort()).toEqual(["guest_booking_limit", "ok"]);
    }
  });

  it("keeps one of two moves into the same night", async () => {
    const v = await seedVenue({ maxActivePerGuestPerDay: 1 });
    for (let i = 0; i < ROUNDS; i++) {
      const night = addDays(D, i * 5);
      const contact = `mover${i}@example.com`;
      const a = await booked(v, addDays(night, 2), "21:00", contact);
      const b = await booked(v, addDays(night, 3), "21:00", contact);
      const answers = await Promise.all([move(v, a, night, "23:30"), move(v, b, addDays(night, 1), "00:30")]);
      expect(answers.map(outcome).sort()).toEqual(["guest_booking_limit", "ok"]);
    }
  });

  it("keeps one of a create and a move into the same night", async () => {
    const v = await seedVenue({ maxActivePerGuestPerDay: 1 });
    for (let i = 0; i < ROUNDS; i++) {
      const night = addDays(D, i * 4);
      const contact = `mixed${i}@example.com`;
      const held = await booked(v, addDays(night, 2), "21:00", contact);
      const answers = await Promise.all([
        move(v, held, addDays(night, 1), "00:30"),
        create(v, night, "23:30", contact),
      ]);
      expect(answers.map(outcome).sort()).toEqual(["guest_booking_limit", "ok"]);
    }
  });
});

// A read never says yes where the write says no, nor no where it says yes, on either side of both day changes.
describe("reads and writes agree on the night rules (C103)", () => {
  const blockedDates = [{ from: D, to: D }];

  // Both sides of each opening, of midnight and of the day change.
  const SWEPT = ["00:00", "00:30", "02:45", "04:45", "05:00", "05:15", "19:00", "23:45"];

  for (const [name, hours] of [
    ["a service across midnight and past the day change", [LATE]],
    ["a service that opens at 00:00 beside an evening", [DINNER, SMALL_HOURS]],
  ] as const) {
    it(`staff availability, explanation and create: ${name}`, async () => {
      // Nights D-1 and D+1 stay bookable, D is blocked and D+2 is past the horizon.
      clockAt(addDays(D, -10), "12:00");
      const v = await seedVenue({ hours: [...hours], blockedDates, maxAdvanceDays: 11 });
      const seen = new Set<string>();
      for (const date of [PREV, D, NEXT, AFTER]) {
        for (const slot of await grid(v, date)) {
          if (!SWEPT.includes(slot.time)) continue;
          const night = nightOf(toTimestamp(slot.date, slot.time, MADRID), "05:00", MADRID);
          const expected = night === D ? "date_blocked" : night > NEXT ? "beyond_booking_horizon" : "ok";
          const why = await explain(v, slot.date, slot.time);
          const made = await create(v, slot.date, slot.time);
          expect([slot.date, slot.time, slot.available, why.reasons[0]?.code ?? "ok", outcome(made)]).toEqual([
            slot.date,
            slot.time,
            expected === "ok",
            expected,
            expected,
          ]);
          if (made.status < 300) await cancel(v, made.body.id ?? made.body.reservation.id);
          seen.add(expected);
        }
      }
      expect([...seen].sort()).toEqual(["beyond_booking_horizon", "date_blocked", "ok"]);
    }, SWEEP_TIMEOUT);

    it(`public availability, days and create: ${name}`, async () => {
      clockAt(addDays(D, -10), "12:00");
      const v = await seedVenue({ hours: [...hours], blockedDates, slotIntervalMinutes: 30 });
      const key = await online(v, { maxAdvanceDays: 11 });
      for (const date of [PREV, D, NEXT, AFTER]) {
        const read = await publicRead(key, date);
        const listed = [
          ...read.times.map((time) => [date, time]),
          ...(read.afterMidnight?.times.map((time) => [read.afterMidnight!.date, time]) ?? []),
        ].map(([on, time]) => `${on} ${time}`);
        for (const slot of await grid(v, date)) {
          const made = await publicCreate(key, slot.date, slot.time);
          expect([`${slot.date} ${slot.time}`, listed.includes(`${slot.date} ${slot.time}`)]).toEqual([
            `${slot.date} ${slot.time}`,
            made.status === 200,
          ]);
        }
        const days = await app.request(`/v1/public/${key}/days?from=${date}&days=1&partySize=2`);
        const [day] = ((await days.json()) as any).days;
        expect(day.firstTime).toBe(read.times[0] ?? null);
        expect(day.afterMidnight?.firstTime).toBe(read.afterMidnight?.times[0]);
      }
    }, SWEEP_TIMEOUT);
  }

  it("`past_date` and `beyond_horizon` count from the current night", async () => {
    clockAt(NEXT, "00:30");
    const v = await seedVenue({ hours: [DINNER] });
    const key = await online(v, { maxAdvanceDays: 0 });
    expect(await publicRead(key, PREV)).toMatchObject({ times: [], reason: "past_date" });
    // D is the current night: not past, though nothing of its own calendar date is left.
    expect(await publicRead(key, D)).toMatchObject({ times: [], reason: null });
    expect(await publicRead(key, NEXT)).toMatchObject({ times: [], reason: "beyond_horizon" });
    expect((await publicCreate(key, NEXT, "21:00")).body.code).toBe("beyond_booking_horizon");
  });
});
