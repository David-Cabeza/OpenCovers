import { and, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { guests, services, tables, venues } from "../src/db/schema";
import { mergeGuest } from "../src/lib/guests";
import { createReservation } from "../src/lib/reservations";
import { erase } from "../src/lib/venue";

// Erasure locks a merge family deepest first: the merged guests, then the root. A merge locked its two guests in id
// order, so a merge that names a merged guest and its root held the root while it waited for the merged guest, and an
// erasure held that merged guest while it waited for the root. Postgres aborts one of them with 40P01 after
// `deadlock_timeout`, an HTTP 500. The case pins the interleaving: ids root < b < c, both b and c merged into the
// root, a lock held from outside on c stops the erasure after it locked b, and the merge then takes the root.

const OWNER = "staff:owner";
const VENUE = "merge-chain-order";

async function seedVenue(venueId: string) {
  await db.insert(venues).values({ id: venueId, timezone: "Europe/Madrid" });
  await db.insert(services).values([{ venueId, name: "dinner", openStart: "00:00", openEnd: "23:59" }]);
  await db.insert(tables).values(
    ["1", "2", "3"].map((id) => ({ id, venueId, name: `T${id}`, seats: 2 })),
  );
}

async function family(venueId: string) {
  await seedVenue(venueId);
  for (const [n, tableId] of [["a", "1"], ["b", "2"], ["c", "3"]]) {
    const created = await createReservation(
      db,
      venueId,
      {
        date: "2026-11-12",
        time: "20:00",
        durationMinutes: 60,
        partySize: 2,
        tableIds: [tableId],
        guestName: n,
        guestContact: `${n}@example.com`,
        ownerPrincipal: OWNER,
      },
      `${venueId}-${n}`,
    );
    if (!created.ok) throw new Error(`create failed: ${created.code}`);
  }
  const ids = (await db.select({ id: guests.id }).from(guests).where(eq(guests.venueId, venueId))).map((g) => g.id).sort();
  const [root, b, c] = ids;
  for (const source of [b, c]) {
    const merged = await mergeGuest(db, venueId, source, root, `${venueId}-merge-${source}`, "test");
    if (!merged.ok) throw new Error(`merge failed: ${merged.code}`);
  }
  return { root, b, c };
}

async function waiting(): Promise<number> {
  const r = await db.execute(
    sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
  );
  return Number((r.rows[0] as { n: number }).n);
}

async function until(done: () => Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await done()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out waiting for the interleaving");
}

async function holdForUpdate(venueId: string, guestId: string) {
  let release!: () => void;
  const hold = new Promise<void>((r) => (release = r));
  let held!: () => void;
  const locked = new Promise<void>((r) => (held = r));
  const tx = db.transaction(async (t) => {
    await t.select().from(guests).where(and(eq(guests.venueId, venueId), eq(guests.id, guestId))).for("update");
    held();
    await hold;
  });
  await locked;
  return { release, done: tx };
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
});

describe("a merge naming a merged guest and its root, racing an erasure of the family", () => {
  it("settles both without a deadlock", async () => {
    const { root, b, c } = await family(VENUE);
    const hold = await holdForUpdate(VENUE, c);
    const before = await waiting();
    let erasureDone = false;
    const erasing = erase(db, VENUE, root).finally(() => (erasureDone = true));
    await until(async () => erasureDone || (await waiting()) > before);
    let mergeDone = false;
    const merging = mergeGuest(db, VENUE, b, root, `${VENUE}-again`, "test").finally(() => (mergeDone = true));
    await until(async () => erasureDone || mergeDone || (await waiting()) > before + 1);
    hold.release();
    await hold.done;
    const results = await Promise.allSettled([erasing, merging]);
    const failed = results.flatMap((r) =>
      r.status === "fulfilled" ? [] : [`${(r.reason as { cause?: { code?: string } }).cause?.code ?? "no sqlstate"}: ${String(r.reason)}`],
    );
    expect(failed).toEqual([]);
  });
});
