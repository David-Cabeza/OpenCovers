// C5, C19 and ADR-0003: an erasure and an unmerge compare the contact stored with each row, and an erasure answers with
// what it left because it can be the same person's.
import { and, eq, or, sql } from "drizzle-orm";
import type { CountryCode } from "libphonenumber-js";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { guestAudit, guests, reservations, services, tables, venues, waitlist } from "../src/db/schema";
import { eachInTurns } from "../src/lib/erasure-scope";
import { appendEvents } from "../src/lib/events";
import { startVenueExport } from "../src/lib/export";
import { backfillGuests, forgetLeft, mergeGuest, unmergeGuest } from "../src/lib/guests";
import { createReservation } from "../src/lib/reservations";
import { runRetention } from "../src/lib/retention";
import { erase, eraseReservations } from "../src/lib/venue";
import { addWaitlist, seatWaitlist } from "../src/lib/waitlist";

const ANA = "ana@example.com";
const BEA = "bea@example.com";
const TYPED = "612 34 56 78";
const EVA = "+34612345678";
const PIERRE = "+33612345678";

let venueId = "";
let counter = 0;

const country = (phoneCountry: CountryCode) => db.update(venues).set({ phoneCountry }).where(eq(venues.id, venueId));

/** The name says whose the row is; the engine never compares it. */
async function book(guestName: string, guestContact: string): Promise<string> {
  counter += 1;
  const created = await createReservation(
    db,
    venueId,
    { date: "2027-11-12", time: "12:00", durationMinutes: 60, partySize: 2, guestName, guestContact },
    `stored-contact-${counter}`,
  );
  if (!created.ok) throw new Error(`create failed: ${created.code}`);
  return created.id;
}

async function wait(guestName: string, guestContact: string): Promise<string> {
  const added = await addWaitlist(db, venueId, { partySize: 2, guestName, guestContact });
  if (!added.ok) throw new Error("waitlist add failed");
  return added.id;
}

async function card(contact: string): Promise<string> {
  const [row] = await db
    .select({ id: guests.id })
    .from(guests)
    .where(and(eq(guests.venueId, venueId), or(eq(guests.phone, contact), eq(guests.email, contact))));
  if (!row) throw new Error(`no guest ${contact}`);
  return row.id;
}

async function merge(source: string, target: string) {
  counter += 1;
  const merged = await mergeGuest(db, venueId, await card(source), await card(target), `stored-contact-${counter}`, "test");
  expect(merged.ok).toBe(true);
}

/** A row written before the contact was stored with it. */
const asOldRow = (id: string) => db.update(reservations).set({ contactKey: null }).where(eq(reservations.id, id));

/** Whose rows the venue still holds in clear, and which guest records. */
async function held() {
  const booked = await db.select().from(reservations).where(eq(reservations.venueId, venueId));
  const waiting = await db.select().from(waitlist).where(eq(waitlist.venueId, venueId));
  const cards = await db.select().from(guests).where(eq(guests.venueId, venueId));
  return {
    bookings: booked.flatMap((r) => (r.guestContact ? [r.guestName] : [])).sort(),
    waitlist: waiting.map((r) => r.guestName).sort(),
    cards: cards.map((g) => g.phone ?? g.email).sort(),
  };
}

const eraseUnread = (text: string) => erase(db, venueId, undefined, undefined, "test", null, text);

const counts = (bookings: number, cards: number, entries: number, possible: number) => ({
  erasedReservations: bookings,
  erasedGuests: cards,
  erasedWaitlistEntries: entries,
  possibleMatchesKept: possible,
  possibleMatches: Array.from({ length: possible }, () => expect.objectContaining({ id: expect.any(String) })),
});

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
});

beforeEach(async () => {
  counter += 1;
  venueId = `stored-contact-${counter}`;
  await db.insert(venues).values({ id: venueId, timezone: "Europe/Madrid", phoneCountry: "ES" });
  await db.insert(services).values([{ venueId, name: "all", openStart: "00:00", openEnd: "23:59" }]);
  await db.insert(tables).values(["1", "2", "3", "4", "5", "6"].map((id) => ({ id, venueId, name: `T${id}`, seats: 2 })));
});

