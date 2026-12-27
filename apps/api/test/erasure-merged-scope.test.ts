import { and, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { guests, reservations, services, tables, venues } from "../src/db/schema";
import { mergeGuest, unmergeGuest } from "../src/lib/guests";
import { createReservation } from "../src/lib/reservations";
import { erase } from "../src/lib/venue";

const EVA = "eva@example.com";
const ANA = "ana@example.com";

async function seedVenue(venueId: string) {
  await db.insert(venues).values({ id: venueId, timezone: "Europe/Madrid" });
  await db.insert(services).values([{ venueId, name: "dinner", openStart: "00:00", openEnd: "23:59" }]);
  await db.insert(tables).values(["1", "2", "3"].map((id) => ({ id, venueId, name: `T${id}`, seats: 2 })));
}

async function book(venueId: string, contact: string, name: string, tableId: string, time: string) {
  const created = await createReservation(
    db,
    venueId,
    { date: "2026-11-12", time, durationMinutes: 60, partySize: 2, tableIds: [tableId], guestName: name, guestContact: contact },
    `${venueId}-${contact}-${tableId}-${time}`,
  );
  if (!created.ok) throw new Error(`create failed: ${created.code}`);
  return created.id;
}

async function guestId(venueId: string, email: string): Promise<string> {
  const [row] = await db.select().from(guests).where(and(eq(guests.venueId, venueId), eq(guests.email, email)));
  return row.id;
}

async function erasedFlags(ids: string[]): Promise<boolean[]> {
  const rows = await db.select().from(reservations);
  return ids.map((id) => rows.find((r) => r.id === id)?.erased ?? false);
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
});

describe("erasure of a merged guest", () => {
  it("also blanks bookings made with its contact after the merge, which link to the merge target", async () => {
    const venueId = "merge-scope";
    await seedVenue(venueId);
    const evaBefore = await book(venueId, EVA, "Eva", "1", "12:00");
    const anaOwn = await book(venueId, ANA, "Ana", "2", "13:00");
    const eva = await guestId(venueId, EVA);
    const ana = await guestId(venueId, ANA);
    expect((await mergeGuest(db, venueId, eva, ana, "merge-scope-k", "test")).ok).toBe(true);
    const evaAfter = await book(venueId, EVA, "Eva", "3", "14:00");
    const [linked] = await db.select().from(reservations).where(eq(reservations.id, evaAfter));
    expect(linked.guestId).toBe(ana);

    const res = await erase(db, venueId, eva);

    expect(res.erasedReservations).toBe(2);
    expect(await erasedFlags([evaBefore, evaAfter, anaOwn])).toEqual([true, true, false]);
    const [kept] = await db.select().from(reservations).where(eq(reservations.id, anaOwn));
    expect(kept.guestContact).toBe(ANA);
    expect(kept.guestId).toBe(ana);
    const left = await db
      .select()
      .from(reservations)
      .where(and(eq(reservations.venueId, venueId), eq(reservations.guestContact, EVA)));
    expect(left).toEqual([]);
  });

  it("matches the contact however it was typed", async () => {
    const venueId = "merge-scope-raw";
    await seedVenue(venueId);
    await book(venueId, EVA, "Eva", "1", "12:00");
    await book(venueId, ANA, "Ana", "2", "13:00");
    const eva = await guestId(venueId, EVA);
    const ana = await guestId(venueId, ANA);
    await mergeGuest(db, venueId, eva, ana, "merge-scope-raw-k", "test");
    const later = await book(venueId, "Eva@Example.com", "Eva", "3", "14:00");

    await erase(db, venueId, eva);

    expect(await erasedFlags([later])).toEqual([true]);
  });
});

describe("an unmerge of a guest that others were merged into", () => {
  it("takes back a booking made meanwhile with the contact of one of them", async () => {
    const venueId = "unmerge-chain";
    await seedVenue(venueId);
    const LUIS = "luis@example.com";
    await book(venueId, EVA, "Eva", "1", "12:00");
    await book(venueId, LUIS, "Luis", "2", "12:00");
    const anaOwn = await book(venueId, ANA, "Ana", "3", "12:00");
    const [eva, luis, ana] = [await guestId(venueId, EVA), await guestId(venueId, LUIS), await guestId(venueId, ANA)];
    expect((await mergeGuest(db, venueId, eva, luis, "unmerge-chain-1", "test")).ok).toBe(true);
    expect((await mergeGuest(db, venueId, luis, ana, "unmerge-chain-2", "test")).ok).toBe(true);
    const later = await book(venueId, EVA, "Eva", "1", "14:00");
    const holder = async (id: string) => (await db.select().from(reservations).where(eq(reservations.id, id)))[0].guestId;
    expect(await holder(later)).toBe(ana);

    expect((await unmergeGuest(db, venueId, luis, "test")).ok).toBe(true);
    expect([await holder(later), await holder(anaOwn)]).toEqual([luis, ana]);

    expect((await unmergeGuest(db, venueId, eva, "test")).ok).toBe(true);
    expect(await holder(later)).toBe(eva);
  });
});

