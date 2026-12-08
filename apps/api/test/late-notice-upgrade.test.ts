// C123: the upgrade of a database that already holds reservations. It builds one at the schema before migration 0059,
// in its own database, so the shared test database is left alone. Every existing row reads the three late fields as
// null and nothing else changes.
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
  const name = "opencovers_late_notice_upgrade_test";
  const url = new URL(admin);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.href;
  return { admin, name };
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { addKey } from "../src/lib/api-keys";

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

beforeAll(async () => {
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await onServer(`CREATE DATABASE ${name}`);
  await migrateBefore("0059_guest_late_notice");
}, 60_000);

afterAll(async () => {
  await db.$client.end();
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}, 60_000);

describe("a database with reservations from before the late notice (C123)", () => {
  it("reads null on the three fields, keeps every row, and takes a notice afterwards", async () => {
    await db.execute(sql`insert into venues (id, name, timezone, enabled) values ('old', 'Old', 'Europe/Madrid', true)`);
    await db.execute(sql`insert into services (venue_id, name, open_start, open_end) values ('old', 'all', '00:00', '24:00')`);
    await db.execute(sql`insert into tables (id, venue_id, name, seats) values ('t1', 'old', 't', 4), ('t2', 'old', 't', 4)`);
    const id = "11111111-1111-4111-8111-111111111111";
    await db.execute(
      sql`insert into reservations (id, venue_id, date, starts_at, ends_at, party_size, status, version) values (${id}, 'old', '2999-01-02', '2999-01-02T20:00:00Z', '2999-01-02T22:00:00Z', 2, 'booked', 1)`,
    );
    await db.execute(
      sql`insert into table_allocations (reservation_id, venue_id, table_id, starts_at, ends_at) values (${id}, 'old', 't1', '2999-01-02T20:00:00Z', '2999-01-02T22:00:00Z')`,
    );
    const before = (await db.execute(sql`select count(*)::int as n from reservations`)).rows[0];

    await migrateDb();
    // Registered after the upgrade: the code that writes a key writes the columns of the latest schema.
    await addKey(db, "key-old", "old", ["old"], "write");

    const rows = (await db.execute(sql`select late_minutes, late_reported_at, late_acknowledged_at, version, status from reservations`)).rows;
    expect(rows).toEqual([{ late_minutes: null, late_reported_at: null, late_acknowledged_at: null, version: 1, status: "booked" }]);
    expect((await db.execute(sql`select count(*)::int as n from reservations`)).rows[0]).toEqual(before);

    const read = await app.request(`/v1/venues/old/reservations/${id}`, { headers: { apikey: "key-old" } });
    expect(await read.json()).toMatchObject({ lateMinutes: null, lateReportedAt: null, lateAcknowledgedAt: null });
    const set = await app.request(`/v1/venues/old/reservations/${id}/modify`, {
      method: "POST",
      headers: { apikey: "key-old", "content-type": "application/json", "Idempotency-Key": "old-2" },
      body: JSON.stringify({ lateMinutes: 10 }),
    });
    expect(set.status).toBe(200);
    expect(await set.json()).toMatchObject({ lateMinutes: 10, version: 2 });
  });
});
