// C104 (ADR-0031 phase 6): on the public channel today is the current night, and every read agrees with the create.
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
import { addDays, toTimestamp } from "../src/lib/time";

const MADRID = "Europe/Madrid";
const NEW_YORK = "America/New_York";
// A Friday. Nothing here depends on the real clock.
const D = "2027-01-15";
const NEXT = addDays(D, 1);
const RUN = `pn-${process.pid}-${Date.now()}`;
// The challenge verifier keeps the real clock, so a challenge is issued on it even under a fake one.
const realNow = Date.now;
const SWEEP_TIMEOUT = 240_000;
// Every half hour from 18:00 to 08:30. No service of these tests opens a start in the rest of the day.
const HALF_HOURS = Array.from({ length: 30 }, (_, i) => (36 + i) % 48).map(
  (i) => `${String(i >> 1).padStart(2, "0")}:${i % 2 ? "30" : "00"}`,
);

type Hours = { name: string; openStart: string; openEnd: string; days?: number[] };
const DINNER: Hours = { name: "dinner", openStart: "19:00", openEnd: "01:00" };
// Runs past the 05:00 day change.
const LATE: Hours = { name: "late", openStart: "19:00", openEnd: "08:00" };
// Opens at midnight, so its starts are dated the day it opens and belong to the night before.
const SMALL_HOURS: Hours = { name: "small-hours", openStart: "00:00", openEnd: "03:00" };

interface Shape extends Partial<typeof venues.$inferInsert> {
  hours?: Hours[];
  settings?: Record<string, unknown>;
}

let count = 0;
async function makeVenue({ hours = [DINNER], settings = {}, ...venue }: Shape = {}) {
  const id = `${RUN}-${++count}`;
  await db.insert(venues).values({
    enabled: true,
    id,
    name: "Casa",
    timezone: MADRID,
    slotIntervalMinutes: 30,
    lastSeatingOffsetMinutes: 30,
    turnTimes: [{ upTo: 20, minutes: 30 }],
    ...venue,
  });
  await db.insert(services).values(hours.map((h) => ({ venueId: id, ...h })));
  await db
    .insert(tables)
    .values(Array.from({ length: 6 }, (_, i) => ({ id: `${id}-${i}`, venueId: id, name: `T${i}`, seats: 4 })));
  await addKey(db, `admin-${id}`, `admin-${id}`, [id], "admin");
  const res = await app.request(`/v1/venues/${id}/online-booking`, {
    method: "PUT",
    headers: { apikey: `admin-${id}`, "content-type": "application/json" },
    body: JSON.stringify({ enabled: true, privacyNoticeUrl: "https://casa.example.com/privacy", ...settings }),
  });
  expect(res.status).toBe(200);
  return (await res.json()).bookingKey as string;
}

async function read(key: string, path: string) {
  const res = await app.request(`/v1/public/${key}${path}`);
  expect(res.status, path).toBe(200);
  return (await res.json()) as any;
}
const availability = (key: string, date: string) => read(key, `/availability?date=${date}&partySize=2`);
const days = (key: string, query = "") => read(key, `/days?partySize=2${query}`);

let contacts = 0;
async function create(key: string, date: string, time: string) {
  const challenge = issueChallenge(challengeConfigFromEnv(), key, realNow() - 10_000);
  const res = await app.request(`/v1/public/${key}/reservations`, {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({
      date,
      time,
      partySize: 2,
      guest: { name: "Guest", contact: `n${++contacts}@example.com` },
      challenge,
      solution: await solve(challenge),
    }),
  });
  return { ok: res.status === 200, body: (await res.json()) as any };
}

const clock = (now: Date) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
};
const clockAt = (date: string, time: string, zone = MADRID) => clock(toTimestamp(date, time, zone));

/**
 * Every start the public reads offer, as `date time` to create, for the dates around `around`; and every start the
 * public create takes, tried at each half hour of those dates. `/days` must agree with availability on the way.
 */
async function offeredAndAccepted(key: string, around: string) {
  const dates = Array.from({ length: 7 }, (_, i) => addDays(around, i - 2));
  const strip = (await days(key, `&from=${dates[0]}&days=7`)).days;
  const offered = new Set<string>();
  for (const [i, date] of dates.entries()) {
    const answer = await availability(key, date);
    const after = answer.afterMidnight;
    for (const time of answer.times) offered.add(`${date} ${time}`);
    for (const time of after?.times ?? []) offered.add(`${after.date} ${time}`);
    expect(strip[i].firstTime, `firstTime ${date}`).toBe(answer.times[0] ?? null);
    expect(strip[i].status === "available", `status ${date}`).toBe(answer.times.length > 0);
    expect(strip[i].status === "outside_window", `window ${date}`).toBe(answer.reason !== null);
    expect(strip[i].afterMidnight, `afterMidnight ${date}`).toEqual(
      after && { date: after.date, firstTime: after.times[0] },
    );
  }
  // One date more on each side: nothing outside the reads' dates may be bookable either.
  const accepted = new Set<string>();
  for (const date of [addDays(dates[0]!, -1), ...dates, addDays(dates[6]!, 1)]) {
    for (const time of HALF_HOURS) {
      if ((await create(key, date, time)).ok) accepted.add(`${date} ${time}`);
    }
  }
  return { offered: [...offered].sort(), accepted: [...accepted].sort() };
}

