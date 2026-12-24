// The reads that answer with a few rows must not walk a venue's history to find them. Each case runs the read, explains
// the statements it sent and counts the rows every scan touched, those it threw away included.
// The explain runs with sequential scans off. On small or unanalyzed tables the planner prefers them even where an
// index exists, and the question here is whether an index reaches the rows, not what the planner costs lowest.
import pg from "pg";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { getGuest } from "../src/lib/guests";
import { getReservationTrace } from "../src/lib/reservation-trace";
import { createReservation, getAvailability, listByPrincipal, modifyReservation } from "../src/lib/reservations";

const VENUE = "history";
const HISTORY = 2000;
const MOST_ROWS_TOUCHED = 100;
const NEXT = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);

/** Past bookings nobody closed, so each still holds its table, its guest, an event and a key. */
async function seed() {
  // Files that ran before in this database leave rows and statistics behind.
  await db.execute(sql`truncate venues, idempotency_keys cascade`);
  await db.execute(sql`insert into venues (id, name, timezone, enabled, overbooking_ceiling)
    values (${VENUE}, 'History', 'UTC', true, 10)`);
  await db.execute(sql`insert into services (venue_id, name, open_start, open_end) values (${VENUE}, 'dinner', '19:00', '23:00')`);
  await db.execute(sql`insert into tables (id, venue_id, name, seats)
    select t::text, ${VENUE}, 'T' || t, 4 from generate_series(1, 8) t`);
  await db.execute(sql`insert into guests (id, venue_id, name, last_visit_at)
    select 'g' || n, ${VENUE}, 'Guest ' || n, now() from generate_series(1, ${sql.raw(String(HISTORY))}) n`);
  await db.execute(sql`insert into guests (id, venue_id, name, merged_into, last_visit_at)
    values ('absorbed', ${VENUE}, 'Twin', 'g1', now())`);
  await db.execute(sql`insert into reservations
      (id, venue_id, date, service, starts_at, ends_at, party_size, status, owner_principal, guest_id)
    select 'r' || n, ${VENUE}, day, 'dinner', (day + time '20:00') at time zone 'UTC', (day + time '22:00') at time zone 'UTC',
      2, 'booked', case when n <= 3 then 'key-mcp' else 'widget' end, 'g' || n
    from generate_series(1, ${sql.raw(String(HISTORY))}) n, lateral (select current_date - 2 - (n - 1) / 8 as day) d`);
  await db.execute(sql`insert into table_allocations (reservation_id, venue_id, table_id, starts_at, ends_at)
    select id, venue_id, ((substr(id, 2)::int - 1) % 8 + 1)::text, starts_at, ends_at from reservations`);
  await db.execute(sql`insert into events (venue_id, seq, type, reservation_id, version)
    select ${VENUE}, n, 'created', 'r' || n, 1 from generate_series(1, ${sql.raw(String(HISTORY))}) n order by n`);
  await db.execute(sql`insert into venue_sequences (venue_id, name, last_value) values (${VENUE}, 'events', ${HISTORY})`);
  await db.execute(sql`insert into idempotency_keys (key, venue_id, reservation_id, kind, version)
    select 'k' || n, ${VENUE}, 'r' || n, 'create', 1 from generate_series(1, ${sql.raw(String(HISTORY))}) n`);
  await db.execute(sql`analyze`);
}

interface PlanNode {
  "Relation Name"?: string;
  "Index Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  "Rows Removed by Index Recheck"?: number;
  "Rows Removed by Join Filter"?: number;
  Plans?: PlanNode[];
}

const HISTORY_TABLES = /from "(reservations|table_allocations|events|idempotency_keys|guests)"/;

// Every statement passes here, pooled or in a transaction. The lock-order observer replaces `query` on each connection.
const submitted = pg.Query.prototype as unknown as { submit: (this: { text: string; values?: unknown[] }, c: unknown) => unknown };

