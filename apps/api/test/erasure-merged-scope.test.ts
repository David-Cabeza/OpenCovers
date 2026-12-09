import { and, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { guests, reservations, services, tables, venues } from "../src/db/schema";
import { mergeGuest } from "../src/lib/guests";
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
