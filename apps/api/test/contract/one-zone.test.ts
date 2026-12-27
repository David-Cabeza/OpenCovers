// C127: the engine joins tables of one zone only. Staff may still name tables of two.
import { afterEach, describe, expect, it } from "vitest";
import { daysAhead, instantAt, needsClock, newVenue, request, resetClock, setClock, type Venue } from "./kit";

const DATE = daysAhead(20);
const TIME = "20:00";
const LATER = "22:00";

type TableOf = [id: string, seats: number, zone?: string];

// Two tables of 2 outside, and a 4 and a 2 inside: only the room seats 6 alone.
const HOUSE: TableOf[] = [["T1", 2, "Terraza"], ["T2", 2, "Terraza"], ["S4", 4, "Sala"], ["S2", 2, "Sala"]];

const house = (tables = HOUSE, config: Record<string, unknown> = {}) =>
  newVenue({
    services: [{ name: "dinner", openStart: "20:00", openEnd: "23:00" }],
    tables: tables.map(([id, seats, zone]) => ({ id, name: id, seats, ...(zone === undefined ? {} : { zone }) })),
    config: { slotIntervalMinutes: 60, turnTimes: [{ upTo: 100, minutes: 60 }], ...config },
  });

async function ok(reply: Promise<{ status: number; body: any }>) {
  const { status, body } = await reply;
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
}

const outcome = async (reply: Promise<{ status: number; body: any }>) => {
  const { status, body } = await reply;
  return status === 200 ? [...body.tables].sort() : body.code;
};

const create = (venue: Venue, extra: Record<string, unknown> = {}) =>
  venue.post("/reservations", { date: DATE, time: TIME, partySize: 6, ...extra });
/** Takes `tables` at `time`, with one person at each. */
const take = (venue: Venue, tables: string[], time = TIME) => ok(create(venue, { time, partySize: tables.length, tables }));
const modify = (venue: Venue, id: string, body: Record<string, unknown>) => venue.post(`/reservations/${id}/modify`, body);
const read = (venue: Venue, id: string) => ok(venue.get(`/reservations/${id}`));

async function offered(venue: Venue, partySize: number, extra = "") {
  const { availability } = await ok(venue.get(`/availability?date=${DATE}&partySize=${partySize}${extra}`));
  const slots = Object.values(availability).flat() as { time: string; available: boolean }[];
  return slots.filter((s) => s.available).map((s) => s.time);
}

const explain = (venue: Venue, partySize: number, extra = "") =>
  ok(venue.get(`/availability/explain?date=${DATE}&time=${TIME}&partySize=${partySize}${extra}`));

afterEach(resetClock);

describe("a party that needs two tables", () => {
  it("gets them in one zone", async () => {
    const venue = await house();
    expect(await offered(venue, 6)).toContain(TIME);
    expect(await outcome(create(venue))).toEqual(["S2", "S4"]);
  });

  it("gets none when no zone seats it alone, from staff or from a key, and the hour is not offered", async () => {
    const venue = await house();
    await take(venue, ["S2"]);
    expect(await offered(venue, 6)).toEqual(["21:00", "22:00"]);
    const said = await explain(venue, 6);
    expect(said).toMatchObject({ available: false, reasons: [{ code: "no_suitable_table" }], nearest: ["21:00", "22:00"] });
    expect(await outcome(create(venue))).toBe("no_suitable_table");
    expect(await outcome(venue.asAdmin("/reservations", { body: { date: DATE, time: TIME, partySize: 6 } }))).toBe("no_suitable_table");
    // The room's 4 and the two outside are still free, each for its own.
    expect(await outcome(create(venue, { partySize: 4 }))).toEqual(["S4"]);
    expect(await outcome(create(venue, { partySize: 4 }))).toEqual(["T1", "T2"]);
  });

  it("is not offered on the booking page either, by hour or by day", async () => {
    // No zone seats 7 on any day, though the venue seats 10.
    const venue = await house();
    const { bookingKey } = await ok(
      venue.asAdmin("/online-booking", { method: "PUT", body: { enabled: true, privacyNoticeUrl: "https://casa.example/privacy" } }),
    );
    const times = async (partySize: number) =>
      (await ok(request(`/v1/public/${bookingKey}/availability?date=${DATE}&partySize=${partySize}`))).times;
    const day = async (partySize: number) =>
      (await ok(request(`/v1/public/${bookingKey}/days?from=${DATE}&days=1&partySize=${partySize}`))).days[0].status;
    expect(await times(7)).toEqual([]);
    expect(await day(7)).toBe("full");
    expect(await times(6)).toEqual(["20:00", "21:00", "22:00"]);
    await take(venue, ["S2"]);
    expect(await times(6)).toEqual(["21:00", "22:00"]);
    expect(await day(6)).toBe("available");
  });

  it("is booked without tables when the overbooking ceiling takes it, as when the venue is full", async () => {
    const venue = await house(HOUSE, { overbookingCeiling: 6 });
    await take(venue, ["S2"]);
    expect(await offered(venue, 6)).toContain(TIME);
    expect(await outcome(create(venue))).toEqual([]);
    expect(await outcome(create(venue))).toBe("no_suitable_table");
  });

  it("is not seated across two zones as a walk-in or from the waitlist, which keeps the entry", needsClock, async () => {
    const venue = await house();
    await setClock(instantAt(DATE, "20:10"));
    await ok(venue.post("/reservations/walk-in", { partySize: 1, tables: ["S2"] }));
    expect(await outcome(venue.post("/reservations/walk-in", { partySize: 6 }))).toBe("no_suitable_table");
    const added = await venue.post("/waitlist", { partySize: 6 });
    const [{ id }] = added.body.entries;
    expect((await venue.post(`/waitlist/${id}/seat`, undefined)).body.code).toBe("no_suitable_table");
    expect((await ok(venue.get("/waitlist"))).entries.map((e: { id: string }) => e.id)).toEqual([id]);
    // Four fit in one zone, so the same two doors do seat them.
    expect(await outcome(venue.post("/reservations/walk-in", { partySize: 4 }))).toEqual(["S4"]);
    const four = await venue.post("/waitlist", { partySize: 4 });
    const entry = four.body.entries.find((e: { partySize: number }) => e.partySize === 4);
    expect(await outcome(venue.post(`/waitlist/${entry.id}/seat`, undefined))).toEqual(["T1", "T2"]);
  });
});

