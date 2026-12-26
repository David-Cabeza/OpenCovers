import { afterEach, describe, expect, it } from "vitest";
import { addDays, instantAt, needsAdminKey, needsClock, newVenue, request, resetClock, setClock, type Venue, weekdayAhead } from "./kit";

// Weekdays of one week that is ahead, so only the case of the walk-ins needs the clock.
const MON = weekdayAhead(1, 7);
const [TUE, WED, THU, FRI, SAT, SUN] = [1, 2, 3, 4, 5, 6].map((days) => addDays(MON, days));

type Reason = { code: string; message: string; details: Record<string, unknown> };
type Hours = { name: string; openStart: string; openEnd: string; days?: number[] };

// A service's days go through `setService`, after the venue exists.
async function seedVenue(timezone: string, services: Hours[], seats = [4]) {
  const venue = await newVenue({
    timezone,
    services: [],
    tables: seats.map((s, i) => ({ id: String(i + 1), name: `T${i + 1}`, seats: s })),
  });
  for (const service of services) expect((await setService(venue, service)).status).toBe(200);
  return venue;
}

const setService = (venue: Venue, body: Record<string, unknown>, key?: string) =>
  key ? venue.post("/services", body, { key }) : venue.asAdmin("/services", { method: "POST", body });

async function listServices(venue: Venue) {
  const res = await venue.get("/services");
  expect(res.status).toBe(200);
  return res.body.services as { name: string; days: number[] }[];
}

async function book(venue: Venue, date: string, time: string, path = "/reservations") {
  const res = await venue.post(path, { date, time, partySize: 2 });
  return { status: res.status, body: res.body as { id?: string; code?: string } };
}

async function cancel(venue: Venue, id: string | undefined) {
  expect((await venue.post(`/reservations/${id}/cancel`, undefined)).status).toBe(200);
}

async function availability(venue: Venue, date: string) {
  const res = await venue.get(`/availability?date=${date}&partySize=2`);
  expect(res.status).toBe(200);
  return res.body.availability as Record<string, { date: string; time: string; available: boolean }[]>;
}

async function explain(venue: Venue, date: string, time: string) {
  const res = await venue.get(`/availability/explain?date=${date}&time=${time}&partySize=2`);
  expect(res.status).toBe(200);
  return res.body as { available: boolean; reasons: Reason[] };
}

afterEach(resetClock);

