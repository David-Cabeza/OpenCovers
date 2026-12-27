// C5: an erasure covers the rows stored with the person's contact, and answers with what it left because it can be
// theirs or another person's.
import { describe, expect, it } from "vitest";
import { daysAhead, newVenue, type Venue } from "./kit";

const DATE = daysAhead(5);
const TYPED = "612 34 56 78";
const EVA = "+34612345678";
const PIERRE = "+33612345678";

async function book(venue: Venue, contact: string) {
  const res = await venue.post("/reservations", { date: DATE, time: "21:00", partySize: 2, guest: { name: "Eva", contact } });
  expect(res.status).toBe(200);
  return res.body as { id: string; guest: { guestId: string } };
}

const seed = (phoneCountry = "ES") =>
  newVenue({
    services: [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }],
    tables: ["1", "2", "3"].map((id) => ({ id, name: `T${id}`, seats: 2 })),
    config: { phoneCountry },
  });

const erase = async (venue: Venue, body: Record<string, string>) => {
  const res = await venue.asAdmin("/erasure", { method: "POST", body });
  expect(res.status).toBe(200);
  return res.body;
};

const contactOn = async (venue: Venue, id: string) =>
  (await venue.get<{ guest?: { contact?: string } }>(`/reservations/${id}`)).body.guest?.contact ?? "";

async function merge(venue: Venue, source: string, target: string) {
  const res = await venue.asAdmin(`/guests/${source}/merge`, { method: "POST", body: { intoGuestId: target } });
  expect(res.status).toBe(200);
}

describe("an erasure by guest", () => {
  it("covers every booking stored with the guest's contact", async () => {
    const venue = await seed();
    const ana = await book(venue, "ana@example.com");
    const eva = await book(venue, TYPED);
    await merge(venue, eva.guest.guestId, ana.guest.guestId);
    const later = await book(venue, TYPED);
    await venue.configure({ phoneCountry: "FR" });

    expect(await erase(venue, { guestId: eva.guest.guestId })).toMatchObject({
      erasedReservations: 2,
      erasedGuests: 1,
      possibleMatchesKept: 0,
      possibleMatches: [],
    });
    expect([await contactOn(venue, eva.id), await contactOn(venue, later.id)]).toEqual(["", ""]);
    expect(await contactOn(venue, ana.id)).toBe("ana@example.com");
  });

  it("counts what is left under another number and says where it is, with no contact", async () => {
    const venue = await seed();
    const first = await book(venue, TYPED);
    await venue.configure({ phoneCountry: "FR" });
    const second = await book(venue, TYPED);

    const answer = await erase(venue, { guestId: first.guest.guestId });
    expect(answer).toMatchObject({
      erasedReservations: 1,
      possibleMatchesKept: 2,
      possibleMatches: [
        { type: "guest", id: second.guest.guestId, date: null },
        { type: "reservation", id: second.id, date: DATE },
      ],
    });
    expect(JSON.stringify(answer)).not.toContain("12345678");
    expect([await contactOn(venue, first.id), await contactOn(venue, second.id)]).toEqual(["", TYPED]);
  });
});

describe("an erasure of a person whose phone is inside a longer text", () => {
  it("leaves the booking with that text and counts it", async () => {
    const venue = await seed();
    const eva = await book(venue, EVA);
    const text = await book(venue, "tel. 612.34.56.78");

    expect(await erase(venue, { guestId: eva.guest.guestId })).toMatchObject({ erasedReservations: 1, possibleMatchesKept: 1, possibleMatches: [{ type: "reservation", id: text.id, date: DATE }] });
    expect([await contactOn(venue, eva.id), await contactOn(venue, text.id)]).toEqual(["", "tel. 612.34.56.78"]);
  });
});

describe("an erasure by a phone without its prefix", () => {
  it("erases nobody when it can be more than one person's, and counts theirs", async () => {
    const venue = await seed();
    const eva = await book(venue, TYPED);
    const pierre = await book(venue, PIERRE);

    expect(await erase(venue, { guestId: TYPED })).toMatchObject({
      erasedReservations: 0,
      erasedGuests: 0,
      possibleMatchesKept: 4,
    });
    expect(await contactOn(venue, eva.id)).toBe(TYPED);

    expect(await erase(venue, { guestId: EVA })).toMatchObject({ erasedReservations: 1, erasedGuests: 1 });
    expect([await contactOn(venue, eva.id), await contactOn(venue, pierre.id)]).toEqual(["", PIERRE]);
  });
});

describe("an erasure by a contact nobody could read", () => {
  it("covers the rows with that text and no guest", async () => {
    const venue = await seed("GB");
    const eva = await book(venue, EVA);
    const pierre = await book(venue, TYPED);

    expect(await erase(venue, { unreadContact: TYPED })).toMatchObject({
      erasedReservations: 1,
      erasedGuests: 0,
      possibleMatchesKept: 2,
    });
    expect([await contactOn(venue, eva.id), await contactOn(venue, pierre.id)]).toEqual([EVA, ""]);
  });

  it("leaves a booking that links to a guest, and counts it", async () => {
    const venue = await seed();
    const eva = await book(venue, TYPED);

    expect(await erase(venue, { unreadContact: TYPED })).toMatchObject({
      erasedReservations: 0,
      possibleMatchesKept: 2,
    });
    expect(await contactOn(venue, eva.id)).toBe(TYPED);
  });

  it("leaves a waitlist entry whose phone was read, and counts it", async () => {
    const venue = await seed();
    const added = await venue.post<{ entries: { id: string }[] }>("/waitlist", { partySize: 2, guest: { name: "Eva", contact: TYPED } });
    expect(added.status).toBe(201);
    const id = added.body.entries[0]!.id;

    expect(await erase(venue, { unreadContact: TYPED })).toMatchObject({
      erasedWaitlistEntries: 0,
      possibleMatchesKept: 1,
      possibleMatches: [{ type: "waitlist_entry", id }],
    });
    const waiting = await venue.get<{ entries: { id: string }[] }>("/waitlist");
    expect(waiting.body.entries.map((entry) => entry.id)).toEqual([id]);
  });

  it("is refused together with another target", async () => {
    const venue = await seed();
    const res = await venue.asAdmin("/erasure", { method: "POST", body: { guestId: EVA, unreadContact: TYPED } });
    expect(res.status).toBe(400);
    expect(res.body.details.fields).toEqual([
      { path: "guestId", problem: "invalid" },
      { path: "unreadContact", problem: "invalid" },
    ]);
  });
});

it("an erasure tells two numbers with the same ending apart", async () => {
  const venue = await seed("US");
  const ana = await book(venue, "(212) 555-0123");
  const bea = await book(venue, "(415) 555-0123");

  expect(await erase(venue, { guestId: "212-555-0123" })).toMatchObject({ erasedReservations: 1, erasedGuests: 1, possibleMatchesKept: 0 });
  expect([await contactOn(venue, ana.id), await contactOn(venue, bea.id)]).toEqual(["", "(415) 555-0123"]);
});

it.each(["guestId", "unreadContact"])("an erasure takes a %s longer than a contact can be", async (field) => {
  const venue = await seed();
  const res = await venue.asAdmin("/erasure", { method: "POST", body: { [field]: "6".repeat(5000) } });
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ erasedReservations: 0, possibleMatchesKept: 0 });
});
