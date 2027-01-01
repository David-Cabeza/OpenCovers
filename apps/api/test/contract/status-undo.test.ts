// C157: a no-show is marked from the hour of the booking on. C158: the last status change can be undone.
import { afterEach, describe, expect, it } from "vitest";
import { addDays, daysAhead, instantAt, needsClock, newVenue, resetClock, setClock, type Venue, type VenueSpec } from "./kit";

const D = daysAhead(20);
const NEXT = addDays(D, 1);
const ROUNDS = 8;

const table = (id: string, seats = 4) => ({ id, name: `T${id}`, seats });

const room = (tables = [table("1")], spec: Partial<VenueSpec> = {}) => {
  // Made at the real hour: weeks ahead, the account's session has expired.
  resetClock();
  return newVenue({ services: [{ name: "all day", openStart: "12:00", openEnd: "02:00" }], tables, ...spec });
};

const at = (time: string, date = D) => setClock(instantAt(date, time));

async function ok(reply: Promise<{ status: number; body: any }>) {
  const { status, body } = await reply;
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
}

async function refused(reply: Promise<{ status: number; body: any }>, code: string) {
  const { status, body } = await reply;
  expect({ status, code: body.code }).toEqual({ status: 409, code });
}

const book = (venue: Venue, time: string, tables?: string[], extra: Record<string, unknown> = {}) =>
  venue.post("/reservations", { date: D, time, partySize: 2, ...(tables ? { tables } : {}), ...extra });
const walkIn = (venue: Venue, extra: Record<string, unknown> = {}) => venue.post("/reservations/walk-in", { partySize: 2, ...extra });
const mark = (venue: Venue, id: string, status: string) => venue.post(`/reservations/${id}/status`, { status });
const undo = (venue: Venue, r: { id: string; version: number }, options = {}) =>
  venue.post(`/reservations/${r.id}/status/undo`, { version: r.version }, options);
const read = (venue: Venue, id: string) => ok(venue.get(`/reservations/${id}`));
const trace = (venue: Venue, id: string) => ok(venue.get(`/reservations/${id}/trace`));

/** What the plan says of each table: who holds it, or null. */
async function plan(venue: Venue) {
  const { tables } = await ok(venue.get("/floor"));
  return Object.fromEntries(tables.map((t: any) => [t.id, t.occupied ? t.reservationId : null]));
}

/** The refusal, and the proof that it wrote nothing: the day, the plan and the feed read as before. */
async function refusedAndUnchanged(venue: Venue, call: () => Promise<{ status: number; body: any }>, code: string) {
  const state = async () => [await ok(venue.get(`/agenda?night=${D}`)), await ok(venue.get("/events")), await ok(venue.get("/floor"))];
  const before = await state();
  await refused(call(), code);
  expect(await state()).toEqual(before);
}

afterEach(resetClock);

describe("the hour a no-show can be marked from (C157)", () => {
  it("is the hour of the booking, to the minute", needsClock, async () => {
    const venue = await room();
    await at("20:59");
    const booking = await ok(book(venue, "21:00"));
    await refusedAndUnchanged(venue, () => mark(venue, booking.id, "no_show"), "invalid_transition");
    await at("21:00");
    expect(await ok(mark(venue, booking.id, "no_show"))).toMatchObject({ status: "no_show", version: 2 });
  });

  it("counts the instant and not the night, for a booking after midnight", needsClock, async () => {
    const venue = await room();
    const booking = await ok(book(venue, "00:30", undefined, { date: NEXT }));
    await at("00:29", NEXT);
    await refused(mark(venue, booking.id, "no_show"), "invalid_transition");
    await at("00:30", NEXT);
    await ok(mark(venue, booking.id, "no_show"));
  });
});

