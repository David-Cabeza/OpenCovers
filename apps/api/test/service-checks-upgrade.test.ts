// C8, migration 0063: the upgrade of a database whose service times and slot intervals were stored before the checks.
// It builds one at the schema before them, in its own database, so the shared test database is left alone.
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
  const name = "opencovers_service_checks_upgrade_test";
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

const checks = async () =>
  (
    await db.execute<{ conname: string; convalidated: boolean }>(
      sql`select conname, convalidated from pg_constraint where conname in ('services_open_start', 'services_open_end', 'venues_slot_interval') order by conname`,
    )
  ).rows.map((r) => [r.conname, r.convalidated]);

beforeAll(async () => {
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await onServer(`CREATE DATABASE ${name}`);
  await migrateBefore("0063_service_time_checks");
}, 60_000);

afterAll(async () => {
  await db.$client.end();
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}, 60_000);

describe("C8 checks on a database with rows from before them", () => {
  it("repairs what it can read, keeps the rest unvalidated, and checks every new write", async () => {
    await db.execute(sql`
      insert into venues (id, timezone, slot_interval_minutes)
      values ('zero', 'UTC', 0), ('minus', 'UTC', -15), ('one', 'UTC', 1), ('wide', 'UTC', 300), ('usual', 'UTC', 30)`);
    await db.execute(sql`
      insert into services (venue_id, name, open_start, open_end) values
        ('usual', 'lunch', '13:00', '16:30'),
        ('usual', 'late', '20:00', '24:00'),
        ('usual', 'short', '9:00', '12:00'),
        ('usual', 'seconds', '19:00:00', '1:30'),
        ('usual', 'broken', 'Infinity:00', '23:00'),
        ('usual', 'too-late', '18:00', '24:30')`);

    await migrateDb();

    const intervals = await db.execute<{ id: string; slot_interval_minutes: number }>(
      sql`select id, slot_interval_minutes from venues order by id`,
    );
    expect(intervals.rows.map((r) => [r.id, r.slot_interval_minutes])).toEqual([
      ["minus", 15],
      ["one", 1],
      ["usual", 30],
      ["wide", 240],
      ["zero", 15],
    ]);
    const times = await db.execute<{ name: string; open_start: string; open_end: string }>(
      sql`select name, open_start, open_end from services order by name`,
    );
    expect(times.rows.map((r) => [r.name, r.open_start, r.open_end])).toEqual([
      ["broken", "Infinity:00", "23:00"],
      ["late", "20:00", "24:00"],
      ["lunch", "13:00", "16:30"],
      ["seconds", "19:00", "01:30"],
      ["short", "09:00", "12:00"],
      ["too-late", "18:00", "24:30"],
    ]);
    // Two rows it could not read: the service checks stay NOT VALID, the interval check is valid.
    expect(await checks()).toEqual([
      ["services_open_end", false],
      ["services_open_start", false],
      ["venues_slot_interval", true],
    ]);
    await expect(
      db.execute(sql`insert into services (venue_id, name, open_start, open_end) values ('usual', 'new', '25:00', '23:00')`),
    ).rejects.toMatchObject({ cause: { constraint: "services_open_start" } });

    // Once the owner fixes those services, the checks validate.
    await db.execute(sql`delete from services where name in ('broken', 'too-late')`);
    await db.execute(sql`alter table services validate constraint services_open_start`);
    await db.execute(sql`alter table services validate constraint services_open_end`);
    expect(await checks()).toEqual([
      ["services_open_end", true],
      ["services_open_start", true],
      ["venues_slot_interval", true],
    ]);
  });
});
