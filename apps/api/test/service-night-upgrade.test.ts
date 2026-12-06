// C99 and C100: the upgrade of a database that already holds venues and bookings. It builds one at the schema before
// the day-change time, in its own database, so the shared test database is left alone.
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
  const name = "opencovers_night_upgrade_test";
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
  await migrateBefore("0052_service_night");
}, 60_000);

afterAll(async () => {
  await db.$client.end();
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}, 60_000);

// 00:30 on Saturday 26 December 2026 in each zone, one east of UTC and one west of it.
const OLD = [
  { venue: "madrid", timezone: "Europe/Madrid" },
  { venue: "new-york", timezone: "America/New_York" },
];

describe("the service night on a database with bookings from before it", () => {
  it("gives every venue 05:00 and reads old bookings on their night without rewriting them", async () => {
    for (const { venue, timezone } of OLD) {
      await db.execute(sql`insert into venues (id, timezone) values (${venue}, ${timezone})`);
      await db.execute(sql`
        insert into reservations (id, venue_id, date, service, party_size, starts_at, ends_at, status, version)
        values (${`r-${venue}`}, ${venue}, '2026-12-26', 'late', 2,
          timestamp '2026-12-26 00:30' at time zone ${timezone},
          timestamp '2026-12-26 02:30' at time zone ${timezone}, 'booked', 3)`);
    }
    // Later migrations add columns (the late notice, 0059): compare the rows without them.
    const stored = async () =>
      (await db.execute(sql`select * from reservations order by id`)).rows.map(
        ({ late_minutes, late_reported_at, late_acknowledged_at, ...row }) => row,
      );
    const before = await stored();

    await migrateDb();

    expect(await stored()).toEqual(before);
    for (const { venue } of OLD) {
      await addKey(db, `key-${venue}`, venue, [venue], "read");
      const read = async (path: string) =>
        (await (await app.request(`/v1/venues/${venue}${path}`, { headers: { apikey: `key-${venue}` } })).json()) as any;
      expect(await read("/config")).toMatchObject({ dayChangeTime: "05:00" });
      expect(await read(`/reservations/r-${venue}`)).toMatchObject({
        date: "2026-12-26",
        time: "00:30",
        serviceDate: "2026-12-25",
        version: 3,
      });
    }
    const indexes = await db.execute(sql`select indexdef from pg_indexes where indexname = 'idx_reservations_venue_starts_at'`);
    expect(indexes.rows).toEqual([{ indexdef: expect.stringContaining("(venue_id, starts_at)") }]);
    await expect(db.execute(sql`update venues set day_change_time = '09:00'`)).rejects.toMatchObject({
      cause: { constraint: "venues_day_change_time" },
    });
  });
});
