// ADR-0048, migration 0068: the upgrade of a database that holds rows the new checks would refuse. It builds one at
// the schema before the migration, in its own database, so the shared test database is left alone. The migration
// must not stop (the API runs it at startup); the checks stay NOT VALID and still refuse every new violation.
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
  const name = "opencovers_database_checks_upgrade_test";
  const url = new URL(admin);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.href;
  return { admin, name };
});

import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";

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

const NAMES = [
  "api_keys_role",
  "reservations_late_only_booked",
  "reservations_party_size",
  "reservations_status",
  "reservations_window",
  "tables_seats",
  "venue_memberships_role",
  "waitlist_party_size",
  "waitlist_seated_reservation",
  "waitlist_status",
];

beforeAll(async () => {
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await onServer(`CREATE DATABASE ${name}`);
  await migrateBefore("0068_database_checks");
}, 60_000);

afterAll(async () => {
  await db.$client.end();
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}, 60_000);

describe("migration 0068 on a database with rows from before the checks", () => {
  it("does not stop on a violating row, leaves the checks NOT VALID, and still refuses a new violation", async () => {
    await db.execute(sql`insert into venues (id, timezone) values ('old', 'UTC')`);
    await db.execute(sql`
      insert into reservations (id, venue_id, date, starts_at, ends_at, party_size, status) values
        ('bad-status', 'old', '2020-01-01', '2020-01-01T20:00Z', '2020-01-01T22:00Z', 2, 'completed'),
        ('bad-party', 'old', '2020-01-01', '2020-01-01T20:00Z', '2020-01-01T22:00Z', 0, 'attended'),
        ('bad-window', 'old', '2020-01-01', '2020-01-01T20:00Z', '2020-01-01T20:00Z', 2, 'attended')`);
    await db.execute(sql`insert into tables (id, venue_id, seats) values ('t0', 'old', 0)`);
    await db.execute(sql`insert into waitlist (id, venue_id, party_size, status) values ('w0', 'old', 0, 'expired')`);
    await db.execute(sql`insert into api_keys (hash, principal, role) values ('k0', 'p', 'owner')`);

    await migrateDb();

    const rows = (
      await db.execute<{ conname: string; convalidated: boolean }>(
        sql`select conname, convalidated from pg_constraint where conname in (${sql.join(NAMES.map((n) => sql`${n}`), sql`, `)}) order by conname`,
      )
    ).rows;
    expect(rows.map((r) => r.conname)).toEqual(NAMES);
    expect(rows.every((r) => r.convalidated === false)).toBe(true);
    // The old rows are still there, unread.
    expect((await db.execute(sql`select 1 from reservations`)).rows).toHaveLength(3);
    // A new violating row is refused all the same.
    await expect(
      db.execute(sql`insert into tables (id, venue_id, seats) values ('t1', 'old', 0)`),
    ).rejects.toMatchObject({ cause: { constraint: "tables_seats" } });
  });
});
