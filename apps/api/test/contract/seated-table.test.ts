// C159: a table with people at it is taken until somebody marks the party, or the venue's day ends.
import { afterEach, describe, expect, it } from "vitest";
import { addDays, daysAhead, instantAt, needsClock, newVenue, nextClockChange, resetClock, setClock, type Venue, type VenueSpec } from "./kit";

const D = daysAhead(20);
const NEXT = addDays(D, 1);
const ROUNDS = 8;

const table = (id: string, seats = 4) => ({ id, name: `T${id}`, seats });

const room = (tables = [table("1")], spec: Partial<VenueSpec> = {}) => {
  // Made at the real hour: weeks ahead, the account's session has expired.
  resetClock();
  return newVenue({ services: [{ name: "all day", openStart: "12:00", openEnd: "02:00" }], tables, ...spec });
};

const at = (time: string, date = D, timezone?: string) => setClock(instantAt(date, time, timezone));

async function ok(reply: Promise<{ status: number; body: any }>) {
  const { status, body } = await reply;
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
}

const book = (venue: Venue, time: string, tables: string[] | undefined, extra: Record<string, unknown> = {}) =>
  venue.post("/reservations", { date: D, time, partySize: 2, ...(tables ? { tables } : {}), ...extra });
const walkIn = (venue: Venue, extra: Record<string, unknown> = {}) => venue.post("/reservations/walk-in", { partySize: 2, ...extra });
const status = (venue: Venue, id: string, to: string, options = {}) => venue.post(`/reservations/${id}/status`, { status: to }, options);
const modify = (venue: Venue, id: string, body: Record<string, unknown>) => venue.post(`/reservations/${id}/modify`, body);
const read = (venue: Venue, id: string) => ok(venue.get(`/reservations/${id}`));

/** What the plan says of each table: who holds it, or null. */
async function plan(venue: Venue, query = "") {
  const { tables } = await ok(venue.get(`/floor${query}`));
  return Object.fromEntries(tables.map((t: any) => [t.id, t.occupied ? t.reservationId : null]));
}

async function freeAt(venue: Venue, time: string, date = D): Promise<boolean> {
  const slots = Object.values(await ok(venue.get(`/availability?date=${date}&partySize=2`))).flat() as any[];
  const listed = Array.isArray(slots[0]) ? slots.flat() : slots;
  const slot = listed.flatMap((s) => (s?.time ? [s] : Object.values(s ?? {}).flat() as any[])).find((s) => s.time === time);
  expect(slot, `no ${time} in the grid`).toBeDefined();
  return slot.available;
}

/** A party booked at `time` on `tables` and seated at `seatedAt`. */
async function seated(venue: Venue, time: string, seatedAt: string, tables = ["1"], date = D) {
  await at("12:00");
  const { id } = await ok(book(venue, time, tables, { date }));
  await at(seatedAt, date);
  await ok(status(venue, id, "seated"));
  return id as string;
}

afterEach(resetClock);

