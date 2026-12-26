import { afterEach, describe, expect, it } from "vitest";
import { addDays, instantAt, needsClock, newVenue, nextClockChange, resetClock, setClock, type Venue, weekdayAhead } from "./kit";

const D = weekdayAhead(6, 56);
const PREV = addDays(D, -1);
const NEXT = addDays(D, 1);
const AFTER = addDays(D, 2);
// A zone east of UTC, one west of it, and one far enough east that the local date is often a day ahead.
const ZONES = ["Europe/Madrid", "America/New_York", "Pacific/Auckland"];

type Hours = { name: string; openStart: string; openEnd: string };
// Open late enough that a 05:00 booking of two hours still fits.
const LATE: Hours = { name: "late", openStart: "19:00", openEnd: "08:00" };
const DINNER: Hours = { name: "dinner", openStart: "19:00", openEnd: "01:00" };

const seedVenue = (timezone = "Europe/Madrid", hours: Hours[] = [LATE], dayChangeTime = "05:00") =>
  newVenue({
    timezone,
    services: hours,
    tables: Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1), name: `T${i + 1}`, seats: 4 })),
    // Five-minute slots, so the last one before the day change is 04:55.
    config: { dayChangeTime, slotIntervalMinutes: 5, turnTimes: [{ upTo: 20, minutes: 90 }] },
  });

async function get(venue: Venue, path: string) {
  const res = await venue.get(path, venue.write);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body;
}

async function post(venue: Venue, path: string, body?: unknown) {
  const res = await venue.post(path, body);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body;
}

const book = (venue: Venue, date: string, time: string, extra: Record<string, unknown> = {}) =>
  post(venue, "/reservations", { date, time, partySize: 2, ...extra });

/** `date time` of each reservation listed, in the order listed. */
const listed = async (venue: Venue, query: string, route = "/agenda") =>
  (await get(venue, `${route}?${query}`)).reservations.map((r: any) => `${r.date} ${r.time}`);

const searched = (venue: Venue, query: string) => listed(venue, query, "/reservations/search");

/** Bookings on both sides of the two day changes that bound night D. */
async function seedAroundNight(timezone: string) {
  const venue = await seedVenue(timezone);
  for (const [date, time] of [
    [D, "00:30"],
    [D, "05:00"],
    [D, "23:30"],
    [NEXT, "00:30"],
    [NEXT, "04:55"],
    [NEXT, "05:00"],
  ]) {
    await book(venue, date, time);
  }
  return venue;
}

const NIGHT_D = [`${D} 05:00`, `${D} 23:30`, `${NEXT} 00:30`, `${NEXT} 04:55`];
const CALENDAR_D = [`${D} 00:30`, `${D} 05:00`, `${D} 23:30`];

afterEach(resetClock);

