// C101 and C102 (ADR-0031 phase 3): reading by night on the agenda, search and floor, and pacing by held interval.
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { events, services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { pruneEvents } from "../src/lib/reservations";
import { addDays, toTimestamp } from "../src/lib/time";
import { saturdayAhead } from "./dates";

const D = saturdayAhead();
const PREV = addDays(D, -1);
const NEXT = addDays(D, 1);
const AFTER = addDays(D, 2);
const RUN = `nr-${process.pid}-${Date.now()}`;
// A zone east of UTC, one west of it, and one far enough east that the local date is often a day ahead.
const ZONES = ["Europe/Madrid", "America/New_York", "Pacific/Auckland"];

let venueCounter = 0;
let requestCounter = 0;

type Hours = { name: string; openStart: string; openEnd: string };
// Open late enough that a 05:00 booking of two hours still fits.
const LATE: Hours = { name: "late", openStart: "19:00", openEnd: "08:00" };
const DINNER: Hours = { name: "dinner", openStart: "19:00", openEnd: "01:00" };
const SMALL_HOURS: Hours = { name: "small-hours", openStart: "00:00", openEnd: "03:00" };

async function seedVenue(timezone = "Europe/Madrid", hours: Hours[] = [LATE], dayChangeTime = "05:00") {
  const venueId = `${RUN}-${++venueCounter}`;
  // One-minute slots, so 04:59 is a time a create takes.
  await db
    .insert(venues)
    .values({ enabled: true, id: venueId, timezone, dayChangeTime, slotIntervalMinutes: 1, turnTimes: [{ upTo: 20, minutes: 90 }] });
  await db.insert(services).values(hours.map((h) => ({ venueId, ...h })));
  await db.insert(tables).values(
    Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1), venueId, name: `T${i + 1}`, seats: 4 })),
  );
  for (const role of ["read", "write"] as const) {
    await addKey(db, `${role}-${venueId}`, `${role}-${venueId}`, [venueId], role);
  }
  return venueId;
}

