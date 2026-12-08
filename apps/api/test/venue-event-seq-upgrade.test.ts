// ADR-0044: the upgrade of a database whose events were numbered by one instance-wide sequence. It builds one at the
// schema before the venue's own numbers, in its own database, so the shared test database is left alone.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { admin, name } = vi.hoisted(() => {
  const admin = process.env.DATABASE_URL!;
  const name = "opencovers_event_seq_upgrade_test";
  const url = new URL(admin);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.href;
  return { admin, name };
});

import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { appendEvents } from "../src/lib/events";
import { getEvents } from "../src/lib/reservations";

async function onServer(statement: string) {
  const client = new Client({ connectionString: admin });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

/** Applies the migrations before `tag`, as a database deployed before it did. */
async function migrateBefore(tag: string) {
  const folder = mkdtempSync(join(tmpdir(), "migrations-"));
  cpSync("migrations", folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8"));
  const at = journal.entries.findIndex((e: { tag: string }) => e.tag === tag);
  expect(at).toBeGreaterThan(0);
  writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, at) }));
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await pool.query("CREATE EXTENSION IF NOT EXISTS btree_gist");
    await migrate(drizzle(pool), { migrationsFolder: folder });
  } finally {
    await pool.end();
    rmSync(folder, { recursive: true });
  }
}

const write = (venueId: string, type = "modified") =>
  db.transaction((tx) => appendEvents(tx, venueId, [{ type, reservationId: `r-${venueId}`, version: 1 }]));
const ids = async (venueId: string, after = 0) => (await getEvents(db, venueId, after, 100)).map((e) => e.id);

beforeAll(async () => {
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await onServer(`CREATE DATABASE ${name}`);
  await migrateBefore("0061_venue_event_seq");
}, 60_000);

afterAll(async () => {
  await db.$client.end();
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
});

describe("ADR-0044 on a database with events from before it", () => {
  it("keeps every number, continues old cursors, and counts each venue on from the instance's last number", async () => {
    await db.execute(sql`insert into venues (id, timezone) values ('a', 'Europe/Madrid'), ('b', 'Europe/Madrid'), ('c', 'Europe/Madrid')`);
    // Ids 1 to 6 from the one sequence, the two venues in turn: a holds 1, 3, 5 and b holds 2, 4, 6. c has none.
    await db.execute(sql`
      insert into events (venue_id, type, reservation_id, version)
      select case when n % 2 = 1 then 'a' else 'b' end, 'created', 'r', 1 from generate_series(1, 6) as n order by n`);

    await migrateDb();

    const rows = await db.execute<{ id: string; seq: string }>(sql`select id, seq from events order by id`);
    expect(rows.rows.map((r) => [Number(r.id), Number(r.seq)])).toEqual([1, 2, 3, 4, 5, 6].map((n) => [n, n]));
    const counters = await db.execute<{ venue_id: string; name: string; last_value: string }>(
      sql`select venue_id, name, last_value from venue_sequences order by venue_id, name`,
    );
    // Each venue starts above every number the instance issued, its own highest or not. The audit counters start at 0:
    // this instance never wrote an audit entry (venue-audit-seq-upgrade.test.ts covers one that did).
    expect(counters.rows.map((r) => [r.venue_id, r.name, Number(r.last_value)])).toEqual([
      ["a", "audit", 0],
      ["a", "events", 6],
      ["b", "audit", 0],
      ["b", "events", 6],
      ["c", "audit", 0],
      ["c", "events", 6],
    ]);

    // A cursor from before the upgrade, a:3, continues where it stopped.
    expect(await ids("a", 3)).toEqual([5]);
    await write("a");
    await write("b");
    await write("a");
    expect(await ids("a", 3)).toEqual([5, 7, 8]);
    expect(await ids("b")).toEqual([2, 4, 6, 7]);
    // A venue with no events, whose new endpoint or empty page may hold the instance's number, starts above it too.
    await write("c");
    expect(await ids("c")).toEqual([7]);

    // A venue created after the upgrade counts from 1.
    await db.execute(sql`insert into venues (id, timezone) values ('d', 'Europe/Madrid')`);
    await write("d");
    await write("d");
    expect(await ids("d")).toEqual([1, 2]);
  });
});