describe("a party past its planned end", needsClock, () => {
  it("keeps its table on the plan from the minute it ends, and says for how long it has run over", async () => {
    const venue = await room();
    const party = await seated(venue, "18:00", "18:49");

    await at("19:59");
    expect((await ok(venue.get("/floor"))).tables[0]).toMatchObject({ occupied: true, reservationId: party, overdueMinutes: null });
    expect((await read(venue, party)).overdueMinutes).toBeNull();

    await at("20:00");
    expect((await ok(venue.get("/floor"))).tables[0]).toMatchObject({ occupied: true, reservationId: party, overdueMinutes: null });
    expect((await read(venue, party)).overdueMinutes).toBeNull();
    await at("20:01");
    expect((await ok(venue.get("/floor"))).tables[0]).toMatchObject({ occupied: true, reservationId: party, overdueMinutes: 1 });

    await at("20:25");
    expect((await ok(venue.get("/floor"))).tables[0]).toMatchObject({ occupied: true, reservationId: party, overdueMinutes: 25 });
    const [listed] = (await ok(venue.get(`/agenda?night=${D}`))).reservations;
    expect(listed).toMatchObject({ id: party, time: "18:00", status: "seated", overdueMinutes: 25 });

    await ok(status(venue, party, "attended"));
    expect((await ok(venue.get("/floor"))).tables[0]).toMatchObject({ occupied: false });
    expect((await read(venue, party)).overdueMinutes).toBeNull();
  });

  it("is not over its time on the plan of an earlier hour, when it was not", async () => {
    const venue = await room();
    const party = await seated(venue, "18:00", "18:00");
    await at("20:25");
    const [then] = (await ok(venue.get(`/floor?date=${D}&time=19:00`))).tables;
    expect(then).toMatchObject({ occupied: true, reservationId: party, overdueMinutes: null });
    expect((await ok(venue.get(`/floor?date=${D}&time=20:10`))).tables[0]).toMatchObject({ reservationId: party, overdueMinutes: 10 });
  });

  it("is still on the plan for a tablet whose clock runs ahead of the server's", async () => {
    const venue = await room();
    const party = await seated(venue, "18:00", "18:00");
    await at("19:58");
    expect(await plan(venue, `?date=${D}&time=20:01`)).toEqual({ 1: party });
    expect(await plan(venue, `?date=${D}&time=20:30`)).toEqual({ 1: null });
  });

  it("does not give its table to a guest without a booking, whether the engine or the host picks it", async () => {
    const venue = await room();
    await seated(venue, "18:00", "18:00");
    await at("20:05");
    expect((await walkIn(venue)).body.code).toBe("no_suitable_table");
    expect((await walkIn(venue, { tables: ["1"] })).body.code).toBe("slot_taken");
  });

  it("does not give its table to a staff booking, with the table named or not, and availability says so", async () => {
    const venue = await room();
    const party = await seated(venue, "18:00", "18:00");
    await at("20:05");
    expect(await freeAt(venue, "20:15")).toBe(false);
    expect(await freeAt(venue, "23:00")).toBe(false);
    const why = await ok(venue.get(`/availability/explain?date=${D}&time=20:15&partySize=2`));
    expect(why.reasons.map((r: any) => r.code)).toEqual(["no_suitable_table"]);
    expect((await book(venue, "20:15", undefined)).body.code).toBe("no_suitable_table");
    expect((await book(venue, "20:15", ["1"])).body.code).toBe("slot_taken");

    await ok(status(venue, party, "attended"));
    expect(await freeAt(venue, "20:15")).toBe(true);
    await ok(book(venue, "20:15", undefined));
  });

  it("leaves the engine the other tables", async () => {
    const venue = await room([table("1", 2), table("2", 4)]);
    await seated(venue, "18:00", "18:00");
    await at("20:05");
    expect((await ok(walkIn(venue))).tables).toEqual(["2"]);
  });

  it("holds every table it joined, and frees them all when it is marked", async () => {
    const venue = await room([table("1"), table("2"), table("3")]);
    const party = await seated(venue, "18:00", "18:00", ["1", "2"]);
    await at("20:05");
    expect(await plan(venue)).toEqual({ 1: party, 2: party, 3: null });
    expect((await walkIn(venue, { tables: ["2", "3"] })).body.code).toBe("slot_taken");
    await ok(status(venue, party, "attended"));
    expect(await plan(venue)).toEqual({ 1: null, 2: null, 3: null });
  });

  it("takes the hold with it to another table, and cannot join a party still at one", async () => {
    const venue = await room([table("1"), table("2"), table("3")]);
    const party = await seated(venue, "18:00", "18:00", ["1"]);
    const other = await seated(venue, "16:00", "18:05", ["2"]);
    await at("20:05");
    expect((await modify(venue, party, { tables: ["2"] })).body.code).toBe("slot_taken");
    expect((await modify(venue, party, { tables: ["1", "2"] })).body.code).toBe("slot_taken");
    await ok(modify(venue, party, { tables: ["3"] }));
    expect(await plan(venue)).toEqual({ 1: null, 2: other, 3: party });
    await ok(walkIn(venue, { tables: ["1"] }));
  });

  it("does not give its table to a booking that changes its hour and names it", async () => {
    const venue = await room([table("1"), table("2")]);
    await at("12:00");
    const other = await ok(book(venue, "22:30", ["2"]));
    const party = await seated(venue, "18:00", "18:00", ["1"]);
    await at("20:05");
    const move = { time: "20:15", tables: ["1"], version: 1 };
    expect(await modify(venue, other.id, move)).toMatchObject({ status: 409, body: { code: "slot_taken" } });
    expect(await read(venue, other.id)).toMatchObject({ time: "22:30", tables: ["2"], version: 1 });

    await ok(status(venue, party, "attended"));
    await ok(modify(venue, other.id, move));
    expect(await read(venue, other.id)).toMatchObject({ time: "20:15", tables: ["1"], version: 2 });
  });
});

