// ADR-0045 with BLOCKING=off (C136): erasure and retention seal nothing and erasure answers blockedUntil null, and
// rows sealed before the switch went off are still destroyed on their date (C132).
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.BLOCKING = "off";
});

import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { blockedData, reservations, services, tables, venues } from "../src/db/schema";
import { blocking, blockingFromEnv, seal } from "../src/lib/blocking";
import { createReservation, modifyReservation } from "../src/lib/reservations";
import { runRetention } from "../src/lib/retention";
import { erase } from "../src/lib/venue";

const VENUE = "blocking-off";

async function book(date: string, guestContact: string) {
  const res = await createReservation(
    db,
    VENUE,
    { date, time: "21:00", durationMinutes: 120, partySize: 2, tableIds: ["1"], guestName: "Olga", guestContact },
    `off-${guestContact}`,
  );
  if (!res.ok) throw new Error(`booking failed: ${res.code}`);
  return res.id;
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE blocked_data, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, services, tables, venues RESTART IDENTITY CASCADE`,
  );
  await db.insert(venues).values({ id: VENUE, timezone: "Europe/Madrid", retentionDays: 30 });
  await db.insert(services).values([{ venueId: VENUE, name: "all", openStart: "00:00", openEnd: "24:00" }]);
  await db.insert(tables).values([{ id: "1", venueId: VENUE, name: "T1", seats: 4 }]);
});

describe("BLOCKING=off", () => {
  it("is read when the API starts", () => {
    expect(blocking).toEqual({ on: false, why: "off" });
  });

  it("erases without sealing and answers blockedUntil null", async () => {
    const id = await book("2026-11-12", "olga@example.com");
    const result = await erase(db, VENUE, "olga@example.com", undefined, "admin");
    expect(result).toEqual({
      erasedReservations: 1,
      erasedGuests: 1,
      erasedWaitlistEntries: 0,
      blocklistEntriesKept: 0,
      possibleMatchesKept: 0,
      possibleMatches: [],
      blockedUntil: null,
    });
    const [row] = await db.select().from(reservations).where(eq(reservations.id, id));
    expect(row).toMatchObject({ guestName: "", guestContact: "", erased: true });
    expect(await db.select().from(blockedData)).toEqual([]);
  });

  it("expires without sealing, and still destroys what was sealed before the switch went off", async () => {
    const sealedBefore = await db.transaction((tx) =>
      seal(tx, { venueId: VENUE, subjectKind: "guest", reason: "retention" }, [{ subjectId: "g-before", values: {} }], blockingFromEnv({})),
    );
    expect(sealedBefore).toBeInstanceOf(Date);
    const id = await book("2024-01-10", "pere@example.com");
    expect((await runRetention(db, new Date())).failures).toEqual([]);
    const [row] = await db.select().from(reservations).where(eq(reservations.id, id));
    expect(row.erased).toBe(true);
    expect((await db.select().from(blockedData)).map((r) => r.subjectId)).toEqual(["g-before"]);

    await runRetention(db, new Date((sealedBefore as Date).getTime() + 60_000));
    expect(await db.select().from(blockedData)).toEqual([]);
  });

  it("changes the note and dietary and seals nothing (C131)", async () => {
    const id = await book("2026-12-20", "olga-rect@example.com");
    const dietary = { allergens: ["peanuts" as const], diets: [], note: "anafilaxia" };
    for (const [n, input] of [{ commentary: "one" }, { commentary: "two" }, { dietary }, { dietary: null }, { commentary: "" }].entries()) {
      const res = await modifyReservation(db, VENUE, id, input, `off-rect-${n}`);
      expect(JSON.stringify(res)).toContain("\"ok\":true");
    }
    expect(await db.select().from(blockedData)).toEqual([]);
  });
});