describe.each(["FR", "GB"] as const)("a guest record (%s)", (now) => {
  it("covers every booking stored with its contact", async () => {
    await book("Ana", ANA);
    await book("Eva", TYPED);
    const eva = await card(EVA);
    await merge(EVA, ANA);
    await book("Eva", TYPED);
    await country(now);

    expect(await erase(db, venueId, eva)).toMatchObject(counts(2, 1, 0, 0));
    expect(await held()).toEqual({ bookings: ["Ana"], waitlist: [], cards: [ANA] });
  });

  it("gets that booking back at an unmerge", async () => {
    await book("Ana", ANA);
    await book("Eva", TYPED);
    const eva = await card(EVA);
    await merge(EVA, ANA);
    const later = await book("Eva", TYPED);
    await country(now);

    expect((await unmergeGuest(db, venueId, eva, "test")).ok).toBe(true);

    const [row] = await db.select().from(reservations).where(eq(reservations.id, later));
    expect(row?.guestId).toBe(eva);
    expect(await erase(db, venueId, eva)).toMatchObject(counts(2, 1, 0, 0));
    expect(await held()).toEqual({ bookings: ["Ana"], waitlist: [], cards: [ANA] });
  });

  it("covers a chain of merges", async () => {
    await book("Ana", ANA);
    await book("Bea", BEA);
    await book("Eva", TYPED);
    const eva = await card(EVA);
    await merge(EVA, BEA);
    await merge(BEA, ANA);
    await book("Eva", TYPED);
    await country(now);

    expect(await erase(db, venueId, eva)).toMatchObject(counts(2, 1, 0, 0));
    expect(await held()).toEqual({ bookings: ["Ana", "Bea"], waitlist: [], cards: [ANA, BEA] });
  });

  it("covers its waitlist entry, seated before or after", async () => {
    const before = await wait("Eva", TYPED);
    const after = await wait("Eva", TYPED);
    await wait("Eva", TYPED);
    expect((await seatWaitlist(db, venueId, before, `${venueId}-before`, null)).ok).toBe(true);
    await country(now);
    expect((await seatWaitlist(db, venueId, after, `${venueId}-after`, null)).ok).toBe(true);

    expect(await erase(db, venueId, await card(EVA))).toMatchObject(counts(2, 1, 3, 0));
    expect(await held()).toEqual({ bookings: [], waitlist: [], cards: [] });
  });
});

describe("one person with two records", () => {
  it.each([
    ["ES", "FR", EVA, PIERRE],
    ["FR", "ES", EVA, PIERRE],
    ["FR", "ES", PIERRE, EVA],
  ] as const)("%s, %s: erasing %s says that %s is left", async (first, second, erased, left) => {
    await country(first);
    await book("Eva", TYPED);
    await country(second);
    await book("Eva", TYPED);

    expect(await erase(db, venueId, await card(erased))).toMatchObject(counts(1, 1, 0, 2));
    expect(await erase(db, venueId, left)).toMatchObject(counts(1, 1, 0, 0));
    expect(await held()).toEqual({ bookings: [], waitlist: [], cards: [] });
  });

  it("answers the same when the phone is given with its prefix", async () => {
    await country("FR");
    await book("Eva", TYPED);
    await country("ES");
    await book("Eva", TYPED);

    expect(await erase(db, venueId, EVA)).toMatchObject(counts(1, 1, 0, 2));
  });

  it("erases nobody when the phone is given without it, and counts both", async () => {
    await country("FR");
    await book("Eva", TYPED);
    await country("ES");
    await book("Eva", TYPED);

    expect(await erase(db, venueId, TYPED)).toMatchObject(counts(0, 0, 0, 4));
    expect(await held()).toEqual({ bookings: ["Eva", "Eva"], waitlist: [], cards: [PIERRE, EVA] });
  });

  it("counts a booking whose contact was never read, and erases it by its text", async () => {
    await book("Kate", "07911 123456");
    await book("Kate", "+447911123456");

    expect(await erase(db, venueId, await card("+447911123456"))).toMatchObject(counts(1, 1, 0, 1));
    expect(await eraseUnread("07911 123456")).toMatchObject(counts(1, 0, 0, 0));
    expect(await held()).toEqual({ bookings: [], waitlist: [], cards: [] });
  });
});

