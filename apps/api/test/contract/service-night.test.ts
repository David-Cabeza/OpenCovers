// C99 and C100 (ADR-0031): the venue's day-change time, its warnings, and `serviceDate` on every staff answer.
import { afterEach, describe, expect, it } from "vitest";
import { addDays, daysAhead, instantAt, needsClock, newVenue, request, resetClock, setClock, type Venue, weekdayAhead } from "./kit";

const D = weekdayAhead(6, 56);
const NEXT = addDays(D, 1);
/** The same days a year before, for what is seated: a day to come is refused (C156). */
const PAST = { D: addDays(D, -364), NEXT: addDays(NEXT, -364) };

type Hours = { name: string; openStart: string; openEnd: string };
// Open late enough that a 05:00 booking of two hours still fits.
const LATE: Hours = { name: "late", openStart: "19:00", openEnd: "08:00" };
const ALL_DAY: Hours = { name: "all-day", openStart: "00:00", openEnd: "00:00" };

const seedVenue = (timezone = "Europe/Madrid", hours: Hours[] = [LATE]) =>
  newVenue({
    timezone,
    services: hours,
    tables: Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1), name: `T${i + 1}`, seats: 4 })),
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

const putConfig = (venue: Venue, body: unknown, key?: string) =>
  key ? venue.post("/config", body, { method: "PUT", key }) : venue.asAdmin("/config", { method: "PUT", body });

async function saveDayChange(venue: Venue, dayChangeTime: string) {
  const res = await putConfig(venue, { dayChangeTime });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.warnings.map(({ message, ...warning }: any) => {
    expect(message).toEqual(expect.any(String));
    return warning;
  });
}

const storedDayChange = async (venue: Venue) => (await get(venue, "/config")).dayChangeTime;

afterEach(resetClock);

