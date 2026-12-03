// C108: the upgrade of a database whose venues had `enabled` off while it blocked nothing. It builds one at the schema
// before the migration, in its own database, so the shared test database is left alone.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { saturdayAhead } from "./dates";

const { admin, name } = vi.hoisted(() => {
  const admin = process.env.DATABASE_URL!;
  const name = "opencovers_accepting_upgrade_test";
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
  await migrateBefore("0053_venues_accept_on_upgrade");
}, 60_000);

afterAll(async () => {
  await db.$client.end();
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}, 60_000);

const OLD = [
  { id: "off-bare", enabled: false, notice: "" },
  { id: "off-noticed", enabled: false, notice: "avisos@example.invalid" },
  { id: "on-bare", enabled: true, notice: "" },
];

describe("a database with venues from before the switch blocked anything (C108)", () => {
  it("turns every venue on, so its key still books, and leaves a venue created afterwards off", async () => {
    for (const { id, enabled, notice } of OLD) {
      await db.execute(sql`insert into venues (id, timezone, enabled, notice_address) values (${id}, 'Europe/Madrid', ${enabled}, ${notice})`);
      await db.execute(sql`insert into services (venue_id, name, open_start, open_end) values (${id}, 'dinner', '19:00', '23:30')`);
      await db.execute(sql`insert into tables (id, venue_id, name, seats) values (${`${id}-t`}, ${id}, 't', 4)`);
    }

    await migrateDb();
    await db.execute(sql`insert into venues (id, timezone) values ('born-after', 'Europe/Madrid')`);

    const rows = await db.execute(sql`select id, enabled, notice_address from venues order by id`);
    expect(rows.rows).toEqual([
      { id: "born-after", enabled: false, notice_address: "" },
      { id: "off-bare", enabled: true, notice_address: "" },
      { id: "off-noticed", enabled: true, notice_address: "avisos@example.invalid" },
      { id: "on-bare", enabled: true, notice_address: "" },
    ]);

    for (const { id } of OLD) {
      await addKey(db, `key-${id}`, id, [id], "admin");
      const call = (path: string, method: string, body: unknown) =>
        app.request(`/v1/venues/${id}${path}`, {
          method,
          headers: { apikey: `key-${id}`, "content-type": "application/json", "Idempotency-Key": `upgrade-${id}` },
          body: JSON.stringify(body),
        });
      const booked = await call("/reservations", "POST", { date: saturdayAhead(), time: "21:00", partySize: 2 });
      expect([booked.status, (await booked.json()).status]).toEqual([200, "booked"]);
      // A venue that never had a notice address is not locked out of its other settings.
      const saved = await call("/config", "PUT", { slotIntervalMinutes: 30 });
      expect(saved.status).toBe(200);
    }
  });
});