describe("two people", () => {
  it("keeps a contact nobody could read apart from a guest, and reaches it by its text", async () => {
    await country("GB");
    await book("Eva", EVA);
    await book("Pierre", TYPED);

    expect(await erase(db, venueId, TYPED)).toMatchObject(counts(0, 0, 0, 3));
    expect(await held()).toEqual({ bookings: ["Eva", "Pierre"], waitlist: [], cards: [EVA] });

    expect(await eraseUnread(TYPED)).toMatchObject(counts(1, 0, 0, 2));
    expect(await held()).toEqual({ bookings: ["Eva"], waitlist: [], cards: [EVA] });
  });

  it("tells the contact nobody could read from the same text stored with a number", async () => {
    await book("Eva", TYPED);
    await country("GB");
    await book("Pierre", TYPED);
    await country("ES");

    expect(await erase(db, venueId, TYPED)).toMatchObject(counts(0, 0, 0, 3));
    expect(await eraseUnread(TYPED)).toMatchObject(counts(1, 0, 0, 2));
    expect(await held()).toEqual({ bookings: ["Eva"], waitlist: [], cards: [EVA] });
  });

  it("leaves the rows nobody could read when a guest record is erased", async () => {
    await country("GB");
    await book("Eva", EVA);
    await book("Pierre", TYPED);
    await wait("Pierre", TYPED);

    expect(await erase(db, venueId, await card(EVA))).toMatchObject(counts(1, 1, 0, 2));
    expect(await held()).toEqual({ bookings: ["Pierre"], waitlist: ["Pierre"], cards: [] });
  });

  it.each(["GB", "ES"] as const)("leaves a waitlist entry stored with the other contact (%s)", async (now) => {
    await book("Eva", TYPED);
    await country("FR");
    await wait("Pierre", TYPED);
    await country(now);

    expect(await erase(db, venueId, await card(EVA))).toMatchObject(counts(1, 1, 0, 1));
    expect(await held()).toEqual({ bookings: [], waitlist: ["Pierre"], cards: [] });
  });

  it("leaves the other one's booking, entry and record, and a repeat by phone erases none of them", async () => {
    await book("Eva", TYPED);
    await country("FR");
    await book("Pierre", TYPED);
    await wait("Pierre", TYPED);
    await country("ES");
    const theirs = { bookings: ["Pierre"], waitlist: ["Pierre"], cards: [PIERRE] };

    expect(await erase(db, venueId, await card(EVA))).toMatchObject(counts(1, 1, 0, 3));
    expect(await held()).toEqual(theirs);
    expect(await erase(db, venueId, TYPED)).toMatchObject(counts(0, 0, 0, 3));
    expect(await held()).toEqual(theirs);
  });

  it("tells them apart after a merge", async () => {
    await book("Eva", EVA);
    await book("Pierre", PIERRE);
    await book("Pierre", PIERRE);
    await merge(EVA, PIERRE);
    await book("Eva", TYPED);
    const theirs = { bookings: ["Pierre", "Pierre"], waitlist: [], cards: [PIERRE] };

    expect(await erase(db, venueId, await card(EVA))).toMatchObject(counts(2, 1, 0, 0));
    expect(await held()).toEqual(theirs);
    expect(await erase(db, venueId, TYPED)).toMatchObject(counts(0, 0, 0, 3));
    expect(await held()).toEqual(theirs);
  });

  it("tells them apart by a phone with its prefix, and a repeat without it erases nobody", async () => {
    await book("Eva", TYPED);
    await book("Pierre", PIERRE);
    await merge(EVA, PIERRE);
    await book("Eva", TYPED);

    expect(await erase(db, venueId, EVA)).toMatchObject(counts(2, 1, 0, 0));
    expect(await erase(db, venueId, TYPED)).toMatchObject(counts(0, 0, 0, 2));
    expect(await held()).toEqual({ bookings: ["Pierre"], waitlist: [], cards: [PIERRE] });
  });

  it("counts both when a phone can be either, and the one with its prefix reaches a person with no record", async () => {
    await book("Pierre", PIERRE);
    await wait("Eva", TYPED);

    expect(await erase(db, venueId, TYPED)).toMatchObject(counts(0, 0, 0, 3));
    expect(await erase(db, venueId, EVA)).toMatchObject(counts(0, 0, 1, 0));
    expect(await held()).toEqual({ bookings: ["Pierre"], waitlist: [], cards: [PIERRE] });
  });

  it("covers the record and the waitlist entry of one of them", async () => {
    await book("Eva", TYPED);
    await wait("Eva", TYPED);
    await book("Pierre", PIERRE);

    expect(await erase(db, venueId, await card(EVA))).toMatchObject(counts(1, 1, 1, 0));
    expect(await held()).toEqual({ bookings: ["Pierre"], waitlist: [], cards: [PIERRE] });
  });

  it.each(["ES", "GB"] as const)("leaves an entry stored with another number (%s)", async (now) => {
    await wait("Eva", TYPED);
    await country(now);

    expect(await erase(db, venueId, PIERRE)).toMatchObject(counts(0, 0, 0, 1));
    expect(await held()).toEqual({ bookings: [], waitlist: ["Eva"], cards: [] });
  });

  it("gives back at an unmerge only the bookings stored with that guest's contact", async () => {
    await book("Ana", ANA);
    await book("Eva", EVA);
    await book("Pierre", PIERRE);
    const eva = await card(EVA);
    await merge(EVA, ANA);
    await merge(PIERRE, ANA);
    const evas = await book("Eva", TYPED);
    await country("FR");
    const pierres = await book("Pierre", TYPED);
    const old = await book("Pierre", TYPED);
    await asOldRow(old);

    expect((await unmergeGuest(db, venueId, eva, "test")).ok).toBe(true);

    const links = new Map((await db.select().from(reservations).where(eq(reservations.venueId, venueId))).map((r) => [r.id, r.guestId]));
    const ana = await card(ANA);
    expect([links.get(evas), links.get(pierres), links.get(old)]).toEqual([eva, ana, ana]);
  });
});

