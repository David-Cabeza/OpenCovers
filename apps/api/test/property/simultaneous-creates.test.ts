// Property 6 (plan 4.5): N simultaneous creates against N free tables all succeed, each on its own table; N
// simultaneous creates for one table give exactly one winner, the rest get slot_taken (named table) or
// no_suitable_table (auto-assign on a full venue), and nobody gets a 5xx or venue_busy.
//
// Kills B082 (concurrent auto-assign picked the same tables, the loser got slot_taken with tables free), B153 (two
// simultaneous table claims deadlocked: 500 40P01 instead of slot_taken) and B156 (a booking committed past a ceiling
// that had just been lowered; here the ceiling stays at its default, so only the no-overbooking half is covered).
//
// Pool: the API's pool holds DATABASE_POOL_MAX connections, 10 by default and 4 at least (src/demo/settings.ts). One
// request holds one connection for its whole transaction, so N parallel creates need N <= 10; the property uses at most
// MAX_PARALLEL = 6, which leaves connections for the invariants sweep and the test's own reads. The limit that matters
// in practice is the venue's planner lock (lock_timeout 5 s), which 6 short writers never come near.
import fc from "fast-check";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, it } from "vitest";
import app from "../../src/app";
import { db } from "../../src/db/client";
import { migrateDb } from "../../src/db/migrate";
import { reservations, services, tableAllocations, tables, venues } from "../../src/db/schema";
import { addKey } from "../../src/lib/api-keys";
import { addDays, localDateTime } from "../../src/lib/time";
import { check } from "./config";

// One venue per run, so a run does not pay for a TRUNCATE (about a second); the file clears once per test.
let runs = 0;
let VENUE = "prop-sim-0";
let KEY = "prop-sim-admin-0";
const MAX_PARALLEL = 6;
const CLEAR = sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`;

const clear = () => db.execute(CLEAR);

beforeAll(async () => {
  await migrateDb();
  await clear();
});
afterEach(clear);
afterAll(clear);

type Outcome = { status: number; code?: string };

/** A fresh venue with `tableCount` four-seat tables; returns the booking date. */
async function seed(tableCount: number) {
  VENUE = `prop-sim-${++runs}`;
  KEY = `prop-sim-admin-${runs}`;
  await db.insert(venues).values({ enabled: true, id: VENUE, timezone: "Europe/Madrid" });
  await db.insert(services).values({ venueId: VENUE, name: "dinner", openStart: "19:00", openEnd: "23:00" });
  await db.insert(tables).values(Array.from({ length: tableCount }, (_, i) => ({ id: `t${i}`, venueId: VENUE, name: `T${i}`, seats: 4 })));
  await addKey(db, KEY, "prop-sim", [VENUE], "admin");
  return addDays(localDateTime(new Date(), "Europe/Madrid").date, 5);
}

function create(date: string, n: number, named?: string): Promise<Outcome> {
  return app
    .request(`/v1/venues/${VENUE}/reservations`, {
      method: "POST",
      headers: { apikey: KEY, "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ date, time: "20:00", partySize: 2, guest: { name: `Guest ${n}` }, ...(named ? { tables: [named] } : {}) }),
    })
    .then(async (res) => ({ status: res.status, code: (await res.json()).code }));
}

function noTrouble(results: Outcome[]) {
  const bad = results.filter((r) => r.status >= 500 || r.code === "venue_busy");
  if (bad.length) throw new Error(`5xx or venue_busy: ${JSON.stringify(bad)}`);
}

/** What must hold whatever the winners were: no 5xx, no busy, the expected winners, one allocation each on distinct tables. */
async function settle(results: Outcome[], wins: number, lossCodes: string[]) {
  noTrouble(results);
  const won = results.filter((r) => r.status === 200);
  if (won.length !== wins) throw new Error(`expected ${wins} winners, got ${won.length}: ${JSON.stringify(results)}`);
  for (const r of results.filter((r) => r.status !== 200)) {
    if (r.status !== 409 || !lossCodes.includes(r.code ?? "")) throw new Error(`a loser did not get ${lossCodes.join(" or ")}: ${JSON.stringify(results)}`);
  }
  const held = await db.select().from(tableAllocations).where(eq(tableAllocations.venueId, VENUE));
  if (held.length !== wins || new Set(held.map((a) => a.tableId)).size !== wins) {
    throw new Error(`allocations are not one per winner on distinct tables: ${JSON.stringify(held.map((a) => a.tableId))}`);
  }
  const rows = await db.select().from(reservations).where(eq(reservations.venueId, VENUE));
  if (rows.length !== wins) throw new Error(`${rows.length} reservation rows for ${wins} winners`);
  return true;
}

const count = fc.integer({ min: 2, max: MAX_PARALLEL });

describe("property 6: simultaneous creates", () => {
  it("N creates with N free tables all win, on distinct tables, named or auto-assigned", async () => {
    await check(
      fc.asyncProperty(count, fc.boolean(), async (n, named) => {
        const date = await seed(n);
        const results = await Promise.all(Array.from({ length: n }, (_, i) => create(date, i, named ? `t${i}` : undefined)));
        return settle(results, n, []);
      }),
      10,
    );
  });

  it("N creates for one table: exactly one wins and the rest get slot_taken", async () => {
    await check(
      fc.asyncProperty(count, async (n) => {
        const date = await seed(n);
        const results = await Promise.all(Array.from({ length: n }, (_, i) => create(date, i, "t0")));
        return settle(results, 1, ["slot_taken"]);
      }),
      10,
    );
  });

  it("N auto-assigned creates for fewer tables: exactly as many win as there are tables", async () => {
    await check(
      fc.asyncProperty(count, fc.integer({ min: 1, max: MAX_PARALLEL - 1 }), async (n, m) => {
        const tableCount = Math.min(m, n - 1);
        const date = await seed(tableCount);
        const results = await Promise.all(Array.from({ length: n }, (_, i) => create(date, i)));
        return settle(results, tableCount, ["no_suitable_table"]);
      }),
      10,
    );
  });

  it("named and auto-assigned creates for the last free table: one wins", async () => {
    await check(
      fc.asyncProperty(count, async (n) => {
        const date = await seed(1);
        const results = await Promise.all(Array.from({ length: n }, (_, i) => create(date, i, i % 2 === 0 ? "t0" : undefined)));
        return settle(results, 1, ["slot_taken", "no_suitable_table"]);
      }),
      10,
    );
  });
});