async function scansOf<T>(read: () => Promise<T>) {
  const original = submitted.submit;
  const sent: { from: string; text: string; values?: unknown[] }[] = [];
  submitted.submit = function (connection) {
    const from = HISTORY_TABLES.exec(this.text)?.[1];
    if (from && this.text.startsWith("select")) sent.push({ from, text: this.text, values: this.values });
    return original.call(this, connection);
  };
  let answer: T;
  try {
    answer = await read();
  } finally {
    submitted.submit = original;
  }

  const scans: { from: string; scan: string; touched: number }[] = [];
  const walk = (from: string, node: PlanNode) => {
    const scan = node["Index Name"] ?? node["Relation Name"];
    const rows =
      node["Actual Rows"] +
      (node["Rows Removed by Filter"] ?? 0) +
      (node["Rows Removed by Index Recheck"] ?? 0) +
      (node["Rows Removed by Join Filter"] ?? 0);
    if (scan) scans.push({ from, scan, touched: rows * node["Actual Loops"] });
    for (const child of node.Plans ?? []) walk(from, child);
  };
  const client = await db.$client.connect();
  try {
    await client.query("set enable_seqscan = off");
    for (const { from, text, values } of sent) {
      const { rows } = await client.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${text}`, values);
      walk(from, rows[0]["QUERY PLAN"][0].Plan);
    }
  } finally {
    // Closed, not returned: no other statement may run with the setting.
    client.release(true);
  }
  return {
    answer,
    read: [...new Set(sent.map((s) => s.from))].sort(),
    walked: scans.filter((s) => s.touched > MOST_ROWS_TOUCHED),
  };
}

beforeAll(async () => {
  await migrateDb();
  await seed();
});

describe("reads over a long history", () => {
  it("lists a principal's reservations", async () => {
    const { answer, read, walked } = await scansOf(() => listByPrincipal(db, VENUE, "key-mcp"));
    expect(answer.map((r) => r.id).sort()).toEqual(["r1", "r2", "r3"]);
    expect(read).toEqual(["reservations", "table_allocations"]);
    expect(walked).toEqual([]);
  });

  it("opens a guest's card", async () => {
    const { answer, read, walked } = await scansOf(() => getGuest(db, VENUE, "g1"));
    expect(answer?.mergedGuests.map((g) => g.id)).toEqual(["absorbed"]);
    expect(read).toEqual(["guests", "reservations"]);
    expect(walked).toEqual([]);
  });

  it("reads a reservation's history", async () => {
    const { answer, read, walked } = await scansOf(() => getReservationTrace(db, VENUE, "r5"));
    expect(answer?.entries.map((e) => e.idempotencyKey)).toEqual(["k5"]);
    expect(read).toEqual(["events", "idempotency_keys", "reservations"]);
    expect(walked).toEqual([]);
  });

  it("reads the calendar of a coming date", async () => {
    const { answer, read, walked } = await scansOf(() => getAvailability(db, VENUE, NEXT, 2));
    expect(answer).toHaveProperty("dinner");
    expect(read).toEqual(["reservations", "table_allocations"]);
    expect(walked).toEqual([]);
  });

  it("books a coming date", async () => {
    const { answer, read, walked } = await scansOf(() =>
      createReservation(db, VENUE, { date: NEXT, time: "20:00", partySize: 2 }, "new"),
    );
    expect(answer).toMatchObject({ ok: true });
    expect(read).toContain("table_allocations");
    expect(walked).toEqual([]);
  });

  it("changes the party size of a booking on the table it holds", async () => {
    const made = await createReservation(db, VENUE, { date: NEXT, time: "20:00", partySize: 2 }, "to-resize");
    if (!made.ok) throw new Error(made.code);
    const { answer, read, walked } = await scansOf(() =>
      modifyReservation(db, VENUE, made.id, { partySize: 3, version: 1 }, "resize"),
    );
    expect(answer).toMatchObject({ ok: true });
    expect(read).toContain("table_allocations");
    expect(walked).toEqual([]);
  });
});
