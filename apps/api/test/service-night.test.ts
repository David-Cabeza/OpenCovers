// C99 and C100 (ADR-0031): the venue's day-change time, its warnings, and `serviceDate` on every staff answer.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { addDays, nightOf, nightRange } from "../src/lib/time";
import { saturdayAhead } from "./dates";

const D = saturdayAhead();
const NEXT = addDays(D, 1);
const RUN = `sn-${process.pid}-${Date.now()}`;

let venueCounter = 0;
let requestCounter = 0;

type Hours = { name: string; openStart: string; openEnd: string };
// Open late enough that a 05:00 booking of two hours still fits.
const LATE: Hours = { name: "late", openStart: "19:00", openEnd: "08:00" };
const ALL_DAY: Hours = { name: "all-day", openStart: "00:00", openEnd: "00:00" };

async function seedVenue(timezone = "Europe/Madrid", hours: Hours[] = [LATE]) {
  const venueId = `${RUN}-${++venueCounter}`;
  // One-minute slots, so 04:59 is a time a create takes.
  await db.insert(venues).values({ enabled: true, id: venueId, timezone, slotIntervalMinutes: 1 });
  if (hours.length > 0) await db.insert(services).values(hours.map((h) => ({ venueId, ...h })));
  await db.insert(tables).values(
    Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1), venueId, name: `T${i + 1}`, seats: 4 })),
  );
  for (const role of ["read", "write", "admin"] as const) {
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

async function ok(venueId: string, path: string, init: { method?: string; body?: unknown; key?: string } = {}) {
  const res = await call(venueId, path, init);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body;
}

const book = (venueId: string, date: string, time: string, extra: Record<string, unknown> = {}) =>
  ok(venueId, "/reservations", { method: "POST", body: { date, time, partySize: 2, ...extra } });

const putConfig = (venueId: string, body: unknown, key = `admin-${venueId}`) =>
  call(venueId, "/config", { method: "PUT", body, key });

async function saveDayChange(venueId: string, dayChangeTime: string) {
  const res = await putConfig(venueId, { dayChangeTime });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.warnings.map(({ message, ...warning }: any) => {
    expect(message).toEqual(expect.any(String));
    return warning;
  });
}

const storedDayChange = async (venueId: string) => (await ok(venueId, "/config")).dayChangeTime;

beforeAll(migrateDb);
afterEach(() => vi.useRealTimers());
afterAll(async () => {
  await db.$client.end();
});

describe("the night of an instant", () => {
  // Each instant is written as its offset from UTC puts it, so the expected night does not come from the code.
  it.each([
    ["Europe/Madrid", "2026-12-26T00:30+01:00", "2026-12-25"],
    ["Europe/Madrid", "2026-12-26T04:59+01:00", "2026-12-25"],
    ["Europe/Madrid", "2026-12-26T05:00+01:00", "2026-12-26"],
    ["Asia/Kolkata", "2027-01-01T00:00+05:30", "2026-12-31"],
    ["Pacific/Auckland", "2026-12-26T04:59+13:00", "2026-12-25"],
    ["Pacific/Auckland", "2026-12-26T05:00+13:00", "2026-12-26"],
    ["America/New_York", "2026-12-25T23:30-05:00", "2026-12-25"],
    ["America/New_York", "2026-12-26T04:59-05:00", "2026-12-25"],
    ["America/New_York", "2026-12-26T05:00-05:00", "2026-12-26"],
    ["Pacific/Honolulu", "2027-03-01T00:30-10:00", "2027-02-28"],
  ])("%s %s belongs to %s", (timezone, instant, night) => {
    expect(nightOf(new Date(instant), "05:00", timezone)).toBe(night);
  });

  it("is the calendar date with a day-change time of 00:00", () => {
    expect(nightOf(new Date("2026-12-26T00:00+01:00"), "00:00", "Europe/Madrid")).toBe("2026-12-26");
    expect(nightOf(new Date("2026-12-25T23:59-05:00"), "00:00", "America/New_York")).toBe("2026-12-25");
  });

  it.each([
    ["Europe/Madrid", "2026-12-25", "2026-12-25T05:00+01:00", "2026-12-26T05:00+01:00"],
    ["America/New_York", "2026-12-25", "2026-12-25T05:00-05:00", "2026-12-26T05:00-05:00"],
    // The clock changes inside these two nights: 23 and 25 hours.
    ["Europe/Madrid", "2027-03-27", "2027-03-27T05:00+01:00", "2027-03-28T05:00+02:00"],
    ["Europe/Madrid", "2026-10-24", "2026-10-24T05:00+02:00", "2026-10-25T05:00+01:00"],
  ])("%s night %s runs from %s to %s", (timezone, night, start, end) => {
    expect(nightRange(night, "05:00", timezone)).toEqual({ start: new Date(start), end: new Date(end) });
  });
});

describe("C99: the day-change time of a venue", () => {
  it("reads 05:00 until an admin sets it, and keeps it on a save without it", async () => {
    const venueId = await seedVenue();
    expect(await storedDayChange(venueId)).toBe("05:00");
    for (const value of ["00:00", "08:00", "03:30"]) {
      const res = await putConfig(venueId, { dayChangeTime: value });
      expect(res.body.dayChangeTime).toBe(value);
      expect(await storedDayChange(venueId)).toBe(value);
    }
    const res = await putConfig(venueId, { leadTimeMinutes: 30 });
    expect(res.body.dayChangeTime).toBe("03:30");
    expect(await storedDayChange(venueId)).toBe("03:30");
  });

  it.each([["08:01"], ["09:00"], ["5:00"], ["05:00:00"], ["24:00"], ["05:60"], [""], [null], [5], [["05:00"]]])(
    "refuses %j and changes nothing",
    async (value) => {
      const venueId = await seedVenue();
      const res = await putConfig(venueId, { dayChangeTime: value, leadTimeMinutes: 45 });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("invalid_request");
      expect(await ok(venueId, "/config")).toMatchObject({ dayChangeTime: "05:00", leadTimeMinutes: 0 });
    },
  );

  it("takes it from an admin only, and in its own venue only", async () => {
    const venueId = await seedVenue();
    const other = await seedVenue();
    for (const role of ["read", "write"]) {
      const res = await putConfig(venueId, { dayChangeTime: "02:00" }, `${role}-${venueId}`);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("forbidden");
    }
    expect(await storedDayChange(venueId)).toBe("05:00");
    await saveDayChange(venueId, "02:00");
    expect(await storedDayChange(other)).toBe("05:00");
  });

  it("names every service whose window holds the time, and not one that opens or closes at it", async () => {
    const venueId = await seedVenue("Europe/Madrid", [
      { name: "club", openStart: "22:00", openEnd: "06:00" },
      { name: "bakery", openStart: "04:00", openEnd: "11:00" },
      { name: "dinner", openStart: "19:00", openEnd: "01:00" },
      { name: "breakfast", openStart: "05:00", openEnd: "10:00" },
      { name: "late", openStart: "23:00", openEnd: "05:00" },
    ]);
    const crossing = { code: "day_change_inside_service", services: ["bakery", "club"] };
    // The warning is about the stored time, so a save of another field carries it too.
    const res = await putConfig(venueId, { leadTimeMinutes: 10 });
    expect(res.body.warnings).toEqual([expect.objectContaining(crossing)]);
    expect(await storedDayChange(venueId)).toBe("05:00");

    expect(await saveDayChange(venueId, "08:00")).toEqual([
      { code: "day_change_inside_service", services: ["bakery", "breakfast"] },
    ]);
    expect(await saveDayChange(venueId, "00:00")).toEqual([
      { code: "day_change_inside_service", services: ["club", "dinner", "late"] },
    ]);
  });

  it("answers an empty list with nothing to warn about, and no warnings on a read", async () => {
    const venueId = await seedVenue("Europe/Madrid", [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }]);
    expect((await putConfig(venueId, {})).body.warnings).toEqual([]);
    expect(await saveDayChange(venueId, "00:00")).toEqual([]);
    expect(await ok(venueId, "/config")).not.toHaveProperty("warnings");
  });

  it.each(["Europe/Madrid", "America/New_York", "Pacific/Auckland"])(
    "counts the upcoming booked and seated reservations whose night moves, in %s",
    async (timezone) => {
      const venueId = await seedVenue(timezone, [ALL_DAY]);
      const early = await book(venueId, NEXT, "04:30", { tables: ["1"] });
      const late = await book(venueId, NEXT, "05:30", { tables: ["2"] });
      await ok(venueId, `/reservations/${late.id}/status`, { method: "POST", body: { status: "seated" } });
      const gone = await book(venueId, NEXT, "05:30", { tables: ["3"] });
      await ok(venueId, `/reservations/${gone.id}/cancel`, { method: "POST" });
      await book(venueId, addDays(D, -300), "05:30", { tables: ["4"] });
      await book(venueId, NEXT, "21:00", { tables: ["5"] });
      const before = await ok(venueId, `/reservations/${late.id}`);
      const events = await ok(venueId, "/events");

      // Only 05:30 lies between 05:00 and 06:00.
      expect(await saveDayChange(venueId, "06:00")).toContainEqual({ code: "nights_moved", count: 1 });
      expect(await ok(venueId, `/reservations/${late.id}`)).toEqual({ ...before, serviceDate: D });
      expect(await ok(venueId, "/events")).toEqual(events);

      // 04:30 and 05:30 both lie between 04:00 and 06:00.
      expect(await saveDayChange(venueId, "04:00")).toContainEqual({ code: "nights_moved", count: 2 });
      expect((await ok(venueId, `/reservations/${early.id}`)).serviceDate).toBe(NEXT);

      const unchanged = await saveDayChange(venueId, "04:00");
      expect(unchanged.map((w: any) => w.code)).not.toContain("nights_moved");
      // Nothing starts between 04:00 and 04:15.
      const empty = await saveDayChange(venueId, "04:15");
      expect(empty.map((w: any) => w.code)).not.toContain("nights_moved");
    },
  );
});

