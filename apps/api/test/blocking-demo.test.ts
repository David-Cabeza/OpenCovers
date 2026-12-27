// ADR-0045 in the hosted demo (C134): with DEMO_MODE=1 erasure, retention and a blocklist removal seal nothing,
// whatever BLOCKING says, and erasure answers blockedUntil null.
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DEMO_MODE = "1";
  process.env.BLOCKING = "on";
});

import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { blockedData, guestBlocklist, reservations, services, tables, venues } from "../src/db/schema";
import { blocking } from "../src/lib/blocking";
import { addToBlocklist, blocklistKeys, removeFromBlocklist } from "../src/lib/blocklist";
import { createReservation, modifyReservation } from "../src/lib/reservations";
import { runRetention } from "../src/lib/retention";
import { erase } from "../src/lib/venue";
import { addWaitlist } from "../src/lib/waitlist";

const VENUE = "blocking-demo";

async function book(date: string, guestContact: string) {
  const res = await createReservation(
    db,
    VENUE,
    { date, time: "21:00", durationMinutes: 120, partySize: 2, tableIds: ["1"], guestName: "Dana", guestContact, commentary: "x" },
    `demo-${guestContact}`,
  );
  if (!res.ok) throw new Error(`booking failed: ${res.code}`);
  return res.id;
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE blocked_data, guest_blocklist, membership_audit, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, services, tables, venues RESTART IDENTITY CASCADE`,
  );
  await db.insert(venues).values({ id: VENUE, timezone: "Europe/Madrid", retentionDays: 30 });
  await db.insert(services).values([{ venueId: VENUE, name: "all", openStart: "00:00", openEnd: "24:00" }]);
  await db.insert(tables).values([{ id: "1", venueId: VENUE, name: "T1", seats: 4 }]);
});

describe("the demo seals nothing (C134)", () => {
  it("turns blocking off, though BLOCKING says on", () => {
    expect(blocking).toEqual({ on: false, why: "demo" });
  });

  it("erases, expires and removes a blocklist entry with no sealed row, and erasure answers blockedUntil null", async () => {
    const id = await book("2026-11-12", "dana@example.com");
    const added = await addWaitlist(db, VENUE, { partySize: 2, guestName: "Dana", guestContact: "dana@example.com" });
    expect(added.ok).toBe(true);
    const result = await erase(db, VENUE, "dana@example.com", undefined, "admin");
    expect(result).toEqual({
      erasedReservations: 1,
      erasedGuests: 1,
      erasedWaitlistEntries: 1,
      blocklistEntriesKept: 0,
      possibleMatchesKept: 0,
      possibleMatches: [],
      blockedUntil: null,
    });
    expect((await db.select().from(reservations).where(eq(reservations.id, id)))[0].erased).toBe(true);

    const old = await book("2024-01-10", "eli@example.com");
    expect((await runRetention(db, new Date())).failures).toEqual([]);
    expect((await db.select().from(reservations).where(eq(reservations.id, old)))[0].erased).toBe(true);

    const entry = await addToBlocklist(db, blocklistKeys, VENUE, "admin-user", { contact: "fer@example.com" }, null);
    if (!entry.ok) throw new Error("blocklist add failed");
    const [row] = await db.select().from(guestBlocklist).where(eq(guestBlocklist.venueId, VENUE));
    expect((await removeFromBlocklist(db, blocklistKeys, VENUE, "admin-user", row.id)).ok).toBe(true);

    expect(await db.select().from(blockedData)).toEqual([]);
  });

  it("changes the note and dietary and seals nothing (C131)", async () => {
    const id = await book("2026-12-20", "dana-rect@example.com");
    const dietary = { allergens: ["peanuts" as const], diets: [], note: "anafilaxia" };
    for (const [n, input] of [{ commentary: "one" }, { commentary: "two" }, { dietary }, { dietary: null }, { commentary: "" }].entries()) {
      const res = await modifyReservation(db, VENUE, id, input, `demo-rect-${n}`);
      expect(JSON.stringify(res)).toContain("\"ok\":true");
    }
    expect(await db.select().from(blockedData)).toEqual([]);
  });
});