describe("service weekdays", () => {
  it("serves all seven days by default and keeps current behavior", async () => {
    const venue = await seedVenue("Europe/Madrid", [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }]);
    expect((await listServices(venue))[0].days).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const created = await setService(venue, { name: "lunch", openStart: "12:00", openEnd: "16:00" });
    expect(created.status).toBe(200);
    expect((await listServices(venue)).map((s) => s.days)).toEqual([
      [1, 2, 3, 4, 5, 6, 7],
      [1, 2, 3, 4, 5, 6, 7],
    ]);
    for (const date of [MON, THU, SAT, SUN]) {
      const r = await book(venue, date, "20:00");
      expect(r.status).toBe(200);
      await cancel(venue, r.body.id);
      expect(Object.keys(await availability(venue, date)).sort()).toEqual(["dinner", "lunch"]);
    }
  });

  it("blocks create, availability and the explanation on a closed weekday", async () => {
    const venue = await seedVenue("Europe/Madrid", [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }]);
    expect((await setService(venue, { name: "dinner", openStart: "19:00", openEnd: "23:00", days: [4, 5, 6] })).status).toBe(200);

    expect((await book(venue, THU, "20:00")).status).toBe(200);
    const closed = await book(venue, MON, "20:00");
    expect(closed.status).toBe(400);
    expect(closed.body.code).toBe("outside_hours");

    expect(await availability(venue, MON)).toEqual({});
    expect((await availability(venue, SAT)).dinner.length).toBeGreaterThan(0);

    const e = await explain(venue, MON, "20:00");
    expect(e.available).toBe(false);
    expect(e.reasons[0]).toMatchObject({
      code: "outside_hours",
      details: {
        rule: "weekday",
        date: MON,
        weekday: 1,
        services: [{ name: "dinner", openStart: "19:00", openEnd: "23:00", days: [4, 5, 6] }],
      },
    });
    // A time no service covers by hours keeps the hours rule.
    const off = await explain(venue, MON, "03:00");
    expect(off.reasons[0].details.rule).toBe("hours");
    expect((await explain(venue, SAT, "20:00")).available).toBe(true);
  });

  it("updates keep days when omitted, and restoring all seven works", async () => {
    const venue = await seedVenue("Europe/Madrid", []);
    await setService(venue, { name: "dinner", openStart: "19:00", openEnd: "23:00", days: [7, 1] });
    expect((await listServices(venue))[0].days).toEqual([1, 7]);
    await setService(venue, { name: "dinner", openStart: "19:30", openEnd: "23:00", maxPartySize: 6 });
    expect((await listServices(venue))[0].days).toEqual([1, 7]);
    await setService(venue, { name: "dinner", openStart: "19:30", openEnd: "23:00", days: [1, 2, 3, 4, 5, 6, 7] });
    expect((await listServices(venue))[0].days).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("uses the venue time zone, not the UTC date", async () => {
    // Auckland (UTC+13): Friday 08:00 local is Thursday 19:00 UTC.
    const nz = await seedVenue("Pacific/Auckland", [{ name: "breakfast", openStart: "07:00", openEnd: "11:00", days: [5] }]);
    expect((await book(nz, FRI, "08:00")).status).toBe(200);
    expect((await book(nz, THU, "08:00")).body.code).toBe("outside_hours");
    expect(Object.keys(await availability(nz, FRI))).toEqual(["breakfast"]);
    expect(await availability(nz, THU)).toEqual({});
    expect((await explain(nz, FRI, "10:30")).available).toBe(true);
    expect((await explain(nz, THU, "08:00")).reasons[0].details.rule).toBe("weekday");

    // Los Angeles (UTC-8): Thursday 21:00 local is Friday 05:00 UTC.
    const la = await seedVenue("America/Los_Angeles", [{ name: "dinner", openStart: "20:00", openEnd: "23:00", days: [4] }]);
    expect((await book(la, THU, "21:00")).status).toBe(200);
    expect((await book(la, FRI, "21:00")).body.code).toBe("outside_hours");
    expect((await explain(la, THU, "20:00")).reasons.filter((r) => r.code === "outside_hours")).toEqual([]);
  });

  it("gives an overnight service to the day it opens", async () => {
    const venue = await seedVenue("Europe/Madrid", [{ name: "late", openStart: "18:00", openEnd: "01:00", days: [5] }], [4, 4]);
    expect((await book(venue, FRI, "23:30")).status).toBe(200);
    expect((await book(venue, SAT, "00:30")).status).toBe(200);
    expect((await book(venue, SAT, "18:00")).body.code).toBe("outside_hours");
    expect((await book(venue, SUN, "00:30")).body.code).toBe("outside_hours");
    expect((await book(venue, THU, "00:30")).body.code).toBe("outside_hours");

    const fri = (await availability(venue, FRI)).late.map((s) => s.time);
    expect(fri).toContain("00:30");
    expect(await availability(venue, SAT)).toEqual({});
    expect((await explain(venue, SAT, "00:30")).reasons.filter((r) => r.code === "outside_hours")).toEqual([]);
    expect((await explain(venue, SUN, "00:30")).reasons[0].details.rule).toBe("weekday");
    expect((await explain(venue, SAT, "18:00")).reasons[0].details.rule).toBe("weekday");
  });

  it("holds walk-ins to the weekday and still skips the slot grid", needsClock, async () => {
    const venue = await seedVenue("Europe/Madrid", [{ name: "dinner", openStart: "19:00", openEnd: "23:00", days: [4] }]);
    // On each day: a walk-in is of the night running (C156).
    await setClock(instantAt(MON, "20:00"));
    const closed = await book(venue, MON, "20:00", "/reservations/walk-in");
    await setClock(instantAt(THU, "20:07"));
    expect((await book(venue, THU, "20:07", "/reservations/walk-in")).status).toBe(200);
    expect(closed.status).toBe(400);
    expect(closed.body.code).toBe("outside_hours");
  });

  it("publishes each service only for its own days in the JSON-LD", async () => {
    const venue = await seedVenue("Europe/Madrid", [
      { name: "lunch", openStart: "13:00", openEnd: "16:00", days: [6, 7] },
      { name: "dinner", openStart: "20:00", openEnd: "23:30" },
      { name: "late", openStart: "22:00", openEnd: "02:00", days: [5] },
    ]);
    const profile = { publicProfileEnabled: true, street: "Calle 1", locality: "Madrid", country: "ES" };
    expect((await venue.asAdmin("/public-profile", { method: "PUT", body: profile })).status).toBe(200);
    const res = await request(`/v1/venues/${venue.id}/public.jsonld`);
    expect(res.status).toBe(200);
    const doc = res.body as { openingHoursSpecification: { dayOfWeek: string[]; opens: string; closes: string }[] };
    const s = "https://schema.org/";
    const byOpen = Object.fromEntries(doc.openingHoursSpecification.map((e) => [e.opens, e]));
    expect(byOpen["13:00"].dayOfWeek).toEqual([`${s}Saturday`, `${s}Sunday`]);
    expect(byOpen["20:00"].dayOfWeek).toHaveLength(7);
    expect(byOpen["22:00"]).toMatchObject({ dayOfWeek: [`${s}Friday`], closes: "02:00" });
  });

  it("lists each slot with the date that books it, past midnight too", async () => {
    // Friday only: sent with the Friday's date, 00:30 would be Thursday night's, which is not served.
    const venue = await seedVenue("Europe/Madrid",
      [{ name: "late", openStart: "23:00", openEnd: "01:00", days: [5] }],
      [2],
    );
    const slots = (await availability(venue, FRI)).late;
    expect(slots.map((s) => [s.time, s.date])).toEqual([
      ["23:00", FRI],
      ["23:15", FRI],
      ["23:30", FRI],
      ["23:45", FRI],
      ["00:00", SAT],
      ["00:15", SAT],
      ["00:30", SAT],
      ["00:45", SAT],
    ]);
    const listed = async (time: string) =>
      (await availability(venue, FRI)).late.find((s) => s.time === time)!;

    for (const { date, time } of slots) {
      const created = await book(venue, date, time);
      expect(created.status, `create ${date} ${time}`).toBe(200);
      expect(await listed(time), `listed ${time}`).toMatchObject({ date, available: false });
      await cancel(venue, created.body.id);
    }

    const early = await listed("23:00");
    const late = await listed("00:30");
    const created = await book(venue, early.date, early.time);
    const moved = await venue.post(`/reservations/${created.body.id}/modify`, { date: late.date, time: late.time, version: 1 });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ date: SAT, time: "00:30" });
  });

  it("rejects an invalid days list and changes nothing", async () => {
    const venue = await seedVenue("Europe/Madrid", [{ name: "dinner", openStart: "19:00", openEnd: "23:00", days: [2] }]);
    for (const days of [[], [0], [8], [1, 1], [1.5], ["1"], null, "1", {}, [1, 2, 3, 4, 5, 6, 7, 7]]) {
      const res = await setService(venue, { name: "dinner", openStart: "10:00", openEnd: "11:00", days });
      expect(res.status, JSON.stringify(days)).toBe(400);
      expect(res.body.code).toBe("invalid_request");
    }
    const [dinner] = await listServices(venue);
    expect(dinner).toMatchObject({ openStart: "19:00", days: [2] });
  });

  it("lets only an admin write days, and keeps venues apart", async () => {
    const a = await seedVenue("Europe/Madrid", [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }]);
    const b = await seedVenue("Europe/Madrid", [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }]);
    const body = { name: "dinner", openStart: "19:00", openEnd: "23:00", days: [1] };
    for (const key of [a.write, a.read]) {
      const res = await setService(a, body, key);
      expect(res.status).toBe(403);
    }
    expect((await listServices(a))[0].days).toHaveLength(7);
    expect((await setService(a, body)).status).toBe(200);
    expect((await listServices(a))[0].days).toEqual([1]);
    expect((await listServices(b))[0].days).toHaveLength(7);
    expect((await book(b, THU, "20:00")).status).toBe(200);
  });

  it("refuses days from the admin key of another venue", needsAdminKey, async () => {
    const a = await seedVenue("Europe/Madrid", [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }]);
    const b = await seedVenue("Europe/Madrid", [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }]);
    const body = { name: "dinner", openStart: "19:00", openEnd: "23:00", days: [1] };
    expect((await setService(a, body, await b.adminKey())).status).toBeGreaterThanOrEqual(400);
    expect((await listServices(a))[0].days).toHaveLength(7);
  });

  it("agrees across create, availability and the explanation over a grid", async () => {
    const venue = await seedVenue("Europe/Madrid",
      [
        { name: "lunch", openStart: "12:00", openEnd: "16:00", days: [1, 2, 3, 4, 5] },
        { name: "dinner", openStart: "19:00", openEnd: "23:00", days: [4, 5, 6, 7] },
        { name: "late", openStart: "22:00", openEnd: "01:00", days: [5] },
      ],
      [4],
    );
    const dates = [MON, TUE, WED, THU, FRI, SAT, SUN];
    const times = ["00:00", "00:30", "11:30", "12:00", "14:30", "15:45", "16:00", "19:00", "21:30", "22:30", "23:30"];
    let checked = 0;
    for (const date of dates) {
      const avail = await availability(venue, date);
      const free = new Set(
        Object.values(avail)
          .flat()
          .filter((s) => s.available)
          .map((s) => s.time),
      );
      for (const time of times) {
        const e = await explain(venue, date, time);
        const r = await book(venue, date, time);
        expect(r.status === 200, `create ${date} ${time}`).toBe(e.available);
        if (r.status === 200) await cancel(venue, r.body.id);
        else expect(r.body.code).toBe(e.reasons[0].code);
        // A time past midnight belongs to the previous date's grid, so only the
        // evening times are compared with that date's availability.
        if (time >= "11:00") expect(free.has(time), `availability ${date} ${time}`).toBe(e.available);
        checked++;
      }
    }
    expect(checked).toBe(dates.length * times.length);
  });

  // Stored later-opening first, and its name sorts first, so neither the row order nor the key order
  // gives the right answer by chance.
  it("gives a time two services cover to the one that opens first, then by name", async () => {
    const venue = await seedVenue("Europe/Madrid", [
      { name: "a-late", openStart: "21:00", openEnd: "23:30" },
      { name: "z-dinner", openStart: "20:00", openEnd: "23:00" },
      { name: "m-lunch-b", openStart: "13:00", openEnd: "16:00" },
      { name: "b-lunch-a", openStart: "13:00", openEnd: "16:00" },
    ]);
    const serviceOf = async (time: string) => ((await book(venue, SAT, time)).body as { service: string }).service;
    expect(await serviceOf("21:30")).toBe("z-dinner");
    expect(await serviceOf("13:30")).toBe("b-lunch-a");
  });
});
