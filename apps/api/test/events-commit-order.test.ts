import { readdirSync, readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { events, reservations, services, tables, venues } from "../src/db/schema";
import { appendEvents } from "../src/lib/events";
import {
  cancelReservation,
  createReservation,
  getEvents,
  modifyReservation,
  setStatus,
} from "../src/lib/reservations";
import { runRetention } from "../src/lib/retention";
import { mintLink, reissueLink } from "../src/lib/self-service";
import { erase } from "../src/lib/venue";
import { addWaitlist, seatWaitlist } from "../src/lib/waitlist";
import {
  JITTER,
  PARK,
  dropParkTrigger,
  holdPark,
  installErasurePark,
  installParkTrigger,
  parked,
  settlesOrBlocks,
  waitUntil,
} from "./event-park";

// C11: a cursor reader never skips an event. A venue's numbers are handed out by its writers and a row is visible only at commit,
// so these tests hold a writer between its event insert and its commit and check that no later event of the same
// venue becomes visible first.

const YEAR_MS = 365 * 86_400_000;
const park = { channel: "api" as const, actor: PARK };
const jitter = { channel: "api" as const, actor: JITTER };

async function seedVenue(venueId: string, tableCount = 12, extra: Partial<typeof venues.$inferInsert> = {}) {
  await db.insert(venues).values({ enabled: true, id: venueId, timezone: "Europe/Madrid", ...extra });
  await db.insert(services).values([{ venueId, name: "all", openStart: "00:00", openEnd: "24:00" }]);
  await db
    .insert(tables)
    .values(Array.from({ length: tableCount }, (_, i) => ({ id: String(i + 1), venueId, name: `T${i + 1}`, seats: 4 })));
}

function day(n: number) {
  return new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10);
}

async function book(venueId: string, table: number, n: number, key: string, origin = jitter) {
  const res = await createReservation(
    db,
    venueId,
    { date: day(n), time: "20:00", durationMinutes: 120, partySize: 2, tableIds: [String(table)], origin },
    key,
  );
  if (!res.ok) throw new Error(`create failed: ${res.code}`);
  return res.id;
}

/** The venue's numbers, as the feed shows them (ADR-0044). */
async function allEventIds(venueId: string) {
  return (await db.select({ seq: events.seq }).from(events).where(eq(events.venueId, venueId)).orderBy(events.seq)).map(
    (e) => e.seq,
  );
}

/** A cursor reader of the pull feed: every page after the last id it saw. */
function reader(venueId: string) {
  const seen: number[] = [];
  let cursor = 0;
  return {
    seen,
    async poll() {
      for (;;) {
        const page = await getEvents(db, venueId, cursor, 50);
        for (const e of page) seen.push(e.id);
        if (page.length === 0) return;
        cursor = page[page.length - 1].id;
      }
    },
  };
}

const emptyDatabase = () =>
  db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, venue_sequences, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );

beforeAll(async () => {
  await migrateDb();
  await emptyDatabase();
  await installParkTrigger();
  await installErasurePark();
});

afterAll(async () => {
  await dropParkTrigger();
});

describe("pull feed under concurrent writers of one venue", () => {
  it("does not show a later event while an earlier one is still uncommitted", async () => {
    const venueId = "order-two";
    await seedVenue(venueId);
    const feed = reader(venueId);
    const hold = await holdPark();
    // T1 inserts its event, gets the lower id and waits before commit.
    const first = book(venueId, 1, 0, "two-1", park);
    await waitUntil(async () => (await parked()) === 1, "the first write to park");
    // T2 writes the same venue. Its event would take the next id.
    const second = book(venueId, 2, 0, "two-2", jitter);
    const secondFinished = await settlesOrBlocks(second, 1);
    await feed.poll();
    await hold.release();
    await Promise.all([first, second]);
    await feed.poll();

    expect(feed.seen).toEqual(await allEventIds(venueId));
    expect(feed.seen).toHaveLength(2);
    // The mechanism: the later write waits for the earlier commit instead of committing first.
    expect(secondFinished).toBe(false);
  });

  it("returns every event once, in id order, to a reader polling during the commits", async () => {
    const venueId = "order-many";
    const WRITERS = 8;
    const ROUNDS = 10;
    await seedVenue(venueId, WRITERS);
    const feed = reader(venueId);
    let writing = true;
    const polling = (async () => {
      while (writing) await feed.poll();
    })();
    await Promise.all(
      Array.from({ length: WRITERS }, async (_, w) => {
        for (let i = 0; i < ROUNDS; i++) {
          const id = await book(venueId, w + 1, i, `many-${w}-${i}`);
          const modified = await modifyReservation(db, venueId, id, { commentary: `round ${i}`, origin: jitter }, `many-m-${w}-${i}`);
          expect(modified.ok).toBe(true);
          const cancelled = await cancelReservation(db, venueId, id, `many-c-${w}-${i}`, jitter);
          expect(cancelled.ok).toBe(true);
        }
      }),
    );
    writing = false;
    await polling;
    await feed.poll();

    const written = await allEventIds(venueId);
    expect(written).toHaveLength(WRITERS * ROUNDS * 3);
    expect(feed.seen).toEqual(written);
  });

  it("orders a write nested in a waitlist seat by its outer commit", async () => {
    const venueId = "order-seat";
    await seedVenue(venueId, 2);
    const entry = await addWaitlist(db, venueId, { partySize: 2, guestName: "Ana" });
    if (!entry.ok) throw new Error("waitlist add failed");
    const feed = reader(venueId);
    const hold = await holdPark();
    const seat = seatWaitlist(db, venueId, entry.id, "seat-1", park);
    await waitUntil(async () => (await parked()) === 1, "the seat to park");
    const other = book(venueId, 2, 0, "seat-other", jitter);
    const otherFinished = await settlesOrBlocks(other, 1);
    await feed.poll();
    await hold.release();
    expect((await seat).ok).toBe(true);
    await other;
    await feed.poll();

    expect(feed.seen).toEqual(await allEventIds(venueId));
    expect(feed.seen).toHaveLength(2);
    // The mechanism: the later write waits for the earlier commit instead of committing first.
    expect(otherFinished).toBe(false);
  });
});

