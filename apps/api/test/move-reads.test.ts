// ADR-0028, section 10, C92 and the last sentence of C84: the availability reads that name a reservation answer what
// a move of it would.
import { sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { addDays, localDateTime } from "../src/lib/time";
import { onTheDay, saturdayAhead } from "./dates";

const VENUE = "reads";
const OTHER = "reads-other";
const WRITER = "reads-writer";
const READER = "reads-reader";
const ADMIN = "reads-admin";
const SAT = saturdayAhead();
const SUN = addDays(SAT, 1);
const MON = addDays(SAT, 2);
const PAST = addDays(localDateTime(new Date(), "Europe/Madrid").date, -3);
const EVA = { name: "Eva Prieto", contact: "eva@example.com" };

async function reset() {
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guests, guest_blocklist, grants, api_keys, services, tables, venue_online_booking, venues RESTART IDENTITY CASCADE`,
  );
  await db.insert(venues).values({
    enabled: true,
    id: VENUE,
    name: "Casa Reads",
    timezone: "Europe/Madrid",
    turnTimes: [
      { upTo: 2, minutes: 90 },
      { upTo: 8, minutes: 150 },
    ],
  });
  await db.insert(venues).values({ enabled: true, id: OTHER, timezone: "Europe/Madrid" });
  await db.insert(services).values([
    { venueId: VENUE, name: "lunch", openStart: "13:00", openEnd: "17:00" },
    { venueId: VENUE, name: "dinner", openStart: "19:00", openEnd: "23:30" },
  ]);
  await db.insert(tables).values([
    { id: "a", venueId: VENUE, name: "a", seats: 2 },
    { id: "b", venueId: VENUE, name: "b", seats: 2 },
    { id: "c", venueId: VENUE, name: "c", seats: 6 },
    { id: "t", venueId: VENUE, name: "t", seats: 2, zone: "terrace" },
  ]);
  await addKey(db, WRITER, "writer", [VENUE], "write");
  await addKey(db, READER, "reader", [VENUE], "read");
  await addKey(db, ADMIN, "admin", [VENUE, OTHER], "admin");
}

beforeAll(async () => {
  await migrateDb();
});
beforeEach(reset);

async function post(path: string, body?: unknown, apikey = WRITER) {
  const res = await app.request(`/v1/venues/${VENUE}${path}`, {
    method: "POST",
    headers: { apikey, "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function get(path: string, apikey = READER, venue = VENUE) {
  const res = await app.request(`/v1/venues/${venue}${path}`, { headers: { apikey } });
  return { status: res.status, body: (await res.json()) as any };
}

async function booked(extra: object = {}): Promise<any> {
  const res = await post("/reservations", { date: SAT, time: "20:00", partySize: 2, ...extra });
  expect(res.body).toMatchObject({ status: "booked" });
  return res.body;
}

const read = async (id: string) => (await get(`/reservations/${id}`)).body;

async function move(id: string, body: object) {
  const { version } = await read(id);
  return post(`/reservations/${id}/modify`, { version, ...body });
}

async function config(set: Partial<typeof venues.$inferInsert>) {
  await db.update(venues).set(set).where(sql`id = ${VENUE}`);
}

interface Asked {
  date?: string;
  time?: string;
  partySize?: number;
  zone?: string;
}

/** The explanation for the reservation, with what `asked` leaves out taken from it. */
async function explain(id: string, asked: Asked = {}) {
  const r = await read(id);
  const { date, time, partySize, zone } = { date: r.date, time: r.time, partySize: r.partySize, ...asked };
  const query = new URLSearchParams({ date, time, partySize: String(partySize), reservationId: id });
  if (zone !== undefined) query.set("zone", zone);
  const res = await get(`/availability/explain?${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

async function grid(date: string, partySize: number, reservationId?: string, zone?: string) {
  const query = new URLSearchParams({ date, partySize: String(partySize) });
  if (reservationId !== undefined) query.set("reservationId", reservationId);
  if (zone !== undefined) query.set("zone", zone);
  const res = await get(`/availability?${query}`);
  expect(res.status).toBe(200);
  const slots = Object.values(res.body.availability).flat() as { time: string; available: boolean }[];
  return new Map(slots.map((s) => [s.time, s.available]));
}

/** Asks, then sends the same change as a modify, and checks that the two say the same. */
async function agrees(id: string, asked: Asked, expected: string | null) {
  const said = await explain(id, asked);
  expect(said.available ? null : said.reasons[0].code, "the explanation").toBe(expected);
  const res = await move(id, asked);
  expect(res.status === 200 ? null : res.body.code, "the modify").toBe(expected);
  return said;
}

describe("C92 the reads leave the reservation out", () => {
  it("reads its own tables as free for an overlapping time", async () => {
    await booked({ tables: ["a"] });
    await booked({ tables: ["c"] });
    await booked({ tables: ["t"] });
    const r = await booked({ tables: ["b"] });
    const without = await get(`/availability/explain?date=${SAT}&time=20:30&partySize=2`);
    expect(without.body.reasons[0].code).toBe("no_suitable_table");
    expect((await grid(SAT, 2)).get("20:30")).toBe(false);

    expect((await grid(SAT, 2, r.id)).get("20:30")).toBe(true);
    expect((await grid(SAT, 2, r.id)).get("20:00")).toBe(true);
    expect((await explain(r.id)).available).toBe(true);
    expect(await explain(r.id, { time: "20:30" })).toMatchObject({ available: true, reasons: [], nearest: [] });
    expect((await move(r.id, { time: "20:30" })).body).toMatchObject({ time: "20:30", tables: ["b"] });
  });

  it("does not count its covers under the overbooking ceiling", async () => {
    await config({ overbookingCeiling: 4 });
    await booked({ tables: ["a", "b", "c", "t"], partySize: 8, time: "20:00" });
    const r = await booked({ time: "20:00", partySize: 4 });
    expect(r.tables).toEqual([]);
    const without = await get(`/availability/explain?date=${SAT}&time=20:30&partySize=4`);
    expect(without.body.reasons[0].code).toBe("no_suitable_table");
    expect((await grid(SAT, 4, r.id)).get("20:30")).toBe(true);
    await agrees(r.id, { time: "20:30" }, null);
  });

  it("offers nearest times with the same reservation left out", async () => {
    await booked({ tables: ["a", "b", "c", "t"], partySize: 8, time: "13:00" });
    const r = await booked({ tables: ["a", "b", "c", "t"], partySize: 8, time: "19:00" });
    const without = await get(`/availability/explain?date=${SAT}&time=18:00&partySize=8`);
    expect(without.body.nearest).toEqual(["16:30", "16:15", "16:00"]);
    expect((await explain(r.id, { time: "18:00" })).nearest).toEqual(["19:00", "16:45", "19:15"]);
  });

  it("holds no guest data, reservation id or table id", async () => {
    const r = await booked({ guest: EVA, tables: ["c"] });
    for (const asked of [{}, { time: "18:00" }, { partySize: 40 }]) {
      const text = JSON.stringify(await explain(r.id, asked));
      for (const secret of [r.id, EVA.name, EVA.contact]) expect(text).not.toContain(secret);
      expect(text).not.toContain("tableIds");
    }
  });
});

describe("C84 and C92 the explanation names the code the move fails with", () => {
  const rules: [string, Partial<typeof venues.$inferInsert>, Asked, string | null][] = [
    ["no service covers the time", {}, { time: "18:00" }, "outside_hours"],
    ["off the slot grid", {}, { time: "20:07" }, "outside_hours"],
    ["after the last seating", { lastSeatingOffsetMinutes: 60 }, { time: "23:00" }, "outside_hours"],
    ["within the lead time", { leadTimeMinutes: 60 }, { date: PAST }, "lead_time_violation"],
    ["a start in the past with no lead time", {}, { date: PAST }, null],
    ["beyond the horizon", { maxAdvanceDays: 5 }, { time: "21:00" }, "beyond_booking_horizon"],
    ["a blocked date", { blockedDates: [{ from: SUN, to: SUN }] }, { date: SUN }, "date_blocked"],
    ["more than the venue seats", {}, { time: "21:00", partySize: 40 }, "party_size_too_large"],
    ["a party that grows past the venue at its own time", {}, { partySize: 40 }, "party_size_too_large"],
    ["more than the zone seats", {}, { time: "21:00", partySize: 4, zone: "terrace" }, "party_size_too_large"],
    ["a zone with no table", {}, { zone: "roof" }, "party_size_too_large"],
  ];

  it.each(rules)("%s", async (_name, set, asked, expected) => {
    const r = await booked();
    if (Object.keys(set).length > 0) await config(set);
    await agrees(r.id, asked, expected);
  });

  it("a weekday the venue does not serve", async () => {
    const r = await booked();
    await db.execute(sql`update services set days = '{6}'`);
    const said = await agrees(r.id, { date: SUN }, "outside_hours");
    expect(said.reasons[0].details.rule).toBe("weekday");
  });

  it.each([
    ["below the service minimum", { minPartySize: 3 }, 2, "party_size_too_small"],
    ["above the service maximum", { maxPartySize: 3 }, 4, "party_size_too_large"],
  ])("a party %s", async (_name, limits, partySize, expected) => {
    const r = await booked();
    await db.update(services).set(limits);
    await agrees(r.id, { date: SUN, partySize }, expected);
  });

  it("no free table", async () => {
    await booked({ date: SUN, tables: ["a", "b", "c", "t"], partySize: 8 });
    const r = await booked();
    const said = await agrees(r.id, { date: SUN }, "no_suitable_table");
    expect(said.reasons[0].details).toMatchObject({ tablesFree: 0, tablesTotal: 4 });
  });

  it("the daily cap on another date, after the service limit and before the tables", async () => {
    await booked({ date: SUN, time: "13:00", guest: EVA });
    const r = await booked({ guest: EVA });
    await booked({ date: SUN, tables: ["a", "b", "c", "t"], partySize: 8 });
    await config({ maxActivePerGuestPerDay: 1 });
    await db.update(services).set({ maxPartySize: 6 });

    const said = await explain(r.id, { date: SUN, partySize: 8 });
    expect(said.reasons.map((x: any) => x.code)).toEqual(["party_size_too_large", "guest_booking_limit", "no_suitable_table"]);
    expect(said.reasons[1].details).toEqual({ maxActivePerGuestPerDay: 1 });
    expect([...(await grid(SUN, 2, r.id)).values()]).not.toContain(true);
    expect([...(await grid(SUN, 2)).values()]).toContain(true);

    await agrees(r.id, { date: SUN }, "guest_booking_limit");
  });

  it("no cap within the booking's own date, even over it", async () => {
    await booked({ time: "13:00", guest: EVA });
    const r = await booked({ guest: EVA });
    await config({ maxActivePerGuestPerDay: 1 });
    expect((await grid(SAT, 2, r.id)).get("21:00")).toBe(true);
    await agrees(r.id, { time: "21:00" }, null);
  });

  it("no cap for the booking that reaches it, itself left out, or for a booking without a guest", async () => {
    const r = await booked({ guest: EVA });
    const anonymous = await booked();
    await booked({ date: MON, time: "13:00", guest: EVA });
    await config({ maxActivePerGuestPerDay: 2 });
    await agrees(r.id, { date: MON, time: "21:00" }, null);
    await config({ maxActivePerGuestPerDay: 1 });
    await agrees(anonymous.id, { date: MON, time: "19:00" }, null);
  });
});

// ADR-0028, amendment of 2026-11-28: staff may keep a booking on tables outside its zone.
async function indoorsFromTerrace() {
  const r = await booked({ zone: "terrace" });
  expect((await post(`/reservations/${r.id}/modify`, { tables: ["c"] })).body).toMatchObject({
    zone: "terrace",
    tables: ["c"],
  });
  return r;
}

describe("C92 the zone", () => {
  it("is the reservation's own unless the explanation names one, and \"\" names none", async () => {
    await booked({ date: SUN, tables: ["t"] });
    const r = await booked({ zone: "terrace" });
    const own = await explain(r.id, { date: SUN });
    expect(own.reasons[0]).toMatchObject({ code: "no_suitable_table", details: { zone: "terrace", tablesTotal: 1 } });
    expect(own).not.toHaveProperty("zone");
    expect((await grid(SUN, 2, r.id)).get("20:00")).toBe(false);
    expect((await explain(r.id, { date: SUN, zone: "" })).available).toBe(true);
    await agrees(r.id, { date: SUN }, "no_suitable_table");
    await agrees(r.id, { date: SUN, zone: "" }, null);
  });

  it("keeps the tables held outside it for a party change at the booking's own time", async () => {
    const r = await indoorsFromTerrace();
    expect((await grid(SAT, 4, r.id)).get("20:00")).toBe(true);
    // At any other time the zone applies, and it seats 2.
    expect((await grid(SAT, 4, r.id)).get("20:30")).toBe(false);
    await agrees(r.id, { partySize: 4 }, null);
    expect((await read(r.id)).tables).toEqual(["c"]);
  });

  it("applies to the tables held outside it once the time changes", async () => {
    const r = await indoorsFromTerrace();
    await agrees(r.id, { time: "20:30", partySize: 4 }, "party_size_too_large");
  });

  it("applies once the zone changes at the booking's own time", async () => {
    const r = await indoorsFromTerrace();
    await db.execute(sql`update tables set zone = 'roof' where id = 'a'`);
    await agrees(r.id, { partySize: 4, zone: "roof" }, "party_size_too_large");
  });

  it("lets a booking whose zone no table has any more shrink on the tables it holds", async () => {
    const r = await booked({ zone: "terrace" });
    await db.execute(sql`update tables set zone = '' where id = 't'`);
    expect((await grid(SAT, 1, r.id)).get("20:00")).toBe(true);
    await agrees(r.id, { partySize: 1 }, null);
  });
});

describe("C92 the grid takes the zone of the move", () => {
  it("is the reservation's own when left out, and \"\" names none", async () => {
    await booked({ date: SUN, tables: ["t"] });
    const r = await booked({ zone: "terrace" });
    expect((await grid(SUN, 2, r.id)).get("20:00")).toBe(false);
    expect((await grid(SUN, 2, r.id, "terrace")).get("20:00")).toBe(false);
    expect((await grid(SUN, 2, r.id, "")).get("20:00")).toBe(true);
    expect([...(await grid(SUN, 2, r.id, "roof")).values()]).not.toContain(true);
  });

  it("is refused without a reservationId (C155)", async () => {
    for (const zone of ["", "terrace", "roof"]) {
      expect(await get(`/availability?date=${SAT}&partySize=2&zone=${zone}`)).toMatchObject({
        status: 400,
        body: { details: { fields: [{ path: "zone", problem: "invalid" }, { path: "reservationId", problem: "missing" }] } },
      });
    }
  });

  // The terrace's one table is taken at 13:00 and 20:00, and indoors all is taken at 13:00: each zone refuses its own times.
  async function split(own: string, date: string) {
    await reset();
    await booked({ date, tables: ["t"] });
    await booked({ date, time: "13:00", tables: ["t"] });
    await booked({ date, time: "13:00", tables: ["a", "b", "c"], partySize: 8 });
    return booked({ zone: own, time: own === "terrace" ? "15:00" : "20:00" });
  }

  it.each([
    ["into a zone", "", "terrace", SUN],
    ["out of a zone", "terrace", "", SUN],
    ["into a zone at the booking's own date", "", "terrace", SAT],
  ])("lists what the modify does, %s", async (_name, own, zone, date) => {
    let r = await split(own, date);
    const times = [...(await grid(date, 2, r.id, zone)).keys()];
    expect(times.length).toBeGreaterThan(10);
    const seen = new Set<boolean>();
    for (const time of times) {
      r = await split(own, date);
      const available = (await grid(date, 2, r.id, zone)).get(time)!;
      const said = await explain(r.id, { date, time, zone });
      const res = await move(r.id, { date, time, zone });
      expect(res.status === 200, `modify at ${time}: ${res.body.code}`).toBe(available);
      expect(said.available, `explain at ${time}`).toBe(available);
      if (res.status === 200) expect(res.body.zone).toBe(zone);
      seen.add(available);
    }
    expect(seen).toEqual(new Set([true, false]));
  }, 120_000);

  it("stops exempting the tables held outside the booking's zone", async () => {
    const r = await indoorsFromTerrace();
    await db.execute(sql`update tables set zone = 'roof' where id = 'a'`);
    expect((await grid(SAT, 4, r.id)).get("20:00")).toBe(true);
    expect((await grid(SAT, 4, r.id, "roof")).get("20:00")).toBe(false);
    await agrees(r.id, { partySize: 4, zone: "roof" }, "party_size_too_large");
  });
});

describe("C92 the booking's own date and time", () => {
  it("is checked in the window the booking holds, whatever the turn times say now", async () => {
    const r = await booked({ tables: ["a"] });
    await booked({ tables: ["a"], time: "21:30" });
    for (const id of ["b", "c", "t"]) await booked({ tables: [id], time: "20:00", partySize: id === "c" ? 6 : 2 });
    await config({ turnTimes: [{ upTo: 8, minutes: 180 }] });
    expect((await explain(r.id)).available).toBe(true);
    expect((await grid(SAT, 2, r.id)).get("20:00")).toBe(true);
    // A new party size takes the new turn time, which runs into the 21:30 booking.
    await agrees(r.id, { partySize: 1 }, "no_suitable_table");
  });
});

/** The whole placement a read asks about, so that a modify can carry the same values, equal ones included. */
async function sameAsAsked(id: string, asked: Asked) {
  const { date, time, partySize, zone } = await read(id);
  return { date, time, partySize, zone, ...asked };
}

// Rules the booking's own slot comes to break after it was made. `listed` says whether that time is still one of a
// service's slot intervals on that day.
const SINCE: [string, () => Promise<unknown>, string, boolean][] = [
  ["a blocked date", () => config({ blockedDates: [{ from: SAT, to: SAT }] }), "date_blocked", true],
  ["a lead time it is now within", () => config({ leadTimeMinutes: 5_000_000 }), "lead_time_violation", true],
  ["a horizon it is now beyond", () => config({ maxAdvanceDays: 0 }), "beyond_booking_horizon", true],
  ["a last seating now before it", () => config({ lastSeatingOffsetMinutes: 240 }), "outside_hours", true],
  ["a service minimum above the party", () => db.update(services).set({ minPartySize: 6 }), "party_size_too_small", true],
  ["a service maximum below the party", () => db.update(services).set({ maxPartySize: 1 }), "party_size_too_large", true],
  ["a slot interval it is now off", () => config({ slotIntervalMinutes: 45 }), "outside_hours", false],
  ["hours that no longer cover it", () => db.execute(sql`update services set open_start = '21:00' where name = 'dinner'`), "outside_hours", false],
  ["a weekday no longer served", () => db.execute(sql`update services set days = '{7}'`), "outside_hours", false],
];

describe("C92 the booking's own date and time answers what the modify answers", () => {
  it.each(SINCE)("accepts a party change, a zone change and no change under %s", async (_name, since, code, listed) => {
    for (const asked of [{ partySize: 1 }, { zone: "terrace" }, {}]) {
      await reset();
      const r = await booked();
      await since();
      // The rule is in force: a create of the same slot is refused by it.
      const create = await post("/reservations", { date: SAT, time: "20:00", partySize: 2 });
      expect(create.body.code).toBe(code);

      const body = await sameAsAsked(r.id, asked);
      expect(await explain(r.id, asked)).toMatchObject({ available: true, reasons: [], nearest: [] });
      expect((await grid(SAT, body.partySize, r.id, asked.zone)).get("20:00")).toBe(listed ? true : undefined);
      const res = await move(r.id, body);
      expect(res.status, res.body.code).toBe(200);
      expect(res.body).toMatchObject(body);
    }
  });

  it.each(SINCE)("still names %s for another time", async (_name, since, code) => {
    const r = await booked();
    await since();
    await agrees(r.id, { time: "20:15" }, code);
  });

  it("refuses only for the tables, as the modify does", async () => {
    const r = await booked();
    await config({ blockedDates: [{ from: SAT, to: SAT }] });
    const asked = { partySize: 40 };
    expect((await grid(SAT, 40, r.id)).get("20:00")).toBe(false);
    const said = await agrees(r.id, asked, "party_size_too_large");
    expect(said.reasons.map((x: any) => x.code)).toEqual(["party_size_too_large"]);
    expect(said.nearest).toEqual([]);
  });

  it("looks for no table when nothing changes, even with tables that no longer seat it", async () => {
    const r = await booked({ tables: ["a"] });
    for (const id of ["b", "c", "t"]) await booked({ tables: [id], partySize: id === "c" ? 6 : 2 });
    await db.execute(sql`update tables set seats = 1 where id = 'a'`);
    const body = await sameAsAsked(r.id, {});
    expect(await explain(r.id)).toMatchObject({ available: true, reasons: [], nearest: [] });
    expect((await grid(SAT, 2, r.id)).get("20:00")).toBe(true);
    expect((await move(r.id, body)).body).toMatchObject({ ...body, tables: ["a"], version: r.version });
  });

  it("looks for no table when nothing changes and a booking without tables is over the ceiling", async () => {
    await config({ overbookingCeiling: 4 });
    await booked({ tables: ["a", "b", "c", "t"], partySize: 8 });
    const r = await booked({ partySize: 4 });
    expect(r.tables).toEqual([]);
    await config({ overbookingCeiling: 0 });
    expect((await explain(r.id)).available).toBe(true);
    expect((await grid(SAT, 4, r.id)).get("20:00")).toBe(true);
    expect((await move(r.id, await sameAsAsked(r.id, {}))).body).toMatchObject({ version: r.version, tables: [] });
    // A party change does search, and finds nothing.
    await agrees(r.id, { partySize: 3 }, "no_suitable_table");
  });

  it("offers the booking's own time as a nearest time", async () => {
    const r = await booked();
    await config({ blockedDates: [{ from: SAT, to: SAT }] });
    const said = await agrees(r.id, { time: "20:15" }, "date_blocked");
    expect(said.nearest).toEqual(["20:00"]);
    expect([...(await grid(SAT, 2, r.id))].filter(([, free]) => free).map(([time]) => time)).toEqual(["20:00"]);
    expect((await move(r.id, await sameAsAsked(r.id, { time: said.nearest[0] }))).status).toBe(200);
  });
});

describe("C92 availability and the modify agree on every listed time", () => {
  async function busy() {
    await reset();
    const r = await booked({ date: SUN, time: "20:00", partySize: 4, guest: EVA });
    await booked({ date: SUN, time: "21:00", partySize: 4, tables: ["a", "b"] });
    await booked({ date: SUN, time: "13:00", tables: ["c"], partySize: 6 });
    await booked({ date: SUN, time: "13:30", tables: ["a", "b"], partySize: 4 });
    await booked({ date: SAT, time: "13:00", guest: EVA });
    return r;
  }

  it.each([
    ["the same date", SUN, 4],
    ["the same date with a larger party", SUN, 6],
    ["a date the guest cap closes", SAT, 4],
  ])("on %s", async (_name, date, partySize) => {
    let r = await busy();
    await config({ maxActivePerGuestPerDay: 1 });
    const times = [...(await grid(date, partySize, r.id)).keys()];
    expect(times.length).toBeGreaterThan(10);
    const seen = new Set<boolean>();
    for (const time of times) {
      r = await busy();
      await config({ maxActivePerGuestPerDay: 1 });
      const available = (await grid(date, partySize, r.id)).get(time)!;
      const said = await explain(r.id, { date, time, partySize });
      expect(said.available, `explain at ${time}`).toBe(available);
      const res = await move(r.id, { date, time, partySize });
      expect(res.status === 200, `modify at ${time}: ${res.body.code}`).toBe(available);
      if (!available) expect(res.body.code, `code at ${time}`).toBe(said.reasons[0].code);
      seen.add(available);
    }
    if (date === SUN) expect(seen).toEqual(new Set([true, false]));
    else expect(seen).toEqual(new Set([false]));
  }, 120_000);
});

describe("C92 who and what can be asked about", () => {
  const both = (id: string) => [
    `/availability?date=${SAT}&partySize=2&reservationId=${id}`,
    `/availability/explain?date=${SAT}&time=20:00&partySize=2&reservationId=${id}`,
  ];

  it.each(["seated", "attended", "no_show", "cancelled"])("refuses a %s reservation", async (status) => {
    const r = await booked();
    if (status === "cancelled") await post(`/reservations/${r.id}/cancel`);
    if (status === "no_show") await onTheDay(SAT, () => post(`/reservations/${r.id}/status`, { status }));
    if (status === "seated" || status === "attended") {
      await onTheDay(SAT, () => post(`/reservations/${r.id}/status`, { status: "seated" }));
    }
    if (status === "attended") await post(`/reservations/${r.id}/status`, { status });
    expect((await read(r.id)).status).toBe(status);
    for (const path of both(r.id)) {
      expect(await get(path)).toMatchObject({ status: 409, body: { code: "invalid_transition" } });
    }
  });

  it("does not find an unknown reservation, an empty id or another venue's", async () => {
    const r = await booked();
    for (const id of [crypto.randomUUID(), "", "%00"]) {
      for (const path of both(id)) {
        expect(await get(path)).toMatchObject({ status: 404, body: { code: "reservation_not_found" } });
      }
    }
    for (const path of both(r.id)) {
      expect(await get(path, ADMIN, OTHER)).toMatchObject({ status: 404, body: { code: "reservation_not_found" } });
      expect((await get(path, READER)).status).toBe(200);
    }
  });

  it("is refused by the public availability", async () => {
    const r = await booked({ tables: ["a", "b", "c", "t"], partySize: 8 });
    const enabled = await app.request(`/v1/venues/${VENUE}/online-booking`, {
      method: "PUT",
      headers: { apikey: ADMIN, "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, privacyNoticeUrl: "https://casa.example.com/privacy" }),
    });
    expect(enabled.status).toBe(200);
    const { bookingKey } = (await enabled.json()) as { bookingKey: string };
    const ask = async (extra: string) =>
      (await app.request(`/v1/public/${bookingKey}/availability?date=${SAT}&partySize=2${extra}`)).json();
    const plain = (await ask("")) as { times: string[] };
    expect(plain.times).not.toContain("20:00");
    expect(plain.times.length).toBeGreaterThan(0);
    expect(await ask(`&reservationId=${r.id}`)).toMatchObject({ code: "invalid_request", details: { fields: [{ path: "reservationId", problem: "unknown" }] } });
  });
});