describe("a party seated before its hour", needsClock, () => {
  it("takes its table at once, and nobody else gets it", async () => {
    // Turns short enough to end before the booking starts, which its planned window alone would allow.
    const venue = await room([table("1")], { config: { turnTimes: [{ upTo: 20, minutes: 15 }] } });
    const party = await seated(venue, "20:00", "19:40");
    expect(await plan(venue)).toEqual({ 1: party });
    expect(await plan(venue, `?date=${D}&time=19:39`)).toEqual({ 1: party });
    expect((await walkIn(venue)).body.code).toBe("no_suitable_table");
    expect((await walkIn(venue, { tables: ["1"] })).body.code).toBe("slot_taken");
    expect((await read(venue, party)).overdueMinutes).toBeNull();
  });

  it("shows on the plan over a booking whose guests have not come", async () => {
    const venue = await room();
    await at("12:00");
    await ok(book(venue, "18:00", ["1"]));
    const party = await seated(venue, "20:00", "19:40");
    expect(await plan(venue)).toEqual({ 1: party });
  });
});

describe("the bookings that wait for the table", needsClock, () => {
  it("can still be made for after the planned end while the party is within its time", async () => {
    const venue = await room();
    const party = await seated(venue, "18:00", "18:00");
    await at("19:00");
    expect(await freeAt(venue, "20:00")).toBe(true);
    expect(await plan(venue, `?date=${D}&time=21:00`)).toEqual({ 1: null });
    const next = await ok(book(venue, "20:00", ["1"]));
    await at("20:10");
    expect(await plan(venue)).toEqual({ 1: party });
    expect(await read(venue, next.id)).toMatchObject({ status: "booked", tables: ["1"], version: 1 });
  });

  it("keep their table when the party runs over, also when their size or note changes", async () => {
    const venue = await room([table("1"), table("2")]);
    await at("12:00");
    const next = await ok(book(venue, "21:00", ["1"]));
    await seated(venue, "18:00", "18:00");
    await at("20:30");
    await ok(modify(venue, next.id, { partySize: 3 }));
    await ok(modify(venue, next.id, { commentary: "window" }));
    expect((await read(venue, next.id)).tables).toEqual(["1"]);
  });

  it("are not seated on top of the party: the engine says who is there first, and writes nothing", async () => {
    const venue = await room([table("1"), table("2")]);
    await at("12:00");
    const next = await ok(book(venue, "20:00", ["1", "2"], { partySize: 6 }));
    const party = await seated(venue, "18:00", "18:00", ["1"]);
    await at("20:10");
    const refused = await status(venue, next.id, "seated", { idempotencyKey: "seat-next" });
    expect(refused).toMatchObject({ status: 409, body: { code: "table_occupied", retryable: false } });
    expect(await read(venue, next.id)).toMatchObject({ status: "booked", version: 1, tables: ["1", "2"] });

    await ok(status(venue, party, "attended"));
    expect((await ok(status(venue, next.id, "seated", { idempotencyKey: "seat-next" }))).version).toBe(2);
    expect(await plan(venue)).toEqual({ 1: next.id, 2: next.id });
  });

  it("sit at another table when the host changes it", async () => {
    const venue = await room([table("1"), table("2")]);
    await at("12:00");
    const next = await ok(book(venue, "20:00", ["1"]));
    const party = await seated(venue, "18:00", "18:00");
    await at("20:10");
    expect((await status(venue, next.id, "seated")).body.code).toBe("table_occupied");
    await ok(modify(venue, next.id, { tables: ["2"], version: 1 }));
    await ok(status(venue, next.id, "seated"));
    expect(await plan(venue)).toEqual({ 1: party, 2: next.id });
  });

  it("are not blocked by one whose hours are over and that nobody has at the table", async () => {
    const venue = await room();
    await at("12:00");
    const forgotten = await ok(book(venue, "13:00", ["1"]));
    const party = await seated(venue, "20:00", "20:00");
    // Marked late, as a record: the table has other people now.
    expect((await status(venue, forgotten.id, "seated")).body.code).toBe("table_occupied");
    await ok(status(venue, party, "attended"));
    await ok(status(venue, forgotten.id, "seated"));
  });
});

