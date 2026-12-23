import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { services, tables, venues } from "../src/db/schema";
import { createReservation, modifyReservation } from "../src/lib/reservations";

// The rest of this file is in test/contract/reservations.test.ts, which runs against a URL. These stay because what
// they assert is in no HTTP answer: `slotOrPartyChanged` and `replayed` decide whether a route sends an email.

async function seedVenue(venueId: string) {
  await db.insert(venues).values({ id: venueId, timezone: "Europe/Madrid" }).onConflictDoNothing();
  await db
    .insert(services)
    .values([
      { venueId, name: "lunch", openStart: "12:00", openEnd: "16:00" },
      { venueId, name: "dinner", openStart: "19:00", openEnd: "23:00" },
    ])
    .onConflictDoNothing();
  await db
    .insert(tables)
    .values([
      { id: "1", venueId, name: "T1", seats: 2 },
      { id: "2", venueId, name: "T2", seats: 4 },
      { id: "3", venueId, name: "T3", seats: 6 },
    ])
    .onConflictDoNothing();
}

const input = {
  date: "2026-11-12",
  time: "21:00",
  durationMinutes: 120,
  partySize: 2,
  tableIds: ["1"],
};

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE events, tombstones, idempotency_keys, table_allocations, reservations, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
});

describe("reservations", () => {
  it("replays a create with the same idempotency key", async () => {
    await seedVenue("replay");
    const first = await createReservation(db, "replay", input, "k1");
    const second = await createReservation(db, "replay", input, "k1");
    expect(second).toEqual({ ...first, replayed: true });
  });

  it("modifies and bumps the version", async () => {
    await seedVenue("modify");
    const created = await createReservation(db, "modify", input, "k1");
    if (!created.ok) throw new Error("create failed");
    const m1 = await modifyReservation(db, "modify", created.id, { partySize: 3 }, "k2");
    const m2 = await modifyReservation(db, "modify", created.id, { partySize: 4 }, "k3");
    expect(m1).toEqual({ ok: true, id: created.id, version: 2, slotOrPartyChanged: true });
    expect(m2).toEqual({ ok: true, id: created.id, version: 3, slotOrPartyChanged: true });
  });

  it("does not bump the version on a no-op modify", async () => {
    await seedVenue("modify-noop");
    const created = await createReservation(db, "modify-noop", input, "k1");
    if (!created.ok) throw new Error("create failed");
    const changed = await modifyReservation(db, "modify-noop", created.id, { partySize: 3 }, "k2");
    expect(changed).toEqual({ ok: true, id: created.id, version: 2, slotOrPartyChanged: true });
    const noop = await modifyReservation(db, "modify-noop", created.id, { partySize: 3 }, "k3");
    expect(noop).toEqual({ ok: true, id: created.id, version: 2 });
  });
});