describe("C101: the agenda and search by night", () => {
  it.each(ZONES)("%s: night lists the reservations of that serviceDate, date those of that calendar date", async (tz) => {
    const venue = await seedAroundNight(tz);

    expect(await listed(venue, `night=${D}`)).toEqual(NIGHT_D);
    expect(await listed(venue, `night=${PREV}`)).toEqual([`${D} 00:30`]);
    expect(await listed(venue, `night=${NEXT}`)).toEqual([`${NEXT} 05:00`]);
    expect(await listed(venue, `date=${D}`)).toEqual(CALENDAR_D);

    const { reservations } = await get(venue, `/agenda?night=${D}`);
    expect(reservations.map((r: any) => r.serviceDate)).toEqual([D, D, D, D]);
    const [byDate] = (await get(venue, `/agenda?date=${D}`)).reservations.slice(1);
    expect(reservations[0]).toEqual(byDate);
  });

  it.each(ZONES)("%s: search takes nightStart included and nightEnd excluded", async (tz) => {
    const venue = await seedAroundNight(tz);

    expect(await searched(venue, `nightStart=${D}&nightEnd=${NEXT}`)).toEqual(NIGHT_D);
    expect(await searched(venue, `nightStart=${PREV}&nightEnd=${NEXT}`)).toEqual([`${D} 00:30`, ...NIGHT_D]);
    expect(await searched(venue, `nightStart=${D}&nightEnd=${AFTER}`)).toEqual([...NIGHT_D, `${NEXT} 05:00`]);
    expect(await searched(venue, `nightStart=${D}&nightEnd=${D}`)).toEqual([]);
    expect(await searched(venue, `nightStart=${NEXT}&nightEnd=${D}`)).toEqual([]);
    expect(await searched(venue, `dateStart=${D}&dateEnd=${NEXT}`)).toEqual(CALENDAR_D);
  });

  it("keeps the status filter with the night pair", async () => {
    const venue = await seedVenue();
    await book(venue, D, "23:30");
    const gone = await book(venue, NEXT, "00:30");
    await post(venue, `/reservations/${gone.id}/cancel`);
    const pair = `nightStart=${D}&nightEnd=${NEXT}`;

    expect(await searched(venue, `${pair}&status=booked`)).toEqual([`${D} 23:30`]);
    expect(await searched(venue, `${pair}&status=cancelled`)).toEqual([`${NEXT} 00:30`]);
    expect(await searched(venue, `${pair}&status=booked&status=cancelled`)).toEqual([`${D} 23:30`, `${NEXT} 00:30`]);
  });

  it("is the calendar date with a day-change time of 00:00", async () => {
    const venue = await seedVenue("America/New_York", [LATE], "00:00");
    await book(venue, D, "00:00");
    await book(venue, D, "23:30");
    await book(venue, NEXT, "00:00");
    expect(await listed(venue, `night=${D}`)).toEqual([`${D} 00:00`, `${D} 23:30`]);
  });

  // The night into the October change lasts 25 hours and the night into the March one 23.
  it.each(["october", "march"] as const)("ends the night into the %s clock change at the wall-clock day change", async (month) => {
    const next = nextClockChange(month);
    const night = addDays(next, -1);
    const venue = await seedVenue();
    await book(venue, next, "04:55");
    await book(venue, next, "05:00");
    expect(await listed(venue, `night=${night}`)).toEqual([`${next} 04:55`]);
    expect(await listed(venue, `night=${next}`)).toEqual([`${next} 05:00`]);
  });

  // The March change skips from 02:00 to 03:00 in Madrid, so a 02:30 day change has no instant of its own there.
  // 03:00 reads after 02:30, so its serviceDate is that day, and night must say the same.
  it("lists by serviceDate when the day-change time is a skipped time", async () => {
    const change = nextClockChange("march");
    const venue = await seedVenue("Europe/Madrid", [LATE], "02:30");
    const booked = await book(venue, change, "03:00");
    expect(booked.serviceDate).toBe(change);
    expect(await listed(venue, `night=${change}`)).toEqual([`${change} 03:00`]);
    expect(await listed(venue, `night=${addDays(change, -1)}`)).toEqual([]);
  });

  // The October change repeats 02:00 to 03:00. The second 02:10 reads before a 02:30 day change: the night before's.
  it("lists by serviceDate when the day-change time is a repeated time", needsClock, async () => {
    const change = nextClockChange("october");
    const eve = addDays(change, -1);
    const venue = await seedVenue("Europe/Madrid", [LATE], "02:30");
    await setClock(`${change}T01:10:00Z`);
    const seated = await post(venue, "/reservations/walk-in", { partySize: 2 });
    expect(seated).toMatchObject({ date: change, time: "02:10", serviceDate: eve });
    expect(await listed(venue, `night=${eve}`)).toEqual([`${change} 02:10`]);
    expect(await listed(venue, `night=${change}`)).toEqual([]);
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
    const venue = await seedVenue();
    const res = await venue.get(`${route}?${query}`, venue.write);
    expect(res).toMatchObject({ status: 400, body: { code: "invalid_request" } });
  });

  it("serves a read key and no key of another venue", async () => {
    const venue = await seedVenue();
    const other = await seedVenue();
    await book(venue, NEXT, "00:30");
    await book(other, NEXT, "01:00");
    for (const path of [`/agenda?night=${D}`, `/reservations/search?nightStart=${D}&nightEnd=${NEXT}`, `/floor?night=${D}`]) {
      expect((await venue.get(path)).status).toBe(200);
      const crossed = await venue.get(path, other.write);
      expect(crossed.status).toBeGreaterThanOrEqual(400);
      expect(crossed.body).not.toHaveProperty("reservations");
      expect(crossed.body).not.toHaveProperty("tables");
    }
    expect(await listed(venue, `night=${D}`)).toEqual([`${NEXT} 00:30`]);
  });
});