describe("the end of the venue's day", needsClock, () => {
  it.each(["Europe/Madrid", "America/New_York", "Pacific/Auckland"])(
    "holds a table past midnight until the day changes in %s, and not after",
    async (timezone) => {
      const venue = await room([table("1")], { timezone });
      await at("12:00", D, timezone);
      const { id } = await ok(book(venue, "23:30", ["1"]));
      await at("23:30", D, timezone);
      await ok(status(venue, id, "seated"));

      await at("04:59", NEXT, timezone);
      expect((await ok(venue.get("/floor"))).tables[0]).toMatchObject({ occupied: true, reservationId: id, overdueMinutes: 209 });
      await at("05:00", NEXT, timezone);
      expect((await ok(venue.get("/floor"))).tables[0]).toMatchObject({ occupied: false });
      expect(await read(venue, id)).toMatchObject({ status: "seated", overdueMinutes: null });
    },
  );

  it("follows the day change the venue set", async () => {
    const venue = await room([table("1")], { config: { dayChangeTime: "03:00" } });
    const party = await seated(venue, "23:30", "23:30");
    await at("02:59", NEXT);
    expect(await plan(venue)).toEqual({ 1: party });
    await at("03:00", NEXT);
    expect(await plan(venue)).toEqual({ 1: null });
  });

  it("changes nothing on another day", async () => {
    const venue = await room();
    await seated(venue, "18:00", "18:00");
    await at("21:00");
    expect(await freeAt(venue, "12:00", NEXT)).toBe(true);
    expect(await plan(venue, `?date=${NEXT}&time=12:00`)).toEqual({ 1: null });
    await ok(book(venue, "12:00", ["1"], { date: NEXT }));
  });

  it("lets a party nobody marked be closed the next day, with others at its table", async () => {
    const venue = await room();
    await at("12:00");
    const old = await ok(book(venue, "20:00", ["1"]));
    await at("13:00", NEXT);
    const today = await ok(walkIn(venue, { tables: ["1"] }));
    await ok(status(venue, old.id, "seated"));
    expect(await plan(venue)).toEqual({ 1: today.id });
    await ok(status(venue, old.id, "attended"));
  });

  it.each(["march", "october"] as const)("is the wall clock of the venue on the night the clock changes in %s", async (month) => {
    const venue = await room();
    const change = nextClockChange(month);
    const eve = addDays(change, -1);
    await at("12:00", eve);
    const { id } = await ok(book(venue, "23:00", ["1"], { date: eve }));
    await at("23:00", eve);
    await ok(status(venue, id, "seated"));
    await at("04:59", change);
    expect(await plan(venue)).toEqual({ 1: id });
    await at("05:00", change);
    expect(await plan(venue)).toEqual({ 1: null });
  });
});