describe("C100: serviceDate on every staff reservation answer", () => {
  it.each(["Europe/Madrid", "America/New_York", "Asia/Kolkata", "Pacific/Honolulu"])(
    "puts a time before the day change on the night before, in %s",
    async (timezone) => {
      const venueId = await seedVenue(timezone);
      const cases = [
        [D, "23:30", D],
        [NEXT, "00:30", D],
        [NEXT, "04:59", D],
        [NEXT, "05:00", NEXT],
      ] as const;
      for (const [i, [date, time, serviceDate]] of cases.entries()) {
        const made = await book(venueId, date, time, { tables: [String(i + 1)] });
        expect(made).toMatchObject({ date, time, serviceDate });
        expect(await ok(venueId, `/reservations/${made.id}`)).toMatchObject({ date, time, serviceDate });
      }
    },
  );

  it("carries it on create, get, modify, status, cancel, the agenda, search and the guest's list", async () => {
    const venueId = await seedVenue();
    const night = (r: any) => [r.date, r.time, r.serviceDate];

    const made = await book(venueId, NEXT, "00:30");
    expect(night(made)).toEqual([NEXT, "00:30", D]);
    expect(night(await ok(venueId, `/reservations/${made.id}`))).toEqual([NEXT, "00:30", D]);
    const agenda = await ok(venueId, `/agenda?date=${NEXT}`);
    expect(agenda.reservations.map(night)).toEqual([[NEXT, "00:30", D]]);
    const search = await ok(venueId, `/reservations/search?dateStart=${NEXT}&dateEnd=${addDays(NEXT, 1)}`);
    expect(search.reservations.map(night)).toEqual([[NEXT, "00:30", D]]);
    const mine = await ok(venueId, "/reservations");
    expect(mine.reservations.map(night)).toEqual([[NEXT, "00:30", D]]);

    // A moved booking reads the night of its new start.
    const moved = await ok(venueId, `/reservations/${made.id}/modify`, {
      method: "POST",
      body: { date: NEXT, time: "21:00", version: made.version },
    });
    expect(night(moved)).toEqual([NEXT, "21:00", NEXT]);
    const back = await ok(venueId, `/reservations/${made.id}/modify`, {
      method: "POST",
      body: { time: "00:45", version: moved.version },
    });
    expect(night(back)).toEqual([NEXT, "00:45", D]);

    const seated = await ok(venueId, `/reservations/${made.id}/status`, { method: "POST", body: { status: "seated" } });
    expect(night(seated)).toEqual([NEXT, "00:45", D]);
    const other = await book(venueId, NEXT, "01:00");
    const cancelled = await ok(venueId, `/reservations/${other.id}/cancel`, { method: "POST" });
    expect(night(cancelled)).toEqual([NEXT, "01:00", D]);
  });

  it("carries it on a walk-in and on a waitlist seat after midnight", async () => {
    const venueId = await seedVenue("America/New_York", [ALL_DAY]);
    // 00:30 on Saturday 26 December 2026 in New York.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T00:30-05:00") });
    const walkIn = await ok(venueId, "/reservations/walk-in", { method: "POST", body: { partySize: 2 } });
    expect(walkIn).toMatchObject({ date: "2026-12-26", time: "00:30", serviceDate: "2026-12-25" });
    const { entries } = await ok(venueId, "/waitlist", { method: "POST", body: { partySize: 2 } });
    const seated = await ok(venueId, `/waitlist/${entries[0].id}/seat`, { method: "POST" });
    expect(seated).toMatchObject({ date: "2026-12-26", time: "00:30", serviceDate: "2026-12-25" });
  });

  it("is not a field any write takes", async () => {
    const venueId = await seedVenue();
    const made = await book(venueId, D, "21:00");
    const writes = [
      ["/reservations", { date: D, time: "22:00", partySize: 2, serviceDate: D }],
      ["/reservations/walk-in", { partySize: 2, serviceDate: D }],
      [`/reservations/${made.id}/modify`, { commentary: "x", serviceDate: D }],
    ] as const;
    for (const [path, body] of writes) {
      const res = await call(venueId, path, { method: "POST", body });
      expect([res.status, res.body.code], path).toEqual([400, "invalid_request"]);
    }
    expect(await ok(venueId, `/reservations/${made.id}`)).toEqual(made);
  });

  it("is not in the event feed or the guest's view", async () => {
    const venueId = await seedVenue();
    const made = await book(venueId, NEXT, "00:30");
    const { events } = await ok(venueId, "/events");
    expect(events.length).toBeGreaterThan(0);
    expect(JSON.stringify(events)).not.toContain("serviceDate");
    const link = await ok(venueId, `/reservations/${made.id}/self-service-link`, { method: "POST" });
    const res = await app.request("/v1/public/self-service", {
      headers: { "X-Self-Service-Token": link.selfServiceToken },
    });
    const view = await res.text();
    expect(res.status, view).toBe(200);
    expect(view).toContain(NEXT);
    expect(view).not.toContain("serviceDate");
  });
});