describe("undoing the last status change (C158)", () => {
  it.each([
    { undone: "no_show", steps: ["no_show"], to: "booked" },
    { undone: "seated", steps: ["seated"], to: "booked" },
    { undone: "attended", steps: ["seated", "attended"], to: "seated" },
  ])("a mistaken $undone goes back to $to, on the same tables", needsClock, async ({ undone, steps, to }) => {
    const venue = await room([table("1", 2), table("2", 2), table("3", 8)]);
    const made = await ok(book(venue, "21:00", ["1", "2"], { partySize: 4, commentary: "Window", reconfirmation: "confirmed" }));
    await at("21:05");
    let before = made;
    for (const step of steps.slice(0, -1)) before = await ok(mark(venue, made.id, step));
    const floor = await plan(venue);
    const marked = await ok(mark(venue, made.id, steps.at(-1)!));
    expect(marked).toMatchObject({ status: undone, undoTo: to });

    const back = await ok(undo(venue, marked));
    expect(back).toEqual({ ...before, version: marked.version + 1 });
    expect(back).toMatchObject({ status: to, tables: ["1", "2"] });
    expect(await plan(venue)).toEqual(floor);
    expect(floor).toMatchObject({ "1": made.id, "2": made.id });
    // The table is its own again, for everybody.
    await refused(book(venue, "21:00", ["1"]), "slot_taken");
  });

  it("writes one modified event that names the status, and the history says both", needsClock, async () => {
    const venue = await room();
    await at("21:05");
    const { id } = await ok(book(venue, "21:00"));
    const marked = await ok(mark(venue, id, "no_show"));
    await ok(undo(venue, marked, { idempotencyKey: "back" }));

    const { events } = await ok(venue.get("/events"));
    expect(events.map((e: any) => [e.type, e.version, e.changed])).toEqual([
      ["created", 1, undefined],
      ["no_show", 2, undefined],
      ["modified", 3, ["status"]],
    ]);
    const { entries } = await trace(venue, id);
    expect(entries[2]).toMatchObject({
      type: "modified",
      idempotencyKey: "back",
      placement: { from: { status: "no_show", tables: ["1"] }, to: { status: "booked", tables: ["1"] } },
    });
  });

  it("is refused for another version, and answers a repeated key as the first time", needsClock, async () => {
    const venue = await room();
    await at("21:05");
    const { id } = await ok(book(venue, "21:00"));
    const marked = await ok(mark(venue, id, "no_show"));
    await refusedAndUnchanged(venue, () => undo(venue, { id, version: 1 }), "reservation_changed");
    const first = await ok(undo(venue, marked, { idempotencyKey: "once" }));
    await refusedAndUnchanged(venue, () => undo(venue, marked), "reservation_changed");
    expect(await ok(undo(venue, marked, { idempotencyKey: "once" }))).toEqual(first);
    expect(first.version).toBe(3);
  });

  it("has nothing to undo on a booking, a cancelled one or a guest who sat without a booking", needsClock, async () => {
    const venue = await room([table("1"), table("2"), table("3")]);
    await at("21:05");
    const booking = await ok(book(venue, "21:00"));
    expect(booking.undoTo).toBeNull();
    await refused(undo(venue, booking), "invalid_transition");
    const cancelled = await ok(venue.post(`/reservations/${booking.id}/cancel`, undefined));
    expect(cancelled.undoTo).toBeNull();
    await refused(undo(venue, cancelled), "invalid_transition");

    const guest = await ok(walkIn(venue));
    expect(guest.undoTo).toBeNull();
    await refusedAndUnchanged(venue, () => undo(venue, guest), "invalid_transition");
    // Marked as attended by mistake, the same guest is seated again, and there is still no booking to go back to.
    const left = await ok(mark(venue, guest.id, "attended"));
    const back = await ok(undo(venue, left));
    expect(back).toMatchObject({ status: "seated", tables: guest.tables, undoTo: null });
    // The way out of a guest seated by mistake.
    expect(await ok(venue.post(`/reservations/${guest.id}/cancel`, undefined))).toMatchObject({ status: "cancelled" });
    expect((await plan(venue))[guest.tables[0]]).toBeNull();
  });

  it.each([{ steps: ["no_show"] }, { steps: ["seated"] }, { steps: ["seated", "attended"] }])(
    "does not bring back a guest whose data was erased, after $steps",
    needsClock,
    async ({ steps }) => {
      const venue = await room();
      const { id, guest } = await ok(book(venue, "21:00", ["1"], { guest: { name: "Ana", contact: "ana@example.com" } }));
      await at("21:05");
      for (const step of steps) await ok(mark(venue, id, step));
      // An admin's session has expired at the hour the clock is set to.
      resetClock();
      expect(await ok(venue.asAdmin("/erasure", { method: "POST", body: { guestId: guest.guestId } }))).toMatchObject({ erasedReservations: 1 });
      await at("21:10");
      const erased = await read(venue, id);
      expect(erased).toMatchObject({ status: steps.at(-1), undoTo: null });
      await refusedAndUnchanged(venue, () => undo(venue, erased), "invalid_transition");
    },
  );

  it.each(["no_show", "attended"])("does not take a table given away meanwhile from the one who has it: %s", needsClock, async (status) => {
    const venue = await room([table("1", 2), table("2", 2)]);
    await at("21:05");
    const { id } = await ok(book(venue, "21:00", ["1", "2"], { partySize: 4 }));
    if (status === "attended") await ok(mark(venue, id, "seated"));
    const marked = await ok(mark(venue, id, status));
    // One of its two tables is enough: it never comes back with half of them.
    const other = await ok(book(venue, "22:00", ["2"]));
    await refusedAndUnchanged(venue, () => undo(venue, marked), "slot_taken");

    await ok(venue.post(`/reservations/${other.id}/cancel`, undefined));
    expect(await ok(undo(venue, marked))).toMatchObject({ tables: ["1", "2"] });
  });

  it("does not sit a party again where another one sits", needsClock, async () => {
    const venue = await room();
    await at("20:00");
    const { id } = await ok(book(venue, "20:00", ["1"]));
    await ok(mark(venue, id, "seated"));
    await at("22:10");
    const left = await ok(mark(venue, id, "attended"));
    // Planned from 22:10 on, so their hours do not overlap.
    const guest = await ok(walkIn(venue, { tables: ["1"] }));
    await refusedAndUnchanged(venue, () => undo(venue, left), "table_occupied");
    expect(await plan(venue)).toEqual({ "1": guest.id });
  });

  it("comes back to its table while the party of before is still at it, and waits for it", needsClock, async () => {
    const venue = await room();
    await at("20:00");
    const early = await ok(book(venue, "20:00", ["1"]));
    const late = await ok(book(venue, "22:00", ["1"]));
    await ok(mark(venue, early.id, "seated"));
    await at("22:10");
    const marked = await ok(mark(venue, late.id, "no_show"));
    expect(await ok(undo(venue, marked))).toMatchObject({ status: "booked", tables: ["1"] });
    await refused(mark(venue, late.id, "seated"), "table_occupied");
  });

  it("comes back without the table the venue has removed meanwhile, or is refused when none is left", needsClock, async () => {
    const venue = await room([table("1", 2), table("2", 2)]);
    const remove = async (id: string) => expect((await venue.asAdmin(`/tables/${id}`, { method: "DELETE" })).status).toBe(200);
    await at("21:05");
    const { id } = await ok(book(venue, "21:00", ["1", "2"], { partySize: 4 }));
    const marked = await ok(mark(venue, id, "no_show"));
    resetClock();
    await remove("1");
    await at("21:05");
    const back = await ok(undo(venue, marked));
    expect(back).toMatchObject({ status: "booked", tables: ["2"] });
    const again = await ok(mark(venue, id, "no_show"));
    resetClock();
    await remove("2");
    await at("21:05");
    await refusedAndUnchanged(venue, () => undo(venue, again), "no_suitable_table");
  });

  it("does not sit a party again without a table", needsClock, async () => {
    const venue = await room();
    await at("21:05");
    const { id } = await ok(book(venue, "21:00"));
    await ok(mark(venue, id, "seated"));
    const left = await ok(mark(venue, id, "attended"));
    resetClock();
    expect((await venue.asAdmin("/tables/1", { method: "DELETE" })).status).toBe(200);
    await at("21:05");
    await refusedAndUnchanged(venue, () => undo(venue, left), "table_required");
  });

  it("does not bring back the guest's late notice, which was deleted when the booking was marked", needsClock, async () => {
    const venue = await room();
    await at("21:05");
    const { id } = await ok(book(venue, "21:00"));
    await ok(venue.post(`/reservations/${id}/modify`, { lateMinutes: 20 }));
    const back = await ok(undo(venue, await ok(mark(venue, id, "seated"))));
    expect(back).toMatchObject({ status: "booked", lateMinutes: null, lateReportedAt: null, lateAcknowledgedAt: null });
  });

  it("asks the overbooking ceiling again for a booking without tables", needsClock, async () => {
    const venue = await room([table("1", 2)], { config: { overbookingCeiling: 2 } });
    await at("21:05");
    await ok(book(venue, "21:00", ["1"]));
    const over = await ok(book(venue, "21:00"));
    expect(over.tables).toEqual([]);
    const marked = await ok(mark(venue, over.id, "no_show"));
    const taker = await ok(book(venue, "21:00"));
    await refusedAndUnchanged(venue, () => undo(venue, marked), "no_suitable_table");
    await ok(venue.post(`/reservations/${taker.id}/cancel`, undefined));
    expect(await ok(undo(venue, marked))).toMatchObject({ status: "booked", tables: [] });
    await refused(book(venue, "21:00"), "no_suitable_table");
  });

  it("belongs to its venue, and needs a key that writes", needsClock, async () => {
    const venue = await room();
    const stranger = await room();
    await at("21:05");
    const { id } = await ok(book(venue, "21:00"));
    const marked = await ok(mark(venue, id, "no_show"));
    expect(await undo(stranger, marked)).toMatchObject({ status: 404, body: { code: "reservation_not_found" } });
    expect((await undo(venue, marked, { key: venue.read })).status).toBe(403);
    expect(await venue.post(`/reservations/${id}/status/undo`, {})).toMatchObject({
      status: 400,
      body: { details: { fields: [{ path: "version", problem: "missing" }] } },
    });
    expect(await read(venue, id)).toEqual(marked);
  });

  it("lets one win when the table is undone and given away at once", needsClock, async () => {
    const venue = await room();
    await at("21:05");
    const won = { undo: 0, sale: 0 };
    for (let n = 0; n < ROUNDS; n += 1) {
      const { id } = await ok(book(venue, "21:00", ["1"]));
      const marked = await ok(mark(venue, id, "no_show"));
      const calls = [() => undo(venue, marked), () => book(venue, "21:00", ["1"])];
      const answers = await Promise.all((n % 2 ? calls.toReversed() : calls).map((call) => call()));
      expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
      expect(answers.find((a) => a.status === 409)!.body.code).toBe("slot_taken");
      const winner = answers.find((a) => a.status === 200)!.body.id;
      won[winner === id ? "undo" : "sale"] += 1;
      expect(await plan(venue)).toEqual({ "1": winner });
      await ok(venue.post(`/reservations/${winner}/cancel`, undefined));
    }
    expect(won.undo + won.sale).toBe(ROUNDS);
  });

  it("never leaves two parties at a table when one is undone and another sits down at once", needsClock, async () => {
    const venue = await room();
    await at("22:10");
    for (let n = 0; n < ROUNDS; n += 1) {
      // Its hours are over, so they do not overlap the walk-in's and only the engine can refuse the second party.
      const { id } = await ok(book(venue, "20:00", ["1"]));
      await ok(mark(venue, id, "seated"));
      const left = await ok(mark(venue, id, "attended"));
      const calls = [() => undo(venue, left), () => walkIn(venue, { tables: ["1"] })];
      const answers = await Promise.all((n % 2 ? calls.toReversed() : calls).map((call) => call()));
      expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
      await ok(venue.post(`/reservations/${answers.find((a) => a.status === 200)!.body.id}/cancel`, undefined));
    }
  });

  it("undoes once when two people press at once", needsClock, async () => {
    const venue = await room();
    await at("21:05");
    const { id } = await ok(book(venue, "21:00"));
    for (let n = 0; n < ROUNDS; n += 1) {
      const marked = await ok(mark(venue, id, "no_show"));
      const answers = await Promise.all([undo(venue, marked), undo(venue, marked)]);
      expect(answers.map((a) => a.body.code ?? a.status).sort()).toEqual([200, "reservation_changed"]);
      expect(await read(venue, id)).toMatchObject({ status: "booked", version: marked.version + 1 });
    }
  });
});