describe("a booking that moves", () => {
  it("is not split when it changes hour, late guests included, and the hours offered for it say so", async () => {
    const venue = await house();
    const { id, version } = await ok(create(venue));
    await ok(modify(venue, id, { lateMinutes: 30, version }));
    await take(venue, ["S2"], LATER);
    const before = await read(venue, id);
    expect(await offered(venue, 6, `&reservationId=${id}`)).toEqual(["20:00", "21:00"]);
    expect(await outcome(modify(venue, id, { time: LATER, version: before.version }))).toBe("no_suitable_table");
    expect(await read(venue, id)).toEqual(before);
    expect(await outcome(modify(venue, id, { time: "21:00", version: before.version }))).toEqual(["S2", "S4"]);
  });

  it("is not split when its party grows", async () => {
    const venue = await house();
    await take(venue, ["S2"]);
    const { id, version } = await ok(create(venue, { partySize: 4 }));
    expect(await offered(venue, 6, `&reservationId=${id}`)).not.toContain(TIME);
    expect(await outcome(modify(venue, id, { partySize: 6, version }))).toBe("no_suitable_table");
    expect(await read(venue, id)).toMatchObject({ partySize: 4, tables: ["S4"], version });
  });
});

describe("the staff", () => {
  it("may name tables of two zones, on a create, on a move and for a booking that exists", async () => {
    const venue = await house();
    await take(venue, ["S2"]);
    expect(await outcome(create(venue))).toBe("no_suitable_table");
    expect(await outcome(create(venue, { tables: ["S4", "T1"] }))).toEqual(["S4", "T1"]);
    const { id, version } = await ok(create(venue, { time: LATER }));
    const named = await ok(modify(venue, id, { tables: ["S4", "T2"], version }));
    expect(named.tables.sort()).toEqual(["S4", "T2"]);
    expect(await outcome(modify(venue, id, { time: "21:00", tables: ["S4", "T1"], version: named.version }))).toEqual(["S4", "T1"]);
  });

  it("keep a booking already in two zones as it is when they change something else", async () => {
    const venue = await house();
    let { id, version } = await ok(create(venue, { tables: ["S4", "T1"] }));
    const changes = [{ commentary: "Birthday" }, { reconfirmation: "confirmed" }, { lateMinutes: 10 }, { partySize: 5 }, { partySize: 6 }, { time: "21:00" }];
    for (const change of changes) {
      const after = await ok(modify(venue, id, { ...change, version }));
      expect(after.tables.sort(), JSON.stringify(change)).toEqual(["S4", "T1"]);
      version = after.version;
    }
    // Only a move that has to look for other tables looks in one zone.
    await take(venue, ["T1", "S2"], LATER);
    expect(await outcome(modify(venue, id, { time: LATER, version }))).toBe("no_suitable_table");
  });
});

describe("which zone the engine takes", () => {
  it.each<[string, TableOf[], string[]]>([
    ["the one that needs fewer tables", [["a1", 4, "A"], ["a2", 4, "A"], ["b1", 2, "B"], ["b2", 2, "B"], ["b3", 2, "B"]], ["a1", "a2"]],
    ["then the one that leaves fewer seats empty", [["a1", 4, "A"], ["a2", 4, "A"], ["b1", 5, "B"], ["b2", 2, "B"]], ["b1", "b2"]],
    ["the tables without a zone, as one zone more", [["a1", 4, "A"], ["n1", 4], ["n2", 2]], ["n1", "n2"]],
    ["one zone written with another space", [["b1", 4, "B"], ["a1", 4, "Sala alta"], ["a2", 2, " Sala  alta "]], ["a1", "a2"]],
  ])("is %s", async (_name, tables, taken) => {
    const venue = await house(tables);
    expect(await offered(venue, 6)).toContain(TIME);
    expect(await outcome(create(venue))).toEqual(taken);
  });

  it("is never the tables without a zone together with a zone", async () => {
    const venue = await house([["n1", 4], ["a1", 4, "A"]]);
    expect(await offered(venue, 6)).toEqual([]);
    expect(await outcome(create(venue))).toBe("no_suitable_table");
  });
});