describe("a phone inside a longer text", () => {
  const TEXTS = [
    "tel. 612.34.56.78",
    "Eva 612345678",
    "612345678 / 699111222",
    "612345678 699111222",
    "2 612345678",
    "+34 612 34 56 78 (Eva)",
    "eva@example.com 612345678",
    "tel:0034612345678",
    "móvil ６１２３４５６７８",
    "612·34·56·78",
    "612_345_678",
    "612,345,678",
    "612:34:56:78",
    "26.12 21:30 612345678",
    "2 0034 612 345 678",
  ];

  it.each(TEXTS)("stays and is counted: %s", async (text) => {
    await book("Eva", TYPED);
    await book("Eva", text);
    await wait("Eva", text);

    expect(await erase(db, venueId, await card(EVA))).toMatchObject(counts(1, 1, 0, 2));
    expect(await erase(db, venueId, EVA)).toMatchObject(counts(0, 0, 0, 2));
    expect(await held()).toEqual({ bookings: ["Eva"], waitlist: ["Eva"], cards: [] });
  });

  it("is not counted for a person with another number", async () => {
    await book("Pierre", PIERRE);
    await book("Bea", "tel. 699 11 12 22");
    await book("Bea", "table 12, 5 people");

    expect(await erase(db, venueId, PIERRE)).toMatchObject(counts(1, 1, 0, 0));
  });

  it("is not the end of a longer number", async () => {
    await book("Ona", "+376 345 678");
    await book("Bea", "Bea 712 345 678");
    await book("Bea", "Bea 361 234 5678");
    await book("Eva", "Ona, 2 pax, 345 678");

    expect(await erase(db, venueId, "+376345678")).toMatchObject(counts(1, 1, 0, 1));
    expect(await erase(db, venueId, EVA)).toMatchObject(counts(0, 0, 0, 0));
  });

  it("is counted when it was typed without the area code", async () => {
    await country("US");
    await book("Ivy", "+1 268 464 1234");
    await book("Ivy", "464 1234 Ivy");

    expect(await erase(db, venueId, "+12684641234")).toMatchObject(counts(1, 1, 0, 1));
  });

  it.each([
    ["464 1234", "268 464 1234 Ivy"],
    ["268 464 1234 Ivy", "464 1234"],
    ["20 12 34 56, 2 people", "tel. 20 12 34 56 / 4"],
  ])("is counted between two texts nobody could read: %s, %s", async (given, left) => {
    await book("Ivy", given);
    await book("Ivy", left);

    expect(await eraseUnread(given)).toMatchObject(counts(1, 0, 0, 1));
  });

  it("is counted when it is longer than a contact can be, if it holds the number", async () => {
    await book("Eva", TYPED);
    for (const text of [`${"x".repeat(300)} 612-34-56-78`, "y".repeat(300)]) {
      const long = await book("Bea", "bar");
      await db.update(reservations).set({ guestContact: text }).where(eq(reservations.id, long));
    }

    expect(await erase(db, venueId, EVA)).toMatchObject(counts(1, 1, 0, 1));
    expect(await erase(db, venueId, ANA)).toMatchObject(counts(0, 0, 0, 0));
  });

  it("goes by its own text, and what can be the same person's is counted", async () => {
    await book("Eva", TYPED);
    await book("Eva", "tel. 612.34.56.78");
    await book("Eva", "Eva 612345678");

    expect(await erase(db, venueId, "tel. 612.34.56.78")).toMatchObject(counts(1, 0, 0, 3));
    expect(await eraseUnread("Eva 612345678")).toMatchObject(counts(1, 0, 0, 2));
    expect(await held()).toEqual({ bookings: ["Eva"], waitlist: [], cards: [EVA] });
  });
});

describe("the same erasure again", () => {
  it.each(["record", "phone"] as const)("counts what is still there, by %s", async (by) => {
    await country("FR");
    await book("Eva", TYPED);
    await country("ES");
    await book("Eva", TYPED);
    await book("Eva", "Eva 612345678");
    const asked = by === "record" ? await card(EVA) : EVA;

    expect(await erase(db, venueId, asked)).toMatchObject(counts(1, 1, 0, 3));
    expect(await erase(db, venueId, asked)).toMatchObject(counts(0, 0, 0, 3));
    expect(await erase(db, venueId, PIERRE)).toMatchObject(counts(1, 1, 0, 1));
    expect(await erase(db, venueId, asked)).toMatchObject(counts(0, 0, 0, 1));
    expect(await eraseUnread("Eva 612345678")).toMatchObject(counts(1, 0, 0, 0));
    expect(await erase(db, venueId, asked)).toMatchObject(counts(0, 0, 0, 0));
  });
});

