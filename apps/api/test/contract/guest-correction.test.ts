// ADR-0065 (C4): staff correct the name and the contact of a booking.
import { afterEach, describe, expect, it } from "vitest";
import { daysAhead, instantAt, needsClock, newVenue, resetClock, setClock, type Venue } from "./kit";

const D = daysAhead(1);
const OLD = "+34600111222";
const NEW = "+34600333444";

const room = () =>
  newVenue({
    services: [{ name: "dinner", openStart: "20:00", openEnd: "23:00" }],
    tables: [1, 2, 3].map((n) => ({ id: `t${n}`, name: `T${n}`, seats: 4 })),
  });

async function ok(reply: Promise<{ status: number; body: any }>) {
  const { status, body } = await reply;
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
}

const book = (venue: Venue, name: string, contact: string, time = "20:00") =>
  ok(venue.post("/reservations", { date: D, time, partySize: 2, guest: { name, contact } }));
const correct = (venue: Venue, id: string, version: number, guest: Record<string, unknown>, extra = {}) =>
  venue.post(`/reservations/${id}/modify`, { version, guest, ...extra });
const read = (venue: Venue, id: string) => ok(venue.get(`/reservations/${id}`));
const record = (venue: Venue, id: string) => venue.get(`/guests/${id}`);
const block = async (venue: Venue, contact: string) =>
  expect((await venue.asAdmin("/blocklist", { method: "POST", body: { contact } })).status).toBe(200);
const capAt = (venue: Venue, maxActivePerGuestPerDay: number) =>
  venue.asAdmin("/config", { method: "PUT", body: { maxActivePerGuestPerDay } });

async function refused(reply: Promise<{ status: number; body: any }>, code: string) {
  const { status, body } = await reply;
  expect([status, body.code]).toEqual([409, code]);
}