describe("a booking of another day", needsClock, () => {
  const tomorrows = async (venue: Venue) => {
    await at("12:00");
    return (await ok(book(venue, "20:00", ["1"], { date: NEXT }))).id as string;
  };

  it("cannot be seated today at a table with people at it, nor at a free one, and nothing is written", async () => {
    const venue = await room();
    const tomorrow = await tomorrows(venue);
    const party = await seated(venue, "20:00", "20:00");
    await at("20:30");
    const refusal = { status: 409, body: { code: "not_today", retryable: false } };
    expect(await status(venue, tomorrow, "seated", { idempotencyKey: "seat-tomorrow" })).toMatchObject(refusal);
    await ok(status(venue, party, "attended"));
    expect(await status(venue, tomorrow, "seated", { idempotencyKey: "seat-tomorrow" })).toMatchObject(refusal);
    expect(await read(venue, tomorrow)).toMatchObject({ status: "booked", version: 1 });

    await ok(modify(venue, tomorrow, { date: D, time: "20:30", version: 1 }));
    await ok(status(venue, tomorrow, "seated", { idempotencyKey: "seat-tomorrow" }));
    expect(await plan(venue)).toEqual({ 1: tomorrow });
  });

  it("does not leave its table to be taken twice when it is seated first and a guest without a booking comes after", async () => {
    const venue = await room();
    const tomorrow = await tomorrows(venue);
    await at("20:00");
    expect((await status(venue, tomorrow, "seated")).body.code).toBe("not_today");
    const guest = await ok(walkIn(venue, { tables: ["1"] }));
    expect(await plan(venue)).toEqual({ 1: guest.id });
    expect((await read(venue, tomorrow)).status).toBe("booked");
  });

  it("is not made and seated in one step either: a guest without a booking is here now", async () => {
    const venue = await room([table("1"), table("2")]);
    await at("20:00");
    await ok(walkIn(venue, { tables: ["1"] }));
    for (const extra of [{ tables: ["1"] }, { tables: ["2"] }, {}]) {
      const refused = await walkIn(venue, { date: NEXT, time: "20:00", ...extra });
      expect(refused, JSON.stringify(extra)).toMatchObject({ status: 409, body: { code: "not_today", retryable: false } });
    }
    expect((await ok(venue.get(`/agenda?night=${NEXT}`))).reservations).toEqual([]);
  });

  it("asked to be seated the day before, does not shut its own day", async () => {
    const venue = await room();
    const tomorrow = await tomorrows(venue);
    await at("20:00");
    await status(venue, tomorrow, "seated");
    await at("10:00", NEXT);
    expect(await freeAt(venue, "14:00", NEXT)).toBe(true);
    expect(await plan(venue)).toEqual({ 1: null });
  });
});

describe("a guest without a booking, on a night that is over", needsClock, () => {
  const refusal = { status: 409, body: { code: "not_today", retryable: false } };

  it("is refused at a table with people at it and at a free one, and nothing is written", async () => {
    const venue = await room([table("1"), table("2")]);
    await at("20:00", NEXT);
    const party = await ok(walkIn(venue, { tables: ["1"] }));
    for (const extra of [{ tables: ["1"] }, { tables: ["2"] }, {}]) {
      expect(await walkIn(venue, { date: D, time: "20:00", ...extra })).toMatchObject(refusal);
    }
    expect(await plan(venue)).toEqual({ 1: party.id, 2: null });
    expect((await ok(venue.get(`/agenda?night=${D}`))).reservations).toEqual([]);
  });

  it("is refused before midnight with an hour of the small hours and no date, which names those that went by", async () => {
    const venue = await room();
    await at("23:50");
    expect(await walkIn(venue, { time: "00:10" })).toMatchObject(refusal);
    const here = await ok(walkIn(venue));
    expect(await plan(venue)).toEqual({ 1: here.id });
  });

  it("is refused after midnight with the night as its date, which names the small hours before that night", async () => {
    const venue = await room();
    await at("00:30", NEXT);
    expect(await walkIn(venue, { date: D, time: "00:30" })).toMatchObject(refusal);
  });

  it.each([
    { says: "nothing", extra: {} },
    { says: "only the hour, some minutes ago", extra: { time: "00:20" } },
    { says: "the calendar date and the hour", extra: { date: NEXT, time: "00:30" } },
    { says: "the evening before by its date, as the same night", extra: { date: D, time: "23:50" } },
  ])("sits after midnight as always when the request gives $says", async ({ extra }) => {
    const venue = await room();
    await at("00:30", NEXT);
    const guest = await ok(walkIn(venue, extra));
    expect(guest.serviceDate).toBe(D);
    expect(await plan(venue)).toEqual({ 1: guest.id });
  });

  it("answers a repeated key with the guest it sat, also once that night is over", async () => {
    const venue = await room();
    await at("23:00");
    const send = () => venue.post("/reservations/walk-in", { partySize: 2, date: D, time: "23:00" }, { idempotencyKey: "sat-once" });
    const first = await ok(send());
    await at("13:00", NEXT);
    expect((await ok(send())).id).toBe(first.id);
  });
});