describe("a contact given as it was typed", () => {
  it("leaves the bookings that link to a guest, and counts them", async () => {
    await asOldRow(await book("Eva", TYPED));
    await country("FR");
    await asOldRow(await book("Pierre", TYPED));
    await wait("Eva", "hotel");

    expect(await eraseUnread(TYPED)).toMatchObject(counts(0, 0, 0, 4));
    expect(await eraseUnread("hotel")).toMatchObject(counts(0, 0, 1, 0));
    expect(await held()).toEqual({ bookings: ["Eva", "Pierre"], waitlist: [], cards: [PIERRE, EVA] });
  });

  it("erases nothing that was read, and counts it", async () => {
    await book("Eva", TYPED);

    expect(await eraseUnread(TYPED)).toMatchObject(counts(0, 0, 0, 2));
  });
});

describe("a contact nobody could read when it was written", () => {
  it("is not read later, in the waitlist or once it is seated", async () => {
    await country("GB");
    const entry = await wait("Pierre", TYPED);
    await country("ES");
    await book("Eva", EVA);
    expect(await erase(db, venueId, EVA)).toMatchObject(counts(1, 1, 0, 1));

    expect((await seatWaitlist(db, venueId, entry, `${venueId}-seat`, null)).ok).toBe(true);
    expect(await erase(db, venueId, EVA)).toMatchObject(counts(0, 0, 0, 2));
    expect(await held()).toEqual({ bookings: ["Pierre"], waitlist: ["Pierre"], cards: [] });
  });
});

describe("a phone given without its prefix", () => {
  it("covers the only person it can be, whatever else holds it among other words", async () => {
    await book("Eva", TYPED);
    await book("Eva", "Eva 612345678");

    expect(await erase(db, venueId, TYPED)).toMatchObject(counts(1, 1, 0, 1));
  });

  it("covers the only person it can be", async () => {
    await book("Eva", TYPED);
    await wait("Eva", TYPED);

    expect(await erase(db, venueId, TYPED)).toMatchObject(counts(1, 1, 1, 0));
    expect(await held()).toEqual({ bookings: [], waitlist: [], cards: [] });
  });

  it("is not another number that differs in one digit", async () => {
    await book("Eva", TYPED);
    await book("Bea", "612 34 56 79");

    expect(await erase(db, venueId, TYPED)).toMatchObject(counts(1, 1, 0, 0));
    expect(await held()).toEqual({ bookings: ["Bea"], waitlist: [], cards: ["+34612345679"] });
  });

  it("covers the rows nobody could read when no other number is held", async () => {
    await country("GB");
    await book("Pierre", TYPED);
    await wait("Pierre", TYPED);

    expect(await erase(db, venueId, TYPED)).toMatchObject(counts(1, 0, 1, 0));
    expect(await held()).toEqual({ bookings: [], waitlist: [], cards: [] });
  });

  it.each(["FR", "GB"] as const)("erases nobody when it is stored as another number (%s)", async (now) => {
    await book("Eva", TYPED);
    await country(now);

    expect(await erase(db, venueId, TYPED)).toMatchObject(counts(0, 0, 0, 2));
    expect(await erase(db, venueId, EVA)).toMatchObject(counts(1, 1, 0, 0));
  });
});

