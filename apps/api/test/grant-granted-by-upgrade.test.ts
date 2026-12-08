// ADR-0011, amendment of 2026-12-08: the upgrade of a database whose key grants did not record who gave them. It builds
// one at the schema before `grants.granted_by`, in its own database, so the shared test database is left alone.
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
  const name = "opencovers_grant_granted_by_upgrade_test";
  const url = new URL(admin);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.href;
  return { admin, name };
});

import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { changeMemberRole } from "../src/lib/members";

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
  await migrateBefore("0064_grant_granted_by");
}, 60_000);

afterAll(async () => {
  await db.$client.end();
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}, 60_000);

describe("grants.granted_by on a database with grants from before it", () => {
  it("credits each venue grant to the key's creator, leaves the rest null, and a demotion then reaches it", async () => {
    await db.execute(sql`insert into venues (id, timezone) values ('a', 'Europe/Madrid'), ('b', 'Europe/Madrid')`);
    await db.execute(sql`
      insert into "user" (id, name, email, email_verified, created_at, updated_at) values
        ('ann', 'Ann', 'ann@example.com', true, now(), now()), ('bob', 'Bob', 'bob@example.com', true, now(), now())`);
    await db.execute(sql`
      insert into venue_memberships (user_id, venue_id, role) values ('ann', 'a', 'admin'), ('bob', 'a', 'admin')`);
    await db.execute(sql`
      insert into api_keys (hash, principal, role, created_by) values
        ('h-ann', 'pos', 'write', 'ann'), ('h-old', 'pos', 'write', null), ('h-ops', 'ops', 'admin', null)`);
    await db.execute(sql`
      insert into grants (key_hash, venue_id) values
        ('h-ann', 'a'), ('h-ann', 'b'), ('h-ann', '*'), ('h-old', 'a'), ('h-ops', '*')`);

    await migrateDb();

    const rows = await db.execute<{ key_hash: string; venue_id: string; granted_by: string | null }>(
      sql`select key_hash, venue_id, granted_by from grants order by key_hash, venue_id`,
    );
    expect(rows.rows).toEqual([
      { key_hash: "h-ann", venue_id: "*", granted_by: null },
      { key_hash: "h-ann", venue_id: "a", granted_by: "ann" },
      { key_hash: "h-ann", venue_id: "b", granted_by: "ann" },
      { key_hash: "h-old", venue_id: "a", granted_by: null },
      { key_hash: "h-ops", venue_id: "*", granted_by: null },
    ]);

    const demoted = await changeMemberRole(db, "a", "bob", "ann", "read");
    expect(demoted.ok).toBe(true);
    const left = await db.execute<{ key_hash: string; venue_id: string }>(
      sql`select key_hash, venue_id from grants order by key_hash, venue_id`,
    );
    expect(left.rows).toEqual([
      { key_hash: "h-ann", venue_id: "*" },
      { key_hash: "h-ann", venue_id: "b" },
      { key_hash: "h-old", venue_id: "a" },
      { key_hash: "h-ops", venue_id: "*" },
    ]);
  });
});