describe("a correction of the name and the contact (C4, ADR-0065)", () => {
  it("changes them and nothing else of the booking", async () => {
    const venue = await room();
    const other = await book(venue, "Marta Ruiz", "+34600999888", "22:00");
    const booking = await book(venue, "Ana Grcia", OLD);
    const otherRecord = await ok(record(venue, other.guest.guestId));

    const saved = await ok(correct(venue, booking.id, booking.version, { name: "Ana García", contact: NEW }));

    expect(saved.guest).toMatchObject({ name: "Ana García", contact: NEW });
    expect(saved).toMatchObject({
      version: booking.version + 1,
      date: booking.date,
      time: booking.time,
      partySize: booking.partySize,
      tables: booking.tables,
      status: "booked",
    });
    expect(await read(venue, booking.id)).toEqual(saved);
    expect(await read(venue, other.id)).toEqual(other);
    expect(await ok(record(venue, other.guest.guestId))).toEqual(otherRecord);
    const found = await ok(venue.get(`/guests?contact=${encodeURIComponent(NEW)}`));
    expect(found.guests).toMatchObject([{ id: saved.guest.guestId, name: "Ana García", phone: NEW }]);
    expect((await ok(venue.get(`/guests?contact=${encodeURIComponent(OLD)}`))).guests).toEqual([]);
  });

  it("leaves a record that another booking holds as it was", async () => {
    const venue = await room();
    const first = await book(venue, "Ana García", OLD);
    const second = await book(venue, "Ana García", OLD, "22:00");
    expect(second.guest.guestId).toBe(first.guest.guestId);

    const saved = await ok(correct(venue, second.id, second.version, { name: "Bruno Gil", contact: NEW }));

    expect(saved.guest.guestId).not.toBe(first.guest.guestId);
    expect(await read(venue, first.id)).toEqual(first);
    expect(await ok(record(venue, first.guest.guestId))).toMatchObject({ name: "Ana García", phone: OLD, visitCount: 1 });
    expect(await ok(record(venue, saved.guest.guestId))).toMatchObject({ name: "Bruno Gil", phone: NEW, visitCount: 1 });
  });

  it("names the record a booking leaves after a guest who stays on it", async () => {
    const venue = await room();
    const ana = await book(venue, "Ana García", OLD);
    const luis = await book(venue, "Luis Gil", OLD, "22:00");
    expect(await ok(record(venue, luis.guest.guestId))).toMatchObject({ name: "Ana García", visitCount: 2 });

    const saved = await ok(correct(venue, ana.id, ana.version, { contact: NEW }));

    expect(await ok(record(venue, luis.guest.guestId))).toMatchObject({ name: "Luis Gil", phone: OLD, visitCount: 1 });
    expect(await ok(record(venue, saved.guest.guestId))).toMatchObject({ name: "Ana García", phone: NEW, visitCount: 1 });
    expect(await read(venue, luis.id)).toEqual(luis);
  });

  it("changes no name of a record that another booking holds when only the name is corrected", async () => {
    const venue = await room();
    const first = await book(venue, "Ana García", OLD);
    const second = await book(venue, "Ana García", OLD, "22:00");

    const saved = await ok(correct(venue, second.id, second.version, { name: "Bruno Gil" }));

    expect(saved.guest).toMatchObject({ name: "Bruno Gil", guestId: first.guest.guestId });
    expect(await ok(record(venue, first.guest.guestId))).toMatchObject({ name: "Ana García", phone: OLD });
  });

  it("corrects the name on a record that is this booking's alone", async () => {
    const venue = await room();
    const booking = await book(venue, "Ana Grcia", OLD);

    await ok(correct(venue, booking.id, booking.version, { name: "Ana García" }));

    expect(await ok(record(venue, booking.guest.guestId))).toMatchObject({ name: "Ana García", phone: OLD });
  });

  it("links the booking to the record that has the new number, and changes nothing of it", async () => {
    const venue = await room();
    const marta = await book(venue, "Marta Ruiz", NEW, "22:00");
    const booking = await book(venue, "Luis Gil", OLD);

    const saved = await ok(correct(venue, booking.id, booking.version, { contact: NEW }));

    expect(saved.guest).toMatchObject({ name: "Luis Gil", contact: NEW, guestId: marta.guest.guestId });
    expect(await read(venue, marta.id)).toEqual(marta);
    expect(await ok(record(venue, marta.guest.guestId))).toMatchObject({ name: "Marta Ruiz", phone: NEW, visitCount: 2 });
    // The record the typing mistake made held this booking only, so it holds nothing now.
    expect((await record(venue, booking.guest.guestId)).status).toBe(404);
    expect((await ok(venue.get("/guests"))).guests.map((g: any) => g.id)).toEqual([marta.guest.guestId]);
  });

  it("keeps the record when the new text is the same number", async () => {
    const venue = await room();
    const booking = await book(venue, "Ana García", OLD);

    const saved = await ok(correct(venue, booking.id, booking.version, { contact: "600 111 222" }));

    expect(saved.guest).toMatchObject({ contact: "600 111 222", guestId: booking.guest.guestId });
  });

  it("can leave a booking with no contact, linked to no record", async () => {
    const venue = await room();
    const booking = await book(venue, "Ana García", OLD);

    const saved = await ok(correct(venue, booking.id, booking.version, { contact: "" }));

    expect(saved.guest.contact).toBeUndefined();
    expect(saved.guest.guestId).toBeUndefined();
    expect((await record(venue, booking.guest.guestId)).status).toBe(404);
  });

  it("writes one `modified` event that holds no name and no number", async () => {
    const venue = await room();
    const booking = await book(venue, "Ana Grcia", OLD);

    await ok(correct(venue, booking.id, booking.version, { name: "Ana García", contact: NEW }));

    const feed = await ok(venue.get("/events"));
    const last = feed.events.at(-1);
    expect(last).toMatchObject({ type: "modified", reservationId: booking.id, version: booking.version + 1, changed: [] });
    const trace = await ok(venue.get(`/reservations/${booking.id}/trace`));
    expect(trace.entries.at(-1)).toMatchObject({ type: "modified", actor: expect.stringMatching(/^key_/) });
    expect(Date.parse(trace.entries.at(-1).occurredAt)).not.toBeNaN();
    for (const secret of [OLD, NEW, "Grcia", "García"]) {
      expect(JSON.stringify([feed, trace])).not.toContain(secret);
    }
  });

  it("needs the version the person read", async () => {
    const venue = await room();
    const booking = await book(venue, "Ana García", OLD);

    const reply = await venue.post(`/reservations/${booking.id}/modify`, { guest: { contact: NEW } });

    expect(reply.status).toBe(400);
    expect(reply.body.details.fields).toEqual([{ path: "version", problem: "missing" }]);
    expect(await read(venue, booking.id)).toEqual(booking);
  });

  it("takes one of two corrections made at once from the same version", async () => {
    const venue = await room();
    for (let round = 0; round < 4; round++) {
      const booking = await book(venue, "Ana García", `+3460011100${round}`);
      const numbers = [`+3460033300${round}`, `+3460055500${round}`];

      const replies = await Promise.all(numbers.map((contact) => correct(venue, booking.id, booking.version, { contact })));

      expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(replies.find((r) => r.status === 409)!.body.code).toBe("reservation_changed");
      const winner = replies.findIndex((r) => r.status === 200);
      expect((await read(venue, booking.id)).guest.contact).toBe(numbers[winner]);
      expect((await ok(venue.get(`/guests?contact=${encodeURIComponent(numbers[1 - winner])}`))).guests).toEqual([]);
      await ok(venue.post(`/reservations/${booking.id}/cancel`, undefined));
    }
  });

  it("is refused to a `read` key, and another venue answers as if the booking did not exist", async () => {
    const venue = await room();
    const elsewhere = await room();
    const booking = await book(venue, "Ana García", OLD);
    const body = { version: booking.version, guest: { name: "Somebody else", contact: NEW } };

    const fromOtherKey = await venue.post(`/reservations/${booking.id}/modify`, body, { key: elsewhere.write });
    const underOtherVenue = await elsewhere.post(`/reservations/${booking.id}/modify`, body);

    expect([fromOtherKey.status, fromOtherKey.body.code]).toEqual([404, "venue_not_found"]);
    expect([underOtherVenue.status, underOtherVenue.body.code]).toEqual([404, "reservation_not_found"]);
    const fromReader = await venue.post(`/reservations/${booking.id}/modify`, body, { key: venue.read });
    expect([fromReader.status, fromReader.body.code]).toEqual([403, "forbidden"]);
    expect(await read(venue, booking.id)).toEqual(booking);
  });

  it("does not go in one body with a change of the hour, the party or the tables", async () => {
    const venue = await room();
    const booking = await book(venue, "Ana García", OLD);

    for (const extra of [{ partySize: 4 }, { time: "21:00" }, { tables: ["t2"] }, { zone: "" }, { date: D }]) {
      const reply = await correct(venue, booking.id, booking.version, { contact: NEW }, extra);
      expect(reply.status, JSON.stringify(extra)).toBe(400);
      expect(reply.body.details.fields).toEqual([{ path: "guest.contact", problem: "invalid" }]);
    }
    expect(await read(venue, booking.id)).toEqual(booking);
  });

  it("is refused on a cancelled booking", async () => {
    const venue = await room();
    const booking = await book(venue, "Ana García", OLD);
    await ok(venue.post(`/reservations/${booking.id}/cancel`, undefined));

    const reply = await correct(venue, booking.id, booking.version + 1, { contact: NEW });

    expect([reply.status, reply.body.code]).toEqual([409, "invalid_transition"]);
    expect((await read(venue, booking.id)).guest.contact).toBe(OLD);
  });

  it("answers a repeat of its key with the booking, and writes once", async () => {
    const venue = await room();
    const booking = await book(venue, "Ana García", OLD);
    const body = { version: booking.version, guest: { contact: NEW } };
    const options = { idempotencyKey: crypto.randomUUID() };

    const first = await ok(venue.post(`/reservations/${booking.id}/modify`, body, options));
    const again = await ok(venue.post(`/reservations/${booking.id}/modify`, body, options));

    expect(again).toEqual(first);
    expect(first.version).toBe(booking.version + 1);
  });

  it("refuses a blocked contact, as a staff create does, and still takes the name", async () => {
    const venue = await room();
    const booking = await book(venue, "Ana Grcia", OLD);
    const before = await ok(record(venue, booking.guest.guestId));
    await block(venue, NEW);

    await refused(venue.post("/reservations", { date: D, time: "22:00", partySize: 2, guest: { contact: NEW } }), "booking_declined");
    await refused(correct(venue, booking.id, booking.version, { name: "Ana García", contact: NEW }), "booking_declined");

    expect(await read(venue, booking.id)).toEqual(booking);
    expect(await ok(record(venue, booking.guest.guestId))).toEqual(before);
    expect((await ok(venue.get(`/guests?contact=${encodeURIComponent(NEW)}`))).guests).toEqual([]);
    // The contact the booking already has is not asked about again: neither a name nor another spelling of the number.
    await block(venue, OLD);
    const saved = await ok(correct(venue, booking.id, booking.version, { name: "Ana García" }));
    await ok(correct(venue, booking.id, saved.version, { contact: "600 111 222" }));
  });

  it("holds a new contact to the daily limit, without counting the booking itself", async () => {
    const venue = await room();
    await book(venue, "Marta Ruiz", NEW, "22:00");
    const booking = await book(venue, "Luis Gil", OLD);
    await capAt(venue, 1);

    await refused(venue.post("/reservations", { date: D, time: "21:00", partySize: 2, guest: { contact: NEW } }), "guest_booking_limit");
    await refused(correct(venue, booking.id, booking.version, { contact: NEW }), "guest_booking_limit");
    expect(await read(venue, booking.id)).toEqual(booking);

    // A number with no other booking that night has room for this one, at a limit of one.
    const moved = await ok(correct(venue, booking.id, booking.version, { contact: "+34600555666" }));
    // Over the limit already, which a lowered setting allows: the name is still corrected.
    await capAt(venue, 2);
    const second = await book(venue, "Luis Gil", "+34600555666", "21:00");
    await capAt(venue, 1);
    expect((await ok(correct(venue, second.id, second.version, { name: "Luis Gil Sanz" }))).guest.name).toBe("Luis Gil Sanz");
    expect((await read(venue, moved.id)).guest.contact).toBe("+34600555666");
  });

  afterEach(() => resetClock());

  it("asks nothing for a party already seated, as for a walk-in, while a booking to come is refused", needsClock, async () => {
    const venue = await room();
    await block(venue, NEW);
    await setClock(instantAt(D, "20:30"));
    const booking = await book(venue, "Ana García", OLD, "22:00");
    const seated = await ok(venue.post("/reservations/walk-in", { partySize: 2, guest: { name: "Luis Gil", contact: "+34600555666" } }));

    await refused(correct(venue, booking.id, booking.version, { contact: NEW }), "booking_declined");
    expect((await ok(correct(venue, seated.id, seated.version, { contact: NEW }))).guest.contact).toBe(NEW);
  });
});