describe("erasure of a guest after an unmerge", () => {
  async function inClear(venueId: string, values: string[]) {
    const text = JSON.stringify(await db.select().from(reservations).where(eq(reservations.venueId, venueId)));
    return values.filter((v) => text.includes(v));
  }

  // Found by the nightly erased-value property (seed 504758816): book A, book B, merge B into A, book with B's contact
  // (it links to A), unmerge B, erase B. The booking made while merged kept B's name and contact in clear.
  it("blanks the booking made with its contact while it was merged", async () => {
    const venueId = "unmerge-scope";
    await seedVenue(venueId);
    const anaOwn = await book(venueId, ANA, "Ana", "1", "12:00");
    const evaBefore = await book(venueId, EVA, "Eva", "2", "12:00");
    const eva = await guestId(venueId, EVA);
    const ana = await guestId(venueId, ANA);
    expect((await mergeGuest(db, venueId, eva, ana, "unmerge-scope-k", "test")).ok).toBe(true);
    const evaWhileMerged = await book(venueId, EVA, "Eva Second", "3", "12:00");
    expect((await unmergeGuest(db, venueId, eva, "test")).ok).toBe(true);

    const res = await erase(db, venueId, eva);

    expect(res.erasedReservations).toBe(2);
    expect(await erasedFlags([evaBefore, evaWhileMerged, anaOwn])).toEqual([true, true, false]);
    expect(await inClear(venueId, [EVA, "Eva Second"])).toEqual([]);
    const [kept] = await db.select().from(reservations).where(eq(reservations.id, anaOwn));
    expect([kept.guestId, kept.guestContact, kept.guestName]).toEqual([ana, ANA, "Ana"]);
  });

  it("matches a phone typed in another format", async () => {
    const venueId = "unmerge-scope-phone";
    await seedVenue(venueId);
    const anaOwn = await book(venueId, ANA, "Ana", "1", "12:00");
    await book(venueId, "+34 600 123 456", "Eva", "2", "12:00");
    const [evaRow] = await db
      .select()
      .from(guests)
      .where(and(eq(guests.venueId, venueId), eq(guests.phone, "+34600123456")));
    await mergeGuest(db, venueId, evaRow.id, await guestId(venueId, ANA), "unmerge-scope-phone-k", "test");
    const later = await book(venueId, "600-12-34-56", "Eva", "3", "12:00");
    await unmergeGuest(db, venueId, evaRow.id, "test");

    await erase(db, venueId, evaRow.id);

    expect(await erasedFlags([later, anaOwn])).toEqual([true, false]);
    expect(await inClear(venueId, ["600-12-34-56", "+34 600 123 456"])).toEqual([]);
  });

  it("matches when the erasure names a contact spelled otherwise", async () => {
    const venueId = "unmerge-scope-contact";
    await seedVenue(venueId);
    const anaOwn = await book(venueId, ANA, "Ana", "1", "12:00");
    await book(venueId, EVA, "Eva", "2", "12:00");
    const eva = await guestId(venueId, EVA);
    await mergeGuest(db, venueId, eva, await guestId(venueId, ANA), "unmerge-scope-contact-k", "test");
    const later = await book(venueId, "Eva@Example.com", "Eva", "3", "12:00");
    await unmergeGuest(db, venueId, eva, "test");

    const res = await erase(db, venueId, " EVA@example.COM");

    expect(res.erasedReservations).toBe(2);
    expect(await erasedFlags([later, anaOwn])).toEqual([true, false]);
  });

  // An unmerge made before unmerge moved such bookings back left them on the former target, as this update does.
  it("blanks a booking with its contact that still links to the former target", async () => {
    const venueId = "unmerge-scope-legacy";
    await seedVenue(venueId);
    const anaOwn = await book(venueId, ANA, "Ana", "1", "12:00");
    await book(venueId, EVA, "Eva", "2", "12:00");
    const eva = await guestId(venueId, EVA);
    const ana = await guestId(venueId, ANA);
    await mergeGuest(db, venueId, eva, ana, "unmerge-scope-legacy-k", "test");
    const later = await book(venueId, "Eva@example.com", "Eva", "3", "12:00");
    await unmergeGuest(db, venueId, eva, "test");
    await db.update(reservations).set({ guestId: ana }).where(eq(reservations.id, later));

    await erase(db, venueId, eva);

    expect(await erasedFlags([later, anaOwn])).toEqual([true, false]);
    expect(await inClear(venueId, ["Eva@example.com"])).toEqual([]);
    const [kept] = await db.select().from(reservations).where(eq(reservations.id, anaOwn));
    expect(kept.guestId).toBe(ana);
    expect(await db.select().from(guests).where(eq(guests.id, ana))).toHaveLength(1);
  });
});