describe("a booking for just after the day changes", needsClock, () => {
  const midnight = () => room([table("1")], { config: { dayChangeTime: "00:00" } });

  it("sits up to 30 minutes before its hour and holds the table from then on", async () => {
    const venue = await midnight();
    await at("12:00");
    const late = await ok(book(venue, "22:00", ["1"]));
    const after = await ok(book(venue, "00:15", ["1"], { date: NEXT }));
    await at("23:44");
    expect((await status(venue, after.id, "seated")).body.code).toBe("not_today");
    await at("23:45");
    await ok(status(venue, after.id, "seated"));
    expect(await plan(venue)).toEqual({ 1: after.id });
    await at("23:55");
    expect(await plan(venue)).toEqual({ 1: after.id });
    expect((await status(venue, late.id, "seated")).body.code).toBe("table_occupied");
    expect((await walkIn(venue, { tables: ["1"] })).body.code).toBe("slot_taken");
    expect((await walkIn(venue)).body.code).toBe("no_suitable_table");

    await at("00:05", NEXT);
    expect(await plan(venue)).toEqual({ 1: after.id });
    await at("02:30", NEXT);
    expect((await ok(venue.get("/floor"))).tables[0]).toMatchObject({ reservationId: after.id, overdueMinutes: 15 });
  });

  it("waits for the party still at its table until the day changes", async () => {
    const venue = await midnight();
    await at("12:00");
    const after = await ok(book(venue, "00:15", ["1"], { date: NEXT }));
    await seated(venue, "21:00", "21:00");
    await at("23:55");
    expect((await status(venue, after.id, "seated")).body.code).toBe("table_occupied");
    await at("00:00", NEXT);
    await ok(status(venue, after.id, "seated"));
    expect(await plan(venue)).toEqual({ 1: after.id });
  });

  it("is the same for a guest without a booking whose hour is given", async () => {
    const venue = await midnight();
    await at("23:55");
    expect((await walkIn(venue, { date: NEXT, time: "00:26" })).body.code).toBe("not_today");
    const guest = await ok(walkIn(venue, { date: NEXT, time: "00:15" }));
    expect(await plan(venue)).toEqual({ 1: guest.id });
  });

  it("sits one of the two parties when both are seated at once", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const venue = await midnight();
      await at("12:00");
      const bookings = [await ok(book(venue, "22:00", ["1"])), await ok(book(venue, "00:15", ["1"], { date: NEXT }))];
      await at("23:55");
      const replies = await Promise.all(bookings.map(({ id }) => status(venue, id, "seated")));
      expect(replies.map((r) => r.body.code ?? r.body.status).sort(), `round ${round}`).toEqual(["seated", "table_occupied"]);
    }
  });
});

describe("two requests at once for one table", needsClock, () => {
  it("seat one of two bookings whose hours do not overlap", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const venue = await room();
      await at("12:00");
      const bookings = [await ok(book(venue, "18:00", ["1"])), await ok(book(venue, "20:00", ["1"]))];
      await at("19:55");
      const replies = await Promise.all(bookings.map(({ id }) => status(venue, id, "seated")));
      expect(replies.map((r) => r.body.code ?? r.body.status).sort(), `round ${round}`).toEqual(["seated", "table_occupied"]);
    }
  });

  it("seat a party early or a guest without a booking, not both", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const venue = await room([table("1")], { config: { turnTimes: [{ upTo: 20, minutes: 15 }] } });
      await at("12:00");
      const { id } = await ok(book(venue, "20:00", ["1"]));
      await at("19:40");
      const replies = await Promise.all([status(venue, id, "seated"), walkIn(venue, { tables: ["1"] })]);
      expect(replies.filter((r) => r.status === 200), `round ${round}`).toHaveLength(1);
    }
  });

  it("move a seated party to a table or seat the booking that waits for it, not both", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const venue = await room([table("1"), table("2")]);
      await at("12:00");
      const next = await ok(book(venue, "20:00", ["2"]));
      const party = await seated(venue, "17:00", "17:00", ["1"]);
      await at("20:00");
      const replies = await Promise.all([status(venue, next.id, "seated"), modify(venue, party, { tables: ["2"] })]);
      expect(replies.filter((r) => r.status === 200), `round ${round}`).toHaveLength(1);
    }
  });
});