describe("the events lock under load", () => {
  it("lets both venues write while an erasure of one is half done", async () => {
    const busy = "pool-busy";
    const quiet = "pool-quiet";
    await seedVenue(busy, 12);
    await seedVenue(quiet, 1);
    for (const table of [1, 2]) {
      const seeded = await createReservation(
        db,
        busy,
        { date: day(0), time: "20:00", partySize: 2, tableIds: [String(table)], ownerPrincipal: "bulk" },
        `pool-erased-${table}`,
      );
      expect(seeded.ok).toBe(true);
    }
    const hold = await holdPark();
    const erasure = erase(db, busy, undefined, "bulk");
    let writes: Promise<unknown> | undefined;
    try {
      await waitUntil(async () => (await parked()) === 1, "the erasure to park");
      // More writers of the erasing venue than the pool has connections: if the erasure already held the events lock,
      // they would queue on it, keep every connection and leave none for the other venue.
      let written = false;
      writes = Promise.all([
        ...Array.from({ length: 12 }, (_, w) => book(busy, w + 1, 100, `pool-${w}`)),
        book(quiet, 1, 100, "quiet"),
      ]).then(() => (written = true));
      writes.catch(() => {});
      await waitUntil(async () => written, "both venues' writes to finish while the erasure is parked");
    } finally {
      await hold.release();
      await Promise.allSettled([erasure, writes]);
    }

    expect((await erasure).erasedReservations).toBe(2);
  });

  it("never deadlocks when every event writer races on one venue", async () => {
    const ROUNDS = 12;
    const failures: string[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      // Retention walks every venue in the database: with earlier rounds left in it, each round costs more than the
      // last and retention reaches this round's venue after the other writers are done, so the two never race.
      await emptyDatabase();
      const venueId = `deadlock-${round}`;
      await seedVenue(venueId, 3, { overbookingCeiling: 4, maxActivePerGuestPerDay: 3, retentionDays: 1 });
      const ana = "ana@example.com";
      const bea = "bea@example.com";
      // Days that are over: one of these writes seats a booking, which a day to come refuses (C156).
      const date = day(round - 100);
      const make = async (key: string, extra: Record<string, unknown>) => {
        const res = await createReservation(
          db,
          venueId,
          { date, time: "20:00", durationMinutes: 120, partySize: 2, ...extra },
          `${venueId}-${key}`,
        );
        if (!res.ok) throw new Error(`seed ${key} failed: ${res.code}`);
        return res.id;
      };
      const linked = await make("linked", { tableIds: ["1"], guestName: "Cara", guestContact: "cara@example.com" });
      const growing = await make("growing", { tableIds: ["2"], guestName: "Ana", guestContact: ana });
      const owned = await make("owned", { guestName: "Bea", guestContact: bea, ownerPrincipal: "p" });
      const seating = await make("seating", { tableIds: ["3"], time: "13:00", guestName: "Bea", guestContact: bea });
      const link = await db.transaction((tx) => mintLink(tx, venueId, linked, new Date(Date.now() + 20 * YEAR_MS)));
      const entry = await addWaitlist(db, venueId, { partySize: 2, guestName: "Ana", guestContact: ana });
      if (!entry.ok) throw new Error("waitlist add failed");

      const k = (name: string) => `${venueId}-${name}`;
      const results = await Promise.allSettled([
        createReservation(db, venueId, { date, time: "20:30", partySize: 2, guestName: "Ana", guestContact: ana }, k("auto-ana")),
        createReservation(db, venueId, { date, time: "20:30", partySize: 3, guestName: "Bea", guestContact: bea }, k("auto-bea")),
        modifyReservation(db, venueId, growing, { partySize: 4, tableIds: [] }, k("grow")),
        cancelReservation(db, venueId, linked, k("guest-cancel"), null, {
          linkId: link.token.split(".")[0],
          cutoffMinutes: -100_000_000,
        }),
        setStatus(db, venueId, seating, "seated", k("seat"), null),
        cancelReservation(db, venueId, seating, k("staff-cancel"), null),
        reissueLink(db, venueId, owned, k("reissue")),
        seatWaitlist(db, venueId, entry.id, k("wl-seat"), null),
        erase(db, venueId, ana),
        erase(db, venueId, undefined, "p"),
        runRetention(db, new Date(Date.now() + 10 * YEAR_MS)),
      ]);
      for (const r of results) if (r.status === "rejected") failures.push(describeFailure(r.reason));
    }
    expect(failures).toEqual([]);
  });
});