describe("C99: the day-change time of a venue", () => {
  it("reads 05:00 until an admin sets it, and keeps it on a save without it", async () => {
    const venue = await seedVenue();
    expect(await storedDayChange(venue)).toBe("05:00");
    for (const value of ["00:00", "08:00", "03:30"]) {
      const res = await putConfig(venue, { dayChangeTime: value });
      expect(res.body.dayChangeTime).toBe(value);
      expect(await storedDayChange(venue)).toBe(value);
    }
    const res = await putConfig(venue, { leadTimeMinutes: 30 });
    expect(res.body.dayChangeTime).toBe("03:30");
    expect(await storedDayChange(venue)).toBe("03:30");
  });

  it.each([["08:01"], ["09:00"], ["5:00"], ["05:00:00"], ["24:00"], ["05:60"], [""], [null], [5], [["05:00"]]])(
    "refuses %j and changes nothing",
    async (value) => {
      const venue = await seedVenue();
      const res = await putConfig(venue, { dayChangeTime: value, leadTimeMinutes: 45 });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("invalid_request");
      expect(await get(venue, "/config")).toMatchObject({ dayChangeTime: "05:00", leadTimeMinutes: 0 });
    },
  );

  it("takes it from an admin only, and in its own venue only", async () => {
    const venue = await seedVenue();
    const other = await seedVenue();
    for (const role of ["read", "write"] as const) {
      const res = await putConfig(venue, { dayChangeTime: "02:00" }, venue[role]);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("forbidden");
    }
    expect(await storedDayChange(venue)).toBe("05:00");
    await saveDayChange(venue, "02:00");
    expect(await storedDayChange(other)).toBe("05:00");
  });

  it("names every service whose window holds the time, and not one that opens or closes at it", async () => {
    const venue = await seedVenue("Europe/Madrid", [
      { name: "club", openStart: "22:00", openEnd: "06:00" },
      { name: "bakery", openStart: "04:00", openEnd: "11:00" },
      { name: "dinner", openStart: "19:00", openEnd: "01:00" },
      { name: "breakfast", openStart: "05:00", openEnd: "10:00" },
      { name: "late", openStart: "23:00", openEnd: "05:00" },
    ]);
    const crossing = { code: "day_change_inside_service", services: ["bakery", "club"] };
    // The warning is about the stored time, so a save of another field carries it too.
    const res = await putConfig(venue, { leadTimeMinutes: 10 });
    expect(res.body.warnings).toEqual([expect.objectContaining(crossing)]);
    expect(await storedDayChange(venue)).toBe("05:00");

    expect(await saveDayChange(venue, "08:00")).toEqual([
      { code: "day_change_inside_service", services: ["bakery", "breakfast"] },
    ]);
    expect(await saveDayChange(venue, "00:00")).toEqual([
      { code: "day_change_inside_service", services: ["club", "dinner", "late"] },
    ]);
  });

  it("answers an empty list with nothing to warn about, and no warnings on a read", async () => {
    const venue = await seedVenue("Europe/Madrid", [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }]);
    expect((await putConfig(venue, {})).body.warnings).toEqual([]);
    expect(await saveDayChange(venue, "00:00")).toEqual([]);
    expect(await get(venue, "/config")).not.toHaveProperty("warnings");
  });

  it.each(["Europe/Madrid", "America/New_York", "Pacific/Auckland"])(
    "counts the upcoming booked and seated reservations whose night moves, in %s",
    needsClock,
    async (timezone) => {
      const venue = await seedVenue(timezone, [ALL_DAY]);
      const early = await book(venue, NEXT, "04:30", { tables: ["1"] });
      const late = await book(venue, NEXT, "05:30", { tables: ["2"] });
      await setClock(instantAt(NEXT, "05:30", timezone));
      await post(venue, `/reservations/${late.id}/status`, { status: "seated" });
      resetClock();
      const gone = await book(venue, NEXT, "05:30", { tables: ["3"] });
      await post(venue, `/reservations/${gone.id}/cancel`);
      // Booked while it is ahead, then left behind by the clock: not upcoming when the day change is saved.
      await book(venue, daysAhead(2, timezone), "05:30", { tables: ["4"] });
      await book(venue, NEXT, "21:00", { tables: ["5"] });
      await setClock(instantAt(daysAhead(4, timezone), "12:00", timezone));
      const before = await get(venue, `/reservations/${late.id}`);
      const events = await get(venue, "/events");

      // Only 05:30 lies between 05:00 and 06:00.
      expect(await saveDayChange(venue, "06:00")).toContainEqual({ code: "nights_moved", count: 1 });
      expect(await get(venue, `/reservations/${late.id}`)).toEqual({ ...before, serviceDate: D });
      expect(await get(venue, "/events")).toEqual(events);

      // 04:30 and 05:30 both lie between 04:00 and 06:00.
      expect(await saveDayChange(venue, "04:00")).toContainEqual({ code: "nights_moved", count: 2 });
      expect((await get(venue, `/reservations/${early.id}`)).serviceDate).toBe(NEXT);

      const unchanged = await saveDayChange(venue, "04:00");
      expect(unchanged.map((w: any) => w.code)).not.toContain("nights_moved");
      // Nothing starts between 04:00 and 04:15.
      const empty = await saveDayChange(venue, "04:15");
      expect(empty.map((w: any) => w.code)).not.toContain("nights_moved");
    },
  );
});