beforeAll(async () => {
  await migrateDb();
});
afterEach(() => vi.useRealTimers());
afterAll(async () => {
  await db.execute(sql`DELETE FROM venues WHERE id LIKE ${`${RUN}%`}`).catch(() => {});
});

// A horizon of two nights, so the sweep crosses both ends of the window.
const SHAPES: [string, Shape][] = [
  ["a dinner past midnight, the next night blocked", { maxAdvanceDays: 2, blockedDates: [{ from: NEXT, to: NEXT }] }],
  ["a service past the day change, a lead time", { hours: [LATE], maxAdvanceDays: 2, leadTimeMinutes: 45 }],
  ["services that overlap at midnight, one weekday off", { hours: [{ ...DINNER, days: [1, 2, 3, 4, 5] }, SMALL_HOURS], maxAdvanceDays: 2 }],
  ["a day change at 00:00", { dayChangeTime: "00:00", maxAdvanceDays: 2 }],
];

describe("what the reads offer is what the create takes (C104)", () => {
  for (const zone of [MADRID, NEW_YORK]) {
    for (const time of ["00:30", "04:59", "05:00"]) {
      for (const [name, shape] of SHAPES) {
        it(`${zone} at ${time}: ${name}`, { timeout: SWEEP_TIMEOUT }, async () => {
          clockAt(NEXT, time, zone);
          const key = await makeVenue({ ...shape, timezone: zone });
          const { offered, accepted } = await offeredAndAccepted(key, D);
          expect(accepted.length).toBeGreaterThan(0);
          expect(offered).toEqual(accepted);
        });
      }
    }
  }

  // Madrid skips 02:00 to 03:00 on 2027-03-28 and repeats it on 2027-10-31.
  const CHANGES: [string, string, string, string][] = [
    ["before the skipped hour", "2027-03-28T00:30:00Z", "2027-03-27", "02:30"],
    ["after the skipped hour", "2027-03-28T01:30:00Z", "2027-03-27", "02:30"],
    ["in the first 02:30", "2027-10-31T00:30:00Z", "2027-10-30", "05:00"],
    ["in the second 02:30", "2027-10-31T01:30:00Z", "2027-10-30", "05:00"],
    ["in the second 02:15, a day change at 02:30", "2027-10-31T01:15:00Z", "2027-10-30", "02:30"],
  ];
  for (const [name, now, around, dayChangeTime] of CHANGES) {
    it(`on a clock change, ${name}`, { timeout: SWEEP_TIMEOUT }, async () => {
      clock(new Date(now));
      const key = await makeVenue({ hours: [LATE], maxAdvanceDays: 2, dayChangeTime });
      const { offered, accepted } = await offeredAndAccepted(key, around);
      expect(accepted.length).toBeGreaterThan(0);
      expect(offered).toEqual(accepted);
    });
  }
});

describe("today is the current night (C104)", () => {
  for (const zone of [MADRID, NEW_YORK]) {
    for (const [time, night] of [["00:30", D], ["04:59", D], ["05:00", NEXT]] as const) {
      it(`${zone} at ${time}: the config and /days without from start on ${night}`, async () => {
        clockAt(NEXT, time, zone);
        const key = await makeVenue({ timezone: zone, maxAdvanceDays: 10 });
        expect((await read(key, "")).currentNight).toBe(night);
        const strip = await days(key);
        expect(strip.from).toBe(night);
        expect(strip.days[0].date).toBe(night);
        // The config gives both ends of the window: the current night and that plus the horizon.
        const last = addDays(night, 10);
        expect((await availability(key, addDays(night, -1))).reason).toBe("past_date");
        expect((await availability(key, last)).times).not.toEqual([]);
        expect((await availability(key, addDays(last, 1))).reason).toBe("beyond_horizon");
      });
    }
  }

  it("at 00:30 offers the rest of the night under the day it opened", async () => {
    clockAt(NEXT, "00:10");
    const key = await makeVenue();
    expect(await availability(key, D)).toEqual({
      date: D,
      partySize: 2,
      times: [],
      reason: null,
      afterMidnight: { date: NEXT, times: ["00:30"] },
    });
    expect((await days(key)).days[0]).toEqual({
      date: D,
      status: "closed",
      firstTime: null,
      afterMidnight: { date: NEXT, firstTime: "00:30" },
    });
    expect((await create(key, NEXT, "00:30")).body.reservation).toMatchObject({ date: NEXT, time: "00:30" });
  });

  it("keeps calendar days with a day change at 00:00", async () => {
    clockAt(NEXT, "00:30");
    const key = await makeVenue({ dayChangeTime: "00:00" });
    expect((await read(key, "")).currentNight).toBe(NEXT);
    expect((await days(key)).from).toBe(NEXT);
    expect(await availability(key, D)).toMatchObject({
      times: [],
      reason: "past_date",
      afterMidnight: { date: NEXT, times: ["00:30"] },
    });
  });
});