/** Drizzle's "Failed query" hides the Postgres error; its cause carries the SQLSTATE and, for a deadlock, both processes. */
function describeFailure(reason: unknown): string {
  const cause = (reason as { cause?: { code?: string; message?: string; detail?: string } } | null)?.cause;
  if (!cause?.code) return String(reason);
  return `${String(reason)}\n  SQLSTATE ${cause.code}: ${cause.message}${cause.detail ? `\n  ${cause.detail}` : ""}`;
}

describe("event writes", () => {
  it("go through the one helper that takes the events lock", () => {
    const dir = new URL("../src/lib/", import.meta.url);
    const writers = readdirSync(dir).filter(
      (f) => f.endsWith(".ts") && /\.insert\(\s*events\b|insert\s+into\s+events\b/i.test(readFileSync(new URL(f, dir), "utf8")),
    );
    expect(writers).toEqual(["events.ts"]);
  });

  it("are the only writer of a venue's events counter", () => {
    const root = new URL("../src/", import.meta.url);
    const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
    const writers = files.filter((f) =>
      /\.(insert|update|delete)\(\s*venueSequences\b|(insert\s+into|update|delete\s+from)\s+venue_sequences\b/i.test(
        readFileSync(new URL(f, root), "utf8"),
      ),
    );
    // Two counters, one writer each: the events helper and the membership audit helper (ADR-0044).
    expect(writers.sort()).toEqual(["lib/events.ts", "lib/membership-audit.ts"]);
    const counterOf = (f: string) =>
      [...readFileSync(new URL(f, root), "utf8").matchAll(/insert\s+into\s+venue_sequences[^']*'(\w+)'/gi)].map((m) => m[1]);
    expect(counterOf("lib/events.ts")).toEqual(["events"]);
    expect(counterOf("lib/membership-audit.ts")).toEqual(["audit"]);
  });
});

describe("a venue's numbers (ADR-0044)", () => {
  it("count only that venue's writes: two venues writing in turn each read 1 to n", async () => {
    await seedVenue("seq-a");
    await seedVenue("seq-b");
    for (let i = 0; i < 4; i++) {
      await book("seq-a", 1, 100 + i, `seq-a-${i}`);
      await book("seq-b", 1, 100 + i, `seq-b-${i}`);
    }
    await book("seq-a", 2, 100, "seq-a-last");
    for (const [venueId, n] of [["seq-a", 5], ["seq-b", 4]] as const) {
      const feed = reader(venueId);
      await feed.poll();
      expect(feed.seen).toEqual(Array.from({ length: n }, (_, i) => i + 1));
    }
  });

  it("numbers one call's rows in their order, and a rolled-back write gives its numbers back", async () => {
    await seedVenue("seq-c");
    const id = await book("seq-c", 1, 200, "seq-c-1");
    await expect(
      db.transaction(async (tx) => {
        await appendEvents(tx, "seq-c", [
          { type: "modified", reservationId: id, version: 2 },
          { type: "modified", reservationId: id, version: 3 },
        ]);
        throw new Error("roll back");
      }),
    ).rejects.toThrow("roll back");
    await db.transaction((tx) =>
      appendEvents(tx, "seq-c", [
        { type: "modified", reservationId: id, version: 2 },
        { type: "cancelled", reservationId: id, version: 3 },
      ]),
    );
    const page = await getEvents(db, "seq-c", 0, 10);
    expect(page.map((e) => [e.id, e.type, e.version])).toEqual([
      [1, "created", 1],
      [2, "modified", 2],
      [3, "cancelled", 3],
    ]);
  });
});