describe("a booking older than the stored contact", () => {
  it("goes with the only guest it can be", async () => {
    await asOldRow(await book("Eva", TYPED));
    await country("FR");

    expect(await erase(db, venueId, await card(EVA))).toMatchObject(counts(1, 1, 0, 0));
    expect(await held()).toEqual({ bookings: [], waitlist: [], cards: [] });
  });

  it("stays, without its link, when a guest it was merged with can be its owner", async () => {
    await book("Eva", EVA);
    await book("Pierre", PIERRE);
    await merge(PIERRE, EVA);
    const either = await book("Pierre", TYPED);
    await asOldRow(either);
    const eva = await card(EVA);
    await unmergeGuest(db, venueId, await card(PIERRE), "test");

    expect(await erase(db, venueId, eva)).toMatchObject(counts(1, 1, 0, 1));

    const [row] = await db.select().from(reservations).where(eq(reservations.id, either));
    expect(row).toMatchObject({ guestName: "Pierre", guestContact: TYPED, guestId: null, erased: false });
    expect(await held()).toEqual({ bookings: ["Pierre", "Pierre"], waitlist: [], cards: [PIERRE] });
  });

  it("goes back at an unmerge to the only guest it can be", async () => {
    await book("Ana", ANA);
    await book("Eva", EVA);
    await merge(EVA, ANA);
    await asOldRow(await book("Eva", TYPED));
    await unmergeGuest(db, venueId, await card(EVA), "test");

    expect(await erase(db, venueId, await card(ANA))).toMatchObject(counts(1, 1, 0, 0));
    expect(await erase(db, venueId, await card(EVA))).toMatchObject(counts(2, 1, 0, 0));
  });

  it("stays without its link, and is counted, when it links to a guest but another one has its phone", async () => {
    await book("Ana", ANA);
    await book("Eva", EVA);
    await merge(EVA, ANA);
    await unmergeGuest(db, venueId, await card(EVA), "test");
    const evas = await book("Eva", TYPED);
    await db.update(reservations).set({ contactKey: null, guestId: await card(ANA) }).where(eq(reservations.id, evas));

    expect(await erase(db, venueId, await card(ANA))).toMatchObject(counts(1, 1, 0, 1));
    expect(await held()).toEqual({ bookings: ["Eva", "Eva"], waitlist: [], cards: [EVA] });
  });

  it("takes with it the waitlist entry it came from", async () => {
    const entry = await wait("Eva", TYPED);
    const seated = await seatWaitlist(db, venueId, entry, `${venueId}-seat`, null);
    if (!seated.ok) throw new Error("seat failed");
    await asOldRow(seated.id);
    await db.update(waitlist).set({ contactKey: null }).where(eq(waitlist.id, entry));
    await country("FR");

    expect(await erase(db, venueId, await card(EVA))).toMatchObject(counts(1, 1, 1, 0));
    expect(await held()).toEqual({ bookings: [], waitlist: [], cards: [] });
  });

  it("is read with the venue's country when it links to nobody", async () => {
    await book("Eva", EVA);
    const loose = await book("Eva", TYPED);
    await db.update(reservations).set({ contactKey: null, guestId: null }).where(eq(reservations.id, loose));

    expect(await erase(db, venueId, await card(EVA))).toMatchObject(counts(2, 1, 0, 0));
  });

  it.each([
    ["guest record", 2],
    ["waitlist entry", 1],
  ] as const)("stays and is counted when a %s holds another phone that it also is", async (other, possible) => {
    await book("Eva", EVA);
    const entry = await wait("Pierre", TYPED);
    await db.update(waitlist).set({ contactKey: null }).where(eq(waitlist.id, entry));
    if (other === "waitlist entry") await wait("Pierre", PIERRE);
    else await db.insert(guests).values({ id: `${venueId}-pierre`, venueId, phone: PIERRE, name: "Pierre", lastVisitAt: new Date() });

    expect(await erase(db, venueId, await card(EVA))).toMatchObject(counts(1, 1, 0, possible));
    expect((await held()).waitlist).toContain("Pierre");
  });

  it("goes by its text when it links to nobody", async () => {
    const entry = await wait("Eva", TYPED);
    await db.update(waitlist).set({ contactKey: null }).where(eq(waitlist.id, entry));

    expect(await eraseUnread(TYPED)).toMatchObject(counts(0, 0, 1, 0));
  });

  it("is linked by the backfill only when its contact is settled", async () => {
    const loose = await book("Eva", TYPED);
    await db.update(reservations).set({ contactKey: null, guestId: null }).where(eq(reservations.id, loose));
    const settled = await book("Pierre", PIERRE);
    await db.update(reservations).set({ contactKey: null, guestId: null }).where(eq(reservations.id, settled));
    await country("FR");

    await backfillGuests(db);

    const rows = new Map((await db.select().from(reservations).where(eq(reservations.venueId, venueId))).map((r) => [r.id, r]));
    expect(rows.get(loose)).toMatchObject({ guestId: null, contactKey: null });
    expect(rows.get(settled)).toMatchObject({ guestId: await card(PIERRE), contactKey: PIERRE });
  });
});

it("a booking linked to a guest and stored with another contact stays, without the link", async () => {
  await book("Ana", ANA);
  await book("Eva", EVA);
  await merge(EVA, ANA);
  const ana = await card(ANA);
  const evas = await book("Eva", TYPED);
  await unmergeGuest(db, venueId, await card(EVA), "test");
  await db.update(reservations).set({ guestId: ana }).where(eq(reservations.id, evas));

  expect(await erase(db, venueId, ana)).toMatchObject(counts(1, 1, 0, 0));
  const [row] = await db.select().from(reservations).where(eq(reservations.id, evas));
  expect(row).toMatchObject({ guestContact: TYPED, contactKey: EVA, guestId: null });
  expect(await db.select().from(guestAudit).where(eq(guestAudit.guestId, ana))).not.toEqual([]);
});

