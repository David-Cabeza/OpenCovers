// C102 (ADR-0031 phase 3): pacing by held interval, where it takes what the API cannot make: slots of one minute,
// an attendance marked at a chosen instant, an event retention has deleted. The rest is in contract/night-reads.test.ts.
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { events, services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { pruneEvents } from "../src/lib/reservations";
import { addDays, toTimestamp } from "../src/lib/time";
import { onTheDay, saturdayAhead } from "./dates";

const D = saturdayAhead();
const PREV = addDays(D, -1);
const NEXT = addDays(D, 1);
const RUN = `nr-${process.pid}-${Date.now()}`;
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

/** `date time` of each reservation the agenda lists, in the order listed. */
const listed = async (venueId: string, query: string) =>
  (await ok(venueId, `/agenda?${query}`)).reservations.map((r: any) => `${r.date} ${r.time}`);

beforeAll(migrateDb);
afterAll(async () => {
  await db.$client.end();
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

  /** A party of 4 at 21:00, holding until 22:30, marked attended at the given time of the same date. */
  async function attendedAt(time: string) {
    const venueId = await seedVenue("Europe/Madrid", [DINNER]);
    const { id } = await book(venueId, D, "21:00", { partySize: 4 });
    for (const status of ["seated", "attended"]) {
      await onTheDay(D, () => ok(venueId, `/reservations/${id}/status`, { method: "POST", body: { status } }));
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
