// C145: what a booking says once the venue deletes a table it held.
import { describe, expect, it } from "vitest";
import { addDays, daysAhead, newVenue, type Venue } from "./kit";

const DATE = daysAhead(20);
/** For the bookings that are seated: one of a day to come is refused (C156). */
const YESTERDAY = daysAhead(-1);
const TIME = "21:00";

const room = (tables: (string | { id: string; zone: string })[], config: Record<string, unknown> = {}) =>
  newVenue({
    services: [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }],
    tables: tables.map((table) => (typeof table === "string" ? { id: table } : table)).map((table) => ({ name: `Table ${table.id}`, seats: 4, ...table })),
    config,
  });

async function book(venue: Venue, name: string, extra: Record<string, unknown> = {}) {
  const res = await venue.post("/reservations", { date: DATE, time: TIME, partySize: 4, guest: { name }, ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as { id: string; version: number; tables: string[] };
}

async function ok(reply: Promise<{ status: number; body: any }>) {
  const { status, body } = await reply;
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
}

const drop = (venue: Venue, id: string) => ok(venue.asAdmin(`/tables/${id}`, { method: "DELETE" }));
const add = (venue: Venue, id: string) => ok(venue.asAdmin("/tables", { body: { id, name: `Table ${id}`, seats: 4 } }));
const read = (venue: Venue, id: string) => ok(venue.get(`/reservations/${id}`));
const setStatus = (venue: Venue, id: string, status: string) => venue.post(`/reservations/${id}/status`, { status });
const modify = (venue: Venue, id: string, body: Record<string, unknown>) => venue.post(`/reservations/${id}/modify`, body);

/** The tables of a reservation in every staff read that lists it. */
async function everyRead(venue: Venue, id: string, day = DATE) {
  // The list by principal answers the caller's own bookings, and `book` books with the write key.
  const listed = async (path: string) => (await ok(venue.get(path, venue.write))).reservations.find((r: any) => r.id === id).tables;
  return {
    get: (await read(venue, id)).tables,
    agendaByNight: await listed(`/agenda?night=${day}`),
    agendaByDate: await listed(`/agenda?date=${day}`),
    searchByNight: await listed(`/reservations/search?nightStart=${day}&nightEnd=${addDays(day, 1)}`),
    searchByDate: await listed(`/reservations/search?dateStart=${day}&dateEnd=${addDays(day, 1)}`),
    listByPrincipal: await listed("/reservations"),
  };
}

const inEveryRead = (tables: string[]) => ({
  get: tables,
  agendaByNight: tables,
  agendaByDate: tables,
  searchByNight: tables,
  searchByDate: tables,
  listByPrincipal: tables,
});

describe("a booking whose table the venue deletes", () => {
  it("reads without it everywhere while it is booked", async () => {
    const venue = await room(["1"]);
    const ana = await book(venue, "Ana");
    expect(await everyRead(venue, ana.id)).toEqual(inEveryRead(["1"]));
    await drop(venue, "1");
    expect(await everyRead(venue, ana.id)).toEqual(inEveryRead([]));
  });

  it("cannot be seated until staff give it a table, and the refusal writes nothing", async () => {
    const venue = await room(["1"]);
    const ana = await book(venue, "Ana", { date: YESTERDAY });
    await drop(venue, "1");

    const refused = await setStatus(venue, ana.id, "seated");
    expect([refused.status, refused.body.code]).toEqual([409, "table_required"]);
    expect(await read(venue, ana.id)).toMatchObject({ status: "booked", version: ana.version });

    await add(venue, "T1");
    expect(await ok(modify(venue, ana.id, { tables: ["T1"], version: ana.version }))).toMatchObject({ tables: ["T1"] });
    expect(await ok(setStatus(venue, ana.id, "seated"))).toMatchObject({ status: "seated", tables: ["T1"] });
  });

  it("reads without it everywhere while the party is seated, and can be given another", async () => {
    const venue = await room(["1", "2"]);
    const ana = await book(venue, "Ana", { date: YESTERDAY, tables: ["1"] });
    await ok(setStatus(venue, ana.id, "seated"));
    await drop(venue, "1");

    expect(await everyRead(venue, ana.id, YESTERDAY)).toEqual(inEveryRead([]));
    const floor = (await ok(venue.get(`/floor?date=${YESTERDAY}&time=21:30`))).tables;
    expect(floor.map((t: any) => [t.id, t.occupied])).toEqual([["2", false]]);

    const { version } = await read(venue, ana.id);
    expect(await ok(modify(venue, ana.id, { tables: ["2"], version }))).toMatchObject({ status: "seated", tables: ["2"] });
  });

  it.each(["attended", "no_show"])("keeps it everywhere once the visit is %s", async (status) => {
    const venue = await room(["1"]);
    const ana = await book(venue, "Ana", { date: YESTERDAY });
    if (status === "attended") await ok(setStatus(venue, ana.id, "seated"));
    await ok(setStatus(venue, ana.id, status));
    await drop(venue, "1");
    expect(await everyRead(venue, ana.id, YESTERDAY)).toEqual(inEveryRead(["1"]));
  });

  it("shows it again when the visit ends after the delete", async () => {
    const venue = await room(["1"]);
    const ana = await book(venue, "Ana", { date: YESTERDAY });
    await ok(setStatus(venue, ana.id, "seated"));
    await drop(venue, "1");
    expect(await ok(setStatus(venue, ana.id, "attended"))).toMatchObject({ tables: ["1"] });
  });

  it("reads with the table that is left of two joined ones, and keeps it when the party fits there", async () => {
    const venue = await room(["1", "2", "3"]);
    const ana = await book(venue, "Ana", { partySize: 8, tables: ["2", "3"] });
    await drop(venue, "2");
    expect(await everyRead(venue, ana.id)).toEqual(inEveryRead(["3"]));
    expect(await ok(modify(venue, ana.id, { partySize: 3, version: ana.version }))).toMatchObject({ tables: ["3"] });
  });

  it("keeps only the tables that exist in the search the app counts with before it removes the next one", async () => {
    const venue = await room(["1", "2"]);
    const ana = await book(venue, "Ana", { partySize: 8, tables: ["1", "2"] });
    const counted = async () => {
      const range = `nightStart=${daysAhead(0)}&nightEnd=${daysAhead(93)}&status=booked&status=seated`;
      return (await ok(venue.get(`/reservations/search?${range}`))).reservations.map((r: any) => [r.id, r.tables.toSorted()]);
    };
    expect(await counted()).toEqual([[ana.id, ["1", "2"]]]);
    await drop(venue, "2");
    expect(await counted()).toEqual([[ana.id, ["1"]]]);
    await drop(venue, "1");
    expect(await counted()).toEqual([[ana.id, []]]);
  });

  it("may be seated on the table that is left, too small as it is", async () => {
    const venue = await room(["1", "2"]);
    const ana = await book(venue, "Ana", { date: YESTERDAY, partySize: 8, tables: ["1", "2"] });
    await drop(venue, "1");
    expect(await ok(setStatus(venue, ana.id, "seated"))).toMatchObject({ status: "seated", partySize: 8, tables: ["2"] });
  });

  it("cannot grow a seated party left without tables until it has one, in the same modify if need be", async () => {
    const venue = await room(["1", "2"]);
    const ana = await book(venue, "Ana", { date: YESTERDAY, partySize: 3, tables: ["1"] });
    const { version } = await ok(setStatus(venue, ana.id, "seated"));
    await drop(venue, "1");
    const refused = await modify(venue, ana.id, { partySize: 4, version });
    expect([refused.status, refused.body.code]).toEqual([409, "no_suitable_table"]);
    expect(await ok(modify(venue, ana.id, { partySize: 4, tables: ["2"], version }))).toMatchObject({ partySize: 4, tables: ["2"] });
  });

  it("is asked about from the tables it still holds, as its modify is", async () => {
    const venue = await room([{ id: "1", zone: "Room" }, { id: "2", zone: "Terrace" }]);
    const ana = await book(venue, "Ana", { zone: "Room" });
    const joined = await ok(modify(venue, ana.id, { tables: ["1", "2"], version: ana.version }));
    await drop(venue, "1");
    // No table of its zone is left, so a party of 3 fits only on the one it holds outside it.
    const why = await ok(venue.get(`/availability/explain?date=${DATE}&time=${TIME}&partySize=3&reservationId=${ana.id}`));
    expect(why).toMatchObject({ available: true, reasons: [] });
    expect(await ok(modify(venue, ana.id, { partySize: 3, version: joined.version }))).toMatchObject({ tables: ["2"] });
  });

  it("writes the tables it reads in the event of a late notice staff acknowledge, which only the export shows", async () => {
    const venue = await room(["1", "2"]);
    const ana = await book(venue, "Ana", { tables: ["1", "2"] });
    const late = await ok(modify(venue, ana.id, { lateMinutes: 10, version: ana.version }));
    await drop(venue, "1");
    const seen = await ok(venue.asAdmin(`/reservations/${ana.id}/late/acknowledge`, { body: { version: late.version } }));
    const { events } = await ok(venue.asAdmin("/export", { body: {} }));
    const tables = (version: number) => events.find((e: any) => e.reservationId === ana.id && e.version === version).placement.to.tables;
    expect([tables(late.version), tables(seen.version)]).toEqual([["1", "2"], ["2"]]);
  });

  it("gets no new version and no event from the delete", async () => {
    const venue = await room(["1"]);
    const ana = await book(venue, "Ana");
    const before = await ok(venue.get("/events"));
    await drop(venue, "1");
    expect(await read(venue, ana.id)).toMatchObject({ version: ana.version, tables: [] });
    expect(await ok(venue.get("/events"))).toEqual(before);
  });

  it("is not touched by the delete of another venue's table with the same id", async () => {
    const [mine, other] = [await room(["1"]), await room(["1"])];
    const ana = await book(mine, "Ana");
    const bea = await book(other, "Bea");
    await drop(other, "1");
    expect((await read(mine, ana.id)).tables).toEqual(["1"]);
    expect((await read(other, bea.id)).tables).toEqual([]);
  });

  it("takes a modify that sends back the tables it reads as no change", async () => {
    const venue = await room(["1"]);
    const ana = await book(venue, "Ana");
    await drop(venue, "1");
    expect(await ok(modify(venue, ana.id, { tables: [], version: ana.version }))).toMatchObject({ version: ana.version, tables: [] });
  });

  it("writes the tables it reads in the history of a later change, and leaves the earlier entries as they were", async () => {
    const venue = await room(["1", "2"]);
    const ana = await book(venue, "Ana", { tables: ["1"] });
    await ok(modify(venue, ana.id, { partySize: 3, version: 1 }));
    const history = async () => (await ok(venue.get(`/reservations/${ana.id}/trace`))).entries;
    const before = await history();
    const feed = (await ok(venue.get("/events"))).events;
    await drop(venue, "1");
    expect(await history()).toEqual(before);
    expect((await ok(venue.get("/events"))).events).toEqual(feed);

    await ok(modify(venue, ana.id, { partySize: 4, version: 2 }));
    const { placement } = (await history()).find((e: any) => e.version === 3);
    expect([placement.from.tables, placement.to.tables]).toEqual([[], ["2"]]);
  });

  it("counts toward the overbooking ceiling as the booking without tables it is, in the reads and in the create", async () => {
    const venue = await room(["1"], { overbookingCeiling: 4 });
    await book(venue, "Ana");
    await drop(venue, "1");
    await add(venue, "T1");
    expect((await book(venue, "Bea")).tables).toEqual(["T1"]);

    const why = await ok(venue.get(`/availability/explain?date=${DATE}&time=${TIME}&partySize=4`));
    expect([why.available, why.reasons.map((r: any) => r.code)]).toEqual([false, ["no_suitable_table"]]);
    const slots = Object.values((await ok(venue.get(`/availability?date=${DATE}&partySize=4`))).availability).flat() as any[];
    expect(slots.find((s) => s.time === TIME)?.available).toBe(false);
    const refused = await venue.post("/reservations", { date: DATE, time: TIME, partySize: 4, guest: { name: "Cira" } });
    expect([refused.status, refused.body.code]).toEqual([409, "no_suitable_table"]);
  });

  it("still counts its covers in pacing, over the seats that are left", async () => {
    const venue = await room(["1", "2"]);
    await book(venue, "Ana", { tables: ["1"] });
    await drop(venue, "1");
    const { pacing } = await ok(venue.get(`/pacing?date=${DATE}`));
    expect(pacing[0].slots.find((s: any) => s.time === TIME)).toMatchObject({ capacity: 4, covers: 4 });
  });
});