describe("two numbers with the same ending", () => {
  /** The venue never changed its country. Each person has a booking, a waitlist entry and a record. */
  it.each([
    ["US", "(212) 555-0123", "(415) 555-0123", "+12125550123", "+14155550123"],
    ["US", "+1 212 555 0123", "415-555-0123", "+12125550123", "+14155550123"],
    ["ES", TYPED, "+1 612 345 6789", EVA, "+16123456789"],
    ["ES", TYPED, "+1 361 234 5678", EVA, "+13612345678"],
    ["ES", "712 345 678", "+376 345 678", "+34712345678", "+376345678"],
    ["AR", "011 15-2345-6789", "0351 15-345-6789", "+5491123456789", "+5493513456789"],
    ["AR", "11 2345-6789", "+54 9 351 345 6789", "+541123456789", "+5493513456789"],
  ] as const)("are two people (%s: %s, %s)", async (now, anas, beas, ana, bea) => {
    for (const age of ["new", "old"]) {
      for (const given of ["record", "typed", "prefix"]) {
        counter += 1;
        venueId = `stored-contact-${counter}`;
        await db.insert(venues).values({ id: venueId, timezone: "Europe/Madrid", phoneCountry: now });
        await db.insert(services).values([{ venueId, name: "all", openStart: "00:00", openEnd: "23:59" }]);
        await db.insert(tables).values(["1", "2", "3"].map((id) => ({ id, venueId, name: `T${id}`, seats: 2 })));
        for (const [name, contact] of [["Ana", anas], ["Bea", beas]] as const) {
          await book(name, contact);
          await wait(name, contact);
        }
        if (age === "old") {
          await db.update(reservations).set({ contactKey: null }).where(eq(reservations.venueId, venueId));
          await db.update(waitlist).set({ contactKey: null }).where(eq(waitlist.venueId, venueId));
        }
        const asked = given === "record" ? await card(ana) : given === "typed" ? anas : ana;

        expect(await erase(db, venueId, asked), `${age}, ${given}`).toMatchObject(counts(1, 1, 1, 0));
        expect(await held()).toEqual({ bookings: ["Bea"], waitlist: ["Bea"], cards: [bea] });
      }
    }
  });
});

describe("an Argentine mobile", () => {
  it("is itself with the 15 and without its prefix", async () => {
    await country("AR");
    const old = await wait("Ana", "011 15-2345-6789");
    await db.update(waitlist).set({ contactKey: null }).where(eq(waitlist.id, old));
    await book("Ana", "+54 9 11 2345 6789");

    expect(await erase(db, venueId, "011 15 2345 6789")).toMatchObject(counts(1, 1, 1, 0));
  });

  it("stays and is counted when it was typed without the 9", async () => {
    await country("AR");
    await book("Ana", "011 15-2345-6789");
    await book("Ana", "11 2345-6789");

    expect(await erase(db, venueId, "+5491123456789")).toMatchObject(counts(1, 1, 0, 2));
  });

  it("is counted inside a longer text", async () => {
    await country("AR");
    await book("Ana", "011 15-2345-6789");
    await book("Ana", "Ana 011 15-2345-6789");
    await book("Bea", "Bea 0351 15-345-6789");

    expect(await erase(db, venueId, "+5491123456789")).toMatchObject(counts(1, 1, 0, 1));
  });
});

