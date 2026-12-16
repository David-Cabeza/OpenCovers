// ADR-0049, migration 0069: the upgrade of a database that holds allocations that do not follow their reservation.
// It builds one at the schema before the migration, in its own database, so the shared test database is left alone.
// The migration must not stop (the API runs it at startup), and the operator's two statements in docs/deploy.md are
// run here as written.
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
  const name = "opencovers_allocations_follow_upgrade_test";
  const url = new URL(admin);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.href;
  return { admin, name };
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { addKey } from "../src/lib/api-keys";
import { backfillGuests } from "../src/lib/guests";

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

/** The SQL blocks of the upgrade notes, in order: the query that finds the rows, and the repair. */
function operatorSql(): string[] {
  const doc = readFileSync("../../docs/deploy.md", "utf8");
  const section = doc.split("### Upgrading past migration 0069")[1]?.split("\n## ")[0] ?? "";
  return [...section.matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1]!);
}

const V = "old";
const KEY = "upgrade-admin-key-0123456789abcdefghij";

const post = async (path: string, body?: unknown) =>
  (
    await app.request(`/v1/venues/${V}/reservations/${path}`, {
      method: "POST",
      headers: { apikey: KEY, "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  ).status;

const seat = (id: string) => post(`${id}/status`, { status: "seated" });

/** A reservation and one allocation on a table of its own; `stale` gives the allocation yesterday's window (N3). */
async function stored(id: string, status: string, { active = true, stale = false } = {}) {
  await db.execute(sql`
    insert into reservations (id, venue_id, date, starts_at, ends_at, party_size, status)
    values (${id}, ${V}, '2030-01-02', '2030-01-02T20:00Z', '2030-01-02T22:00Z', 2, ${status})`);
  const day = stale ? "2030-01-01" : "2030-01-02";
  await db.execute(sql`
    insert into table_allocations (reservation_id, venue_id, table_id, starts_at, ends_at, active)
    values (${id}, ${V}, ${`t-${id}`}, ${`${day}T20:00Z`}, ${`${day}T22:00Z`}, ${active})`);
}

const statusOf = async (id: string) =>
  (await db.execute<{ status: string }>(sql`select status from reservations where id = ${id}`)).rows[0]!.status;

beforeAll(async () => {
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await onServer(`CREATE DATABASE ${name}`);
  await migrateBefore("0069_allocations_follow_reservation");
}, 60_000);

afterAll(async () => {
  await db.$client.end();
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}, 60_000);

describe("migration 0069 on a database with allocations that drifted before it", () => {
  it("starts, refuses a write to them, and takes the documented repair", async () => {
    await db.execute(sql`insert into venues (id, timezone, enabled) values (${V}, 'UTC', true)`);
    await addKey(db, KEY, "p", [V], "admin");
    await stored("n2", "attended");
    await stored("to-seat", "booked", { stale: true });
    await stored("to-no-show", "booked", { stale: true });
    await stored("to-finish", "seated", { stale: true });
    await stored("to-cancel", "booked", { stale: true });

    // What the API image runs before it serves (db/run-migrate.ts).
    await migrateDb();
    await backfillGuests(db);
    expect((await app.request("/health")).status).toBe(200);

    await expect(db.execute(sql`update table_allocations set active = true where reservation_id = 'n2'`)).rejects.toMatchObject({
      cause: { constraint: "table_allocations_follow_reservation" },
    });

    // What the upgrade notes tell an operator happens to a row left unrepaired.
    expect(await seat("to-seat")).toBe(500);
    expect(await post("to-no-show/status", { status: "no_show" })).toBe(500);
    expect(await post("to-finish/status", { status: "attended" })).toBe(500);
    expect([await statusOf("to-seat"), await statusOf("to-no-show"), await statusOf("to-finish")]).toEqual(["booked", "booked", "seated"]);
    expect(await post("to-cancel/cancel")).toBe(200);

    const [find, repair] = operatorSql();
    const counts = async () => Object.fromEntries((await db.execute<{ rule: string; count: string }>(sql.raw(find!))).rows.map((r) => [r.rule, Number(r.count)]));
    expect(await counts()).toEqual({ n2_active: 1, n3_window_venue: 3 });
    await db.execute(sql.raw(repair!));
    expect(await counts()).toEqual({ n2_active: 0, n3_window_venue: 0 });
    expect(await seat("to-seat")).toBe(200);
  });
});