describe("C100: serviceDate on every staff reservation answer", () => {
  it.each(["Europe/Madrid", "America/New_York", "Asia/Kolkata", "Pacific/Honolulu"])(
    "puts a time before the day change on the night before, in %s",
    async (timezone) => {
      const { D, NEXT } = PAST;
      const venue = await seedVenue(timezone);
      const cases = [
        [D, "23:30", D],
        [NEXT, "00:30", D],
        [NEXT, "04:59", D],
        [NEXT, "05:00", NEXT],
      ] as const;
      for (const [i, [date, time, serviceDate]] of cases.entries()) {
        // 04:59 is off the slot grid: only a walk-in takes it.
        const booking = { date, time, partySize: 2, tables: [String(i + 1)] };
        const made = await post(venue, time === "04:59" ? "/reservations/walk-in" : "/reservations", booking);
        expect(made).toMatchObject({ date, time, serviceDate });
        expect(await get(venue, `/reservations/${made.id}`)).toMatchObject({ date, time, serviceDate });
      }
    },
  );

  it("carries it on create, get, modify, status, cancel, the agenda, search and the guest's list", async () => {
    const { D, NEXT } = PAST;
    const venue = await seedVenue();
    const night = (r: any) => [r.date, r.time, r.serviceDate];

    const made = await book(venue, NEXT, "00:30");
    expect(night(made)).toEqual([NEXT, "00:30", D]);
    expect(night(await get(venue, `/reservations/${made.id}`))).toEqual([NEXT, "00:30", D]);
    const agenda = await get(venue, `/agenda?date=${NEXT}`);
    expect(agenda.reservations.map(night)).toEqual([[NEXT, "00:30", D]]);
    const search = await get(venue, `/reservations/search?dateStart=${NEXT}&dateEnd=${addDays(NEXT, 1)}`);
    expect(search.reservations.map(night)).toEqual([[NEXT, "00:30", D]]);
    const mine = await get(venue, "/reservations");
    expect(mine.reservations.map(night)).toEqual([[NEXT, "00:30", D]]);

    // A moved booking reads the night of its new start.
    const moved = await post(venue, `/reservations/${made.id}/modify`, { date: NEXT, time: "21:00", version: made.version });
    expect(night(moved)).toEqual([NEXT, "21:00", NEXT]);
    const back = await post(venue, `/reservations/${made.id}/modify`, { time: "00:45", version: moved.version });
    expect(night(back)).toEqual([NEXT, "00:45", D]);

    const seated = await post(venue, `/reservations/${made.id}/status`, { status: "seated" });
    expect(night(seated)).toEqual([NEXT, "00:45", D]);
    const other = await book(venue, NEXT, "01:00");
    const cancelled = await post(venue, `/reservations/${other.id}/cancel`);
    expect(night(cancelled)).toEqual([NEXT, "01:00", D]);
  });

  it("carries it on a walk-in and on a waitlist seat after midnight", needsClock, async () => {
    const venue = await seedVenue("America/New_York", [ALL_DAY]);
    const date = daysAhead(3, "America/New_York");
    const night = addDays(date, -1);
    await setClock(instantAt(date, "00:30", "America/New_York"));
    const walkIn = await post(venue, "/reservations/walk-in", { partySize: 2 });
    expect(walkIn).toMatchObject({ date, time: "00:30", serviceDate: night });
    const { entries } = await post(venue, "/waitlist", { partySize: 2 });
    const seated = await post(venue, `/waitlist/${entries[0].id}/seat`);
    expect(seated).toMatchObject({ date, time: "00:30", serviceDate: night });
  });

  it("is not a field any write takes", async () => {
    const venue = await seedVenue();
    const made = await book(venue, D, "21:00");
    const writes = [
      ["/reservations", { date: D, time: "22:00", partySize: 2, serviceDate: D }],
      ["/reservations/walk-in", { partySize: 2, serviceDate: D }],
      [`/reservations/${made.id}/modify`, { commentary: "x", serviceDate: D }],
    ] as const;
    for (const [path, body] of writes) {
      const res = await venue.post(path, body);
      expect([res.status, res.body.code], path).toEqual([400, "invalid_request"]);
    }
    expect(await get(venue, `/reservations/${made.id}`)).toEqual(made);
  });

  it("is not in the event feed or the guest's view", async () => {
    const venue = await seedVenue();
    const made = await book(venue, NEXT, "00:30");
    const { events } = await get(venue, "/events");
    expect(events.length).toBeGreaterThan(0);
    expect(JSON.stringify(events)).not.toContain("serviceDate");
    const link = await post(venue, `/reservations/${made.id}/self-service-link`);
    const res = await request("/v1/public/self-service", { headers: { "X-Self-Service-Token": link.selfServiceToken } });
    const view = JSON.stringify(res.body);
    expect(res.status, view).toBe(200);
    expect(view).toContain(NEXT);
    expect(view).not.toContain("serviceDate");
  });
});