async function call(venueId: string, path: string, init: { method?: string; body?: unknown; key?: string } = {}) {
  const res = await app.request(`/v1/venues/${venueId}${path}`, {
    method: init.method ?? "GET",
    headers: {
      apikey: init.key ?? `write-${venueId}`,
      "content-type": "application/json",
      "Idempotency-Key": `${RUN}-key-${++requestCounter}`,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function ok(venueId: string, path: string, init: { method?: string; body?: unknown } = {}) {
  const res = await call(venueId, path, init);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body;
}

const book = (venueId: string, date: string, time: string, extra: Record<string, unknown> = {}) =>
  ok(venueId, "/reservations", { method: "POST", body: { date, time, partySize: 2, ...extra } });

/** `date time` of each reservation listed, in the order listed. */
const listed = async (venueId: string, query: string, route = "/agenda") =>
  (await ok(venueId, `${route}?${query}`)).reservations.map((r: any) => `${r.date} ${r.time}`);

const searched = (venueId: string, query: string) => listed(venueId, query, "/reservations/search");

/** Bookings on both sides of the two day changes that bound night D. */
async function seedAroundNight(timezone: string) {
  const venueId = await seedVenue(timezone);
  for (const [date, time] of [
    [D, "00:30"],
    [D, "05:00"],
    [D, "23:30"],
    [NEXT, "00:30"],
    [NEXT, "04:59"],
    [NEXT, "05:00"],
  ]) {
    await book(venueId, date, time);
  }
  return venueId;
}

const NIGHT_D = [`${D} 05:00`, `${D} 23:30`, `${NEXT} 00:30`, `${NEXT} 04:59`];
const CALENDAR_D = [`${D} 00:30`, `${D} 05:00`, `${D} 23:30`];

beforeAll(migrateDb);
afterEach(() => vi.useRealTimers());
afterAll(async () => {
  await db.$client.end();
});

describe("C101: the agenda and search by night", () => {
  it.each(ZONES)("%s: night lists the reservations of that serviceDate, date those of that calendar date", async (tz) => {
    const venueId = await seedAroundNight(tz);

    expect(await listed(venueId, `night=${D}`)).toEqual(NIGHT_D);
    expect(await listed(venueId, `night=${PREV}`)).toEqual([`${D} 00:30`]);
    expect(await listed(venueId, `night=${NEXT}`)).toEqual([`${NEXT} 05:00`]);
    expect(await listed(venueId, `date=${D}`)).toEqual(CALENDAR_D);

    const { reservations } = await ok(venueId, `/agenda?night=${D}`);
    expect(reservations.map((r: any) => r.serviceDate)).toEqual([D, D, D, D]);
    const [byDate] = (await ok(venueId, `/agenda?date=${D}`)).reservations.slice(1);
    expect(reservations[0]).toEqual(byDate);
  });

  it.each(ZONES)("%s: search takes nightStart included and nightEnd excluded", async (tz) => {
    const venueId = await seedAroundNight(tz);

    expect(await searched(venueId, `nightStart=${D}&nightEnd=${NEXT}`)).toEqual(NIGHT_D);
    expect(await searched(venueId, `nightStart=${PREV}&nightEnd=${NEXT}`)).toEqual([`${D} 00:30`, ...NIGHT_D]);
    expect(await searched(venueId, `nightStart=${D}&nightEnd=${AFTER}`)).toEqual([...NIGHT_D, `${NEXT} 05:00`]);
    expect(await searched(venueId, `nightStart=${D}&nightEnd=${D}`)).toEqual([]);
    expect(await searched(venueId, `nightStart=${NEXT}&nightEnd=${D}`)).toEqual([]);
    expect(await searched(venueId, `dateStart=${D}&dateEnd=${NEXT}`)).toEqual(CALENDAR_D);
  });

  it("keeps the status filter with the night pair", async () => {
    const venueId = await seedVenue();
    await book(venueId, D, "23:30");
    const gone = await book(venueId, NEXT, "00:30");
    await ok(venueId, `/reservations/${gone.id}/cancel`, { method: "POST" });
    const pair = `nightStart=${D}&nightEnd=${NEXT}`;

    expect(await searched(venueId, `${pair}&status=booked`)).toEqual([`${D} 23:30`]);
    expect(await searched(venueId, `${pair}&status=cancelled`)).toEqual([`${NEXT} 00:30`]);
    expect(await searched(venueId, `${pair}&status=booked&status=cancelled`)).toEqual([`${D} 23:30`, `${NEXT} 00:30`]);
  });

  it("is the calendar date with a day-change time of 00:00", async () => {
    const venueId = await seedVenue("America/New_York", [LATE], "00:00");
    await book(venueId, D, "00:00");
    await book(venueId, D, "23:30");
    await book(venueId, NEXT, "00:00");
    expect(await listed(venueId, `night=${D}`)).toEqual([`${D} 00:00`, `${D} 23:30`]);
  });

  // The nights of 24 October 2026 (25 hours) and 27 March 2027 (23 hours) in Madrid.
  it.each([
    ["2026-10-24", "2026-10-25"],
    ["2027-03-27", "2027-03-28"],
  ])("ends the clock-change night %s at the wall-clock day change", async (night, next) => {
    const venueId = await seedVenue();
    await book(venueId, next, "04:59");
    await book(venueId, next, "05:00");
    expect(await listed(venueId, `night=${night}`)).toEqual([`${next} 04:59`]);
    expect(await listed(venueId, `night=${next}`)).toEqual([`${next} 05:00`]);
  });

  // 28 March 2027 skips from 02:00 to 03:00 in Madrid, so a 02:30 day change has no instant of its own there.
  // 03:00 reads after 02:30, so its serviceDate is the 28th, and night must say the same.
  it("lists by serviceDate when the day-change time is a skipped time", async () => {
    const venueId = await seedVenue("Europe/Madrid", [LATE], "02:30");
    const booked = await book(venueId, "2027-03-28", "03:00");
    expect(booked.serviceDate).toBe("2027-03-28");
    expect(await listed(venueId, "night=2027-03-28")).toEqual(["2027-03-28 03:00"]);
    expect(await listed(venueId, "night=2027-03-27")).toEqual([]);
  });

  // 31 October 2027 repeats 02:00 to 03:00. The second 02:10 reads before a 02:30 day change: night of the 30th.
  it("lists by serviceDate when the day-change time is a repeated time", async () => {
    const venueId = await seedVenue("Europe/Madrid", [LATE], "02:30");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-10-31T01:10:00Z"));
    const seated = await ok(venueId, "/reservations/walk-in", { method: "POST", body: { partySize: 2 } });
    expect(seated).toMatchObject({ date: "2027-10-31", time: "02:10", serviceDate: "2027-10-30" });
    expect(await listed(venueId, "night=2027-10-30")).toEqual(["2027-10-31 02:10"]);
    expect(await listed(venueId, "night=2027-10-31")).toEqual([]);
  });

  it.each([
    ["/agenda", ""],
    ["/agenda", `night=${D}&date=${D}`],
    ["/agenda", `night=${D}&date=`],
    ["/agenda", "night="],
    ["/agenda", "night=2027-02-29"],
    ["/agenda", "night=tonight"],
    ["/reservations/search", ""],
    ["/reservations/search", `nightStart=${D}`],
    ["/reservations/search", `nightEnd=${D}`],
    ["/reservations/search", `nightStart=${D}&nightEnd=`],
    ["/reservations/search", `nightStart=2027-02-29&nightEnd=${NEXT}`],
    ["/reservations/search", `nightStart=${D}&nightEnd=soon`],
    ["/reservations/search", `nightStart=${D}&nightEnd=${NEXT}&dateStart=${D}`],
    ["/reservations/search", `nightStart=${D}&nightEnd=${NEXT}&dateEnd=${NEXT}`],
    ["/reservations/search", `dateStart=${D}&dateEnd=${NEXT}&nightStart=${D}`],
    ["/reservations/search", `dateStart=${D}&nightEnd=${NEXT}`],
    ["/floor", `night=${D}&date=${D}`],
    ["/floor", "night="],
    ["/floor", "night=2027-02-29"],
    ["/floor", `night=${D}&time=24:00`],
  ])("refuses %s?%s with invalid_request", async (route, query) => {
    const venueId = await seedVenue();
    const res = await call(venueId, `${route}?${query}`);
    expect(res).toMatchObject({ status: 400, body: { code: "invalid_request" } });
  });

  it("serves a read key and no key of another venue", async () => {
    const venueId = await seedVenue();
    const other = await seedVenue();
    await book(venueId, NEXT, "00:30");
    await book(other, NEXT, "01:00");
    for (const path of [`/agenda?night=${D}`, `/reservations/search?nightStart=${D}&nightEnd=${NEXT}`, `/floor?night=${D}`]) {
      expect((await call(venueId, path, { key: `read-${venueId}` })).status).toBe(200);
      const crossed = await call(venueId, path, { key: `write-${other}` });
      expect(crossed.status).toBeGreaterThanOrEqual(400);
      expect(crossed.body).not.toHaveProperty("reservations");
      expect(crossed.body).not.toHaveProperty("tables");
    }
    expect(await listed(venueId, `night=${D}`)).toEqual([`${NEXT} 00:30`]);
  });
});

const occupied = async (venueId: string, query: string) =>
  (await ok(venueId, `/floor?${query}`)).tables.filter((t: any) => t.occupied).map((t: any) => t.reservationId);

describe("C101: the floor by night", () => {
  it.each(ZONES)("%s: reads a time before the day change on the next calendar date", async (tz) => {
    const venueId = await seedVenue(tz);
    const early = await book(venueId, D, "00:30");
    const late = await book(venueId, NEXT, "00:30");
    const dayStart = await book(venueId, D, "05:00");

    expect(await occupied(venueId, `night=${D}&time=00:45`)).toEqual([late.id]);
    expect(await occupied(venueId, `date=${NEXT}&time=00:45`)).toEqual([late.id]);
    expect(await occupied(venueId, `date=${D}&time=00:45`)).toEqual([early.id]);
    // The day-change time itself is on the night's own date.
    expect(await occupied(venueId, `night=${D}&time=05:00`)).toEqual([dayStart.id]);
    expect(await occupied(venueId, `night=${PREV}&time=00:45`)).toEqual([early.id]);
  });

  it.each([
    ["Europe/Madrid", "+01:00"],
    ["America/New_York", "-05:00"],
  ])("%s: reads the current time of day when time is left out", async (tz, offset) => {
    const venueId = await seedVenue(tz);
    const late = await book(venueId, "2027-01-10", "00:30");
    const evening = await book(venueId, "2027-01-09", "20:00");
    vi.useFakeTimers({ toFake: ["Date"] });

    // The clock says 00:45 on another day: the 00:45 of the night asked.
    vi.setSystemTime(new Date(`2027-01-05T00:45:00${offset}`));
    expect(await occupied(venueId, "night=2027-01-09")).toEqual([late.id]);
    vi.setSystemTime(new Date(`2027-01-05T20:15:00${offset}`));
    expect(await occupied(venueId, "night=2027-01-09")).toEqual([evening.id]);
  });
});

/** The covers of each time asked, in one service of the pacing of a date. */
async function covers(venueId: string, date: string, times: string[], service?: string) {
  const { pacing } = await ok(venueId, `/pacing?date=${date}`);
  const found = pacing.find((p: any) => !service || p.service === service);
  return times.map((time) => found.slots.find((s: any) => s.time === time)?.covers);
}

describe("C102: pacing counts what each slot holds", () => {
  // Every booking here holds its table 90 minutes.
  it.each(ZONES)("%s: counts a booking after midnight, and one before midnight in the slots after it", async (tz) => {
    const venueId = await seedVenue(tz, [DINNER]);
    await book(venueId, D, "23:30", { partySize: 3 });
    await book(venueId, NEXT, "00:30", { partySize: 2 });

    expect(await covers(venueId, D, ["23:29", "23:30", "00:00", "00:29", "00:30", "00:59"])).toEqual([0, 3, 3, 3, 5, 5]);
    // The night before holds neither, although the 00:30 booking is stored on its next-night date.
    expect(await covers(venueId, PREV, ["23:30", "00:30"])).toEqual([0, 0]);
    expect(await covers(venueId, NEXT, ["23:30", "00:30"])).toEqual([0, 0]);
  });

  // The service opens at midnight: its bookings read the night before, and its own slots still count them.
  it.each(ZONES)("%s: counts a service that opens at 00:00 under the day it opens", async (tz) => {
    const venueId = await seedVenue(tz, [SMALL_HOURS]);
    const booked = await book(venueId, D, "00:00", { partySize: 4 });
    expect(booked.serviceDate).toBe(PREV);

    expect(await covers(venueId, D, ["00:00", "01:29", "01:30"])).toEqual([4, 4, 0]);
    expect(await covers(venueId, PREV, ["00:00"])).toEqual([0]);
    expect(await listed(venueId, `night=${PREV}`)).toEqual([`${D} 00:00`]);
  });

  it("counts a booking of the date before whose hold reaches into the first slots", async () => {
    const venueId = await seedVenue("Europe/Madrid", [SMALL_HOURS, DINNER]);
    await book(venueId, PREV, "23:30", { partySize: 3 });
    expect(await covers(venueId, D, ["00:00", "00:59", "01:00"], "small-hours")).toEqual([3, 3, 0]);
  });

  it("counts booked and seated reservations of this venue only", async () => {
    const venueId = await seedVenue("Europe/Madrid", [DINNER]);
    const other = await seedVenue("Europe/Madrid", [DINNER]);
    await book(venueId, NEXT, "00:00", { partySize: 1 });
    const seated = await book(venueId, NEXT, "00:00", { partySize: 2 });
    await ok(venueId, `/reservations/${seated.id}/status`, { method: "POST", body: { status: "seated" } });
    const gone = await book(venueId, NEXT, "00:00", { partySize: 4 });
    await ok(venueId, `/reservations/${gone.id}/cancel`, { method: "POST" });
    await book(other, NEXT, "00:00", { partySize: 3 });

    expect(await covers(venueId, D, ["00:00"])).toEqual([3]);
  });

  /** A party of 4 at 21:00, holding until 22:30, marked attended at the given time of the same date. */
  async function attendedAt(time: string) {
    const venueId = await seedVenue("Europe/Madrid", [DINNER]);
    const { id } = await book(venueId, D, "21:00", { partySize: 4 });
    for (const status of ["seated", "attended"]) {
      await ok(venueId, `/reservations/${id}/status`, { method: "POST", body: { status } });
    }
    const event = and(eq(events.venueId, venueId), eq(events.type, "attended"));
    await db.update(events).set({ occurredAt: toTimestamp(D, time, "Europe/Madrid") }).where(event);
    return venueId;
  }

  it.each([
    ["before its hold ends", "22:00", [4, 4, 0, 0, 0]],
    ["after its hold ends", "23:15", [4, 4, 4, 4, 0]],
    ["before its hold starts", "20:00", [0, 0, 0, 0, 0]],
  ])("counts an attended booking up to when it was marked: %s", async (_, time, expected) => {
    const venueId = await attendedAt(time);
    expect(await covers(venueId, D, ["21:00", "21:59", "22:00", "22:29", "22:30"])).toEqual(expected);
  });

  it("counts the whole hold of an attended booking whose event retention has deleted", async () => {
    const venueId = await attendedAt("22:00");
    await pruneEvents(db, venueId, toTimestamp(NEXT, "00:00", "Europe/Madrid"));
    expect(await covers(venueId, D, ["21:00", "22:29", "22:30"])).toEqual([4, 4, 0]);
  });

  it("does not count a no-show", async () => {
    const venueId = await seedVenue("Europe/Madrid", [DINNER]);
    const { id } = await book(venueId, D, "21:00", { partySize: 4 });
    await ok(venueId, `/reservations/${id}/status`, { method: "POST", body: { status: "no_show" } });
    expect(await covers(venueId, D, ["21:00"])).toEqual([0]);
  });

  // 03:30 on the night of a clock change is 03:30 on the next date, not 02:30 or 04:30.
  it.each([
    ["2026-10-24", "2026-10-25"],
    ["2027-03-27", "2027-03-28"],
  ])("counts a booking after midnight on the clock-change night %s", async (night, next) => {
    const venueId = await seedVenue("Europe/Madrid", [LATE]);
    await book(venueId, next, "03:30");
    expect(await covers(venueId, night, ["03:29", "03:30", "04:59", "05:00"])).toEqual([0, 2, 2, 0]);
  });
});