const occupied = async (venue: Venue, query: string) =>
  (await get(venue, `/floor?${query}`)).tables.filter((t: any) => t.occupied).map((t: any) => t.reservationId);

describe("C101: the floor by night", () => {
  it.each(ZONES)("%s: reads a time before the day change on the next calendar date", async (tz) => {
    const venue = await seedVenue(tz);
    const early = await book(venue, D, "00:30");
    const late = await book(venue, NEXT, "00:30");
    const dayStart = await book(venue, D, "05:00");

    expect(await occupied(venue, `night=${D}&time=00:45`)).toEqual([late.id]);
    expect(await occupied(venue, `date=${NEXT}&time=00:45`)).toEqual([late.id]);
    expect(await occupied(venue, `date=${D}&time=00:45`)).toEqual([early.id]);
    // The day-change time itself is on the night's own date.
    expect(await occupied(venue, `night=${D}&time=05:00`)).toEqual([dayStart.id]);
    expect(await occupied(venue, `night=${PREV}&time=00:45`)).toEqual([early.id]);
  });

  it.each(["Europe/Madrid", "America/New_York"])("%s: reads the current time of day when time is left out", needsClock, async (tz) => {
    const [elsewhere, night] = [weekdayAhead(2, 3), weekdayAhead(6, 14)];
    const venue = await seedVenue(tz);
    const late = await book(venue, addDays(night, 1), "00:30");
    const evening = await book(venue, night, "20:00");

    // The clock says 00:45 on another day: the 00:45 of the night asked.
    await setClock(instantAt(elsewhere, "00:45", tz));
    expect(await occupied(venue, `night=${night}`)).toEqual([late.id]);
    await setClock(instantAt(elsewhere, "20:15", tz));
    expect(await occupied(venue, `night=${night}`)).toEqual([evening.id]);
  });
});

/** The covers of each time asked, in one service of the pacing of a date. */
async function covers(venue: Venue, date: string, times: string[]) {
  const { pacing } = await get(venue, `/pacing?date=${date}`);
  return times.map((time) => pacing[0].slots.find((s: any) => s.time === time)?.covers);
}

describe("C102: pacing counts what each slot holds", () => {
  it("counts booked and seated reservations of this venue only", async () => {
    // A year before: a booking of a day to come cannot be seated (C156).
    const [night, next] = [addDays(D, -364), addDays(NEXT, -364)];
    const venue = await seedVenue("Europe/Madrid", [DINNER]);
    const other = await seedVenue("Europe/Madrid", [DINNER]);
    await book(venue, next, "00:00", { partySize: 1 });
    const seated = await book(venue, next, "00:00", { partySize: 2 });
    await post(venue, `/reservations/${seated.id}/status`, { status: "seated" });
    const gone = await book(venue, next, "00:00", { partySize: 4 });
    await post(venue, `/reservations/${gone.id}/cancel`);
    await book(other, next, "00:00", { partySize: 3 });

    expect(await covers(venue, night, ["00:00"])).toEqual([3]);
  });

  it("does not count a no-show", async () => {
    // A year before: a no-show is marked once its hour has come (C157).
    const night = addDays(D, -364);
    const venue = await seedVenue("Europe/Madrid", [DINNER]);
    const { id } = await book(venue, night, "21:00", { partySize: 4 });
    await post(venue, `/reservations/${id}/status`, { status: "no_show" });
    expect(await covers(venue, night, ["21:00"])).toEqual([0]);
  });
});
