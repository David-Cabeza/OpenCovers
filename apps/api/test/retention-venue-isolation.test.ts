import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { guests, services, tables, venues } from "../src/db/schema";
import { createReservation } from "../src/lib/reservations";
import { runRetention } from "../src/lib/retention";
import { drainRetentionFailures } from "./retention-failures";

const NOW = new Date("2026-11-13T12:00:00Z");
// Venue ids sort in this order, which is the order the run scans them in.
const BROKEN = "iso-a-broken";
const LATER = "iso-b-later";
let keyCounter = 0;

async function seedVenue(venueId: string) {
  await db.insert(venues).values({ id: venueId, timezone: "Europe/Madrid" });
  await db.insert(services).values([{ venueId, name: "all", openStart: "00:00", openEnd: "24:00" }]);
  await db.insert(tables).values([{ id: "1", venueId, name: "T1", seats: 4 }]);
}

async function bookOld(venueId: string, guestName: string, guestContact: string) {
  const res = await createReservation(
    db,
    venueId,
    {
      date: "2024-01-10",
      time: "21:00",
      durationMinutes: 120,
      partySize: 2,
      tableIds: ["1"],
      guestName,
      guestContact,
      consent: "granted",
    },
    `iso-${++keyCounter}`,
  );
  if (!res.ok) throw new Error(`booking failed: ${res.code}`);
}

async function guestNames(venueId: string) {
  return (await db.select({ name: guests.name }).from(guests).where(eq(guests.venueId, venueId))).map((g) => g.name);
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
  // The broken venue is created first so that it is scanned first.
  await seedVenue(BROKEN);
  await seedVenue(LATER);
  await bookOld(BROKEN, "Ana", "ana@example.com");
  await bookOld(LATER, "Bea", "bea@example.com");
  // Every guest update of the broken venue fails, so its guest step throws on every run.
  await db.execute(sql`
    CREATE OR REPLACE FUNCTION iso_refuse_guest_update() RETURNS trigger AS $$
    BEGIN
      IF OLD.venue_id = 'iso-a-broken' THEN RAISE EXCEPTION 'iso: refused'; END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`);
  await db.execute(sql`
    CREATE TRIGGER iso_refuse_guest_update BEFORE UPDATE ON guests
    FOR EACH ROW EXECUTE FUNCTION iso_refuse_guest_update()`);
});

afterAll(async () => {
  await db.execute(sql`DROP TRIGGER IF EXISTS iso_refuse_guest_update ON guests`);
  await db.execute(sql`DROP FUNCTION IF EXISTS iso_refuse_guest_update()`);
});

describe("retention venue isolation", () => {
  it("expires the venues scanned after one whose step always fails, on every run", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (let run = 0; run < 2; run++) {
        const result = await runRetention(db, NOW);
        expect(await guestNames(LATER)).toEqual([""]);
        expect(await guestNames(BROKEN)).toEqual(["Ana"]);
        expect(result).toMatchObject({ failures: [{ venueId: BROKEN, step: "guests" }] });
        expect(drainRetentionFailures()).toEqual(result.failures);
      }
      // The log names the venue and the step, and no guest value.
      const logged = JSON.stringify(errors.mock.calls);
      expect(logged).toContain(BROKEN);
      expect(logged).not.toContain("Ana");
      expect(logged).not.toContain("ana@example.com");
    } finally {
      errors.mockRestore();
    }
  });

  it("retries the failed venue on the next run once its fault is gone", async () => {
    await db.execute(sql`DROP TRIGGER IF EXISTS iso_refuse_guest_update ON guests`);
    expect(await runRetention(db, NOW)).toMatchObject({ failures: [] });
    expect(await guestNames(BROKEN)).toEqual([""]);
  });
});