describe("what an erasure says it left", () => {
  const leftIds = async () =>
    (await db.select().from(guestAudit).where(eq(guestAudit.venueId, venueId))).flatMap((entry) => entry.leftIds ?? []);

  /** Eva and Pierre typed the same text in two countries. Returns Eva's record. */
  async function alike() {
    await book("Eva", TYPED);
    await country("FR");
    const booking = await book("Pierre", TYPED);
    const entry = await wait("Pierre", TYPED);
    await country("ES");
    return { eva: await card(EVA), booking, entry, record: await card(PIERRE) };
  }

  it("is where to look at each one, with no contact", async () => {
    const { eva, booking, entry, record } = await alike();
    // Half past midnight at the venue, still the day before in UTC.
    await db.update(waitlist).set({ createdAt: new Date("2026-12-26T23:30:00Z") }).where(eq(waitlist.id, entry));

    const answer = await erase(db, venueId, eva);

    expect(answer.possibleMatches).toEqual([
      { type: "guest", id: record, date: null },
      { type: "reservation", id: booking, date: "2027-11-12" },
      { type: "waitlist_entry", id: entry, date: "2026-12-27" },
    ]);
    expect(JSON.stringify(answer)).not.toContain("12345678");
  });

  it("goes from the history with the erasure of the other person, and never reaches an export", async () => {
    const { eva, booking, entry, record } = await alike();
    await erase(db, venueId, eva);
    expect((await leftIds()).sort()).toEqual([booking, entry, record].sort());
    const started = await startVenueExport(db, venueId, null, { log: () => undefined });
    if (!started.ok) throw new Error(started.code);
    let text = "";
    for await (const chunk of started.run.chunks) text += chunk;
    const history = JSON.parse(text).guestAudit.filter((entry: { action: string }) => entry.action === "erased");
    expect(history).toEqual([expect.objectContaining({ guestId: eva, action: "erased", reservationIds: null })]);
    for (const id of [booking, entry, record]) expect(JSON.stringify(history)).not.toContain(id);

    expect(await erase(db, venueId, PIERRE)).toMatchObject(counts(1, 1, 1, 0));

    expect(await leftIds()).toEqual([]);
    expect(await erase(db, venueId, eva)).toMatchObject(counts(0, 0, 0, 0));
  });

  it("is not counted again once it expired", async () => {
    const { eva, booking, entry, record } = await alike();
    await db.update(reservations).set({ guestId: null }).where(eq(reservations.id, booking));
    await erase(db, venueId, eva);
    await db.update(guests).set({ lastVisitAt: new Date("2020-01-01T00:00:00Z") }).where(eq(guests.id, record));

    await runRetention(db);

    expect((await db.select().from(guests).where(eq(guests.id, record)))[0]).toMatchObject({ phone: null });
    expect((await leftIds()).sort()).toEqual([booking, entry].sort());
    expect(await erase(db, venueId, eva)).toMatchObject(counts(0, 0, 0, 2));
  });

  it("is not counted again once it holds no contact, even before its id goes", async () => {
    const { eva, booking, entry, record } = await alike();
    await erase(db, venueId, eva);

    await db.update(guests).set({ phone: null }).where(eq(guests.id, record));
    expect(await erase(db, venueId, eva)).toMatchObject(counts(0, 0, 0, 2));
    await db.transaction(async (tx) => {
      const { events } = await eraseReservations(tx, venueId, [{ id: booking, version: 1 }], "retention");
      await appendEvents(tx, venueId, events);
    });
    expect(await erase(db, venueId, eva)).toMatchObject(counts(0, 0, 0, 1));
    await db.delete(waitlist).where(eq(waitlist.id, entry));
    expect(await erase(db, venueId, eva)).toMatchObject(counts(0, 0, 0, 0));
  });

  it("asks for no write on the history when nothing in it is over", async () => {
    const { eva } = await alike();
    await erase(db, venueId, eva);

    await db.transaction(async (reader) => {
      await reader.execute(sql`lock table guest_audit in share mode`);
      await db.transaction(async (tx) => {
        await tx.execute(sql`set local lock_timeout = '500ms'`);
        await forgetLeft(tx, venueId);
      });
    });
    expect(await leftIds()).toHaveLength(3);
  });

  it("shows the first hundred and counts them all", async () => {
    await book("Eva", TYPED);
    await db.insert(waitlist).values(
      Array.from({ length: 130 }, (_, n) => ({ id: `${venueId}-w${n}`, venueId, partySize: 2, guestName: "Eva", guestContact: "Eva 612345678", contactKey: "" })),
    );

    const answer = await erase(db, venueId, EVA);

    expect(answer.possibleMatchesKept).toBe(130);
    expect(answer.possibleMatches).toHaveLength(100);
  });
});

describe("a contact older than the length limit", () => {
  const LONG = `Ana, table by the window. ${"She calls on Fridays. ".repeat(20)}612 34 56 78`;

  it.each(["guestId", "unreadContact"] as const)("goes by its exact text, given as %s", async (field) => {
    const old = await wait("Ana", "hotel");
    await db.update(waitlist).set({ guestContact: LONG, contactKey: null }).where(eq(waitlist.id, old));
    const send = (text: string) => (field === "guestId" ? erase(db, venueId, text) : eraseUnread(text));

    expect(await send(`${LONG}.`)).toMatchObject(counts(0, 0, 0, 1));
    expect(await send(LONG)).toMatchObject(counts(0, 0, 1, 0));
  });
});

it("a dozen erasures at once leave the API its connections", async () => {
  await book("Eva", TYPED);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let locked = () => {};
  const ready = new Promise<void>((resolve) => (locked = resolve));
  // Whoever holds the booking makes every erasure wait inside its transaction.
  const holder = db.transaction(async (tx) => {
    await tx.select().from(reservations).where(eq(reservations.venueId, venueId)).for("update");
    locked();
    await held;
  });
  await ready;
  const erasures = Array.from({ length: 12 }, () => erase(db, venueId, EVA));
  await new Promise((resolve) => setTimeout(resolve, 300));

  const answered = await Promise.race([
    db.execute(sql`select 1`).then(() => true),
    new Promise((resolve) => setTimeout(resolve, 1000, false)),
  ]);

  release();
  await holder;
  const done = await Promise.all(erasures);
  expect(answered).toBe(true);
  expect(done.map((d) => d.erasedReservations).sort()).toEqual([...Array(11).fill(0), 1]);
});

it("long work on rows lets other work in", async () => {
  let others = 0;
  const beat = setInterval(() => (others += 1), 1);
  await eachInTurns(Array.from({ length: 60 }), () => {
    const until = performance.now() + 1;
    while (performance.now() < until);
  });
  clearInterval(beat);
  expect(others).toBeGreaterThan(3);
});
