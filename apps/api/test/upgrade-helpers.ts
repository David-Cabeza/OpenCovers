// Shared by the upgrade tests (`*-upgrade.test.ts`). Each builds a database at an older schema, in its own database, so the
// shared test database is left alone. The test file sets DATABASE_URL to its own database in `vi.hoisted`, so this module
// imports nothing from `../src`.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { expect } from "vitest";

/** The URL of `database` on the server that `admin` names. */
export function urlFor(admin: string, database: string): string {
  const url = new URL(admin);
  url.pathname = `/${database}`;
  return url.href;
}

/** Runs one statement on the server that `admin` names, outside any database of the test. */
export function serverOn(admin: string) {
  return async function onServer(statement: string) {
    const client = new Client({ connectionString: admin });
    await client.connect();
    try {
      await client.query(statement);
    } finally {
      await client.end();
    }
  };
}

/** Applies the migrations before `tag`, as a database deployed before it did. */
export async function migrateBefore(tag: string, connectionString = process.env.DATABASE_URL) {
  const folder = mkdtempSync(join(tmpdir(), "migrations-"));
  cpSync("migrations", folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8"));
  const at = journal.entries.findIndex((e: { tag: string }) => e.tag === tag);
  expect(at).toBeGreaterThan(0);
  writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, at) }));
  const pool = new Pool({ connectionString });
  try {
    await pool.query("CREATE EXTENSION IF NOT EXISTS btree_gist");
    await migrate(drizzle(pool), { migrationsFolder: folder });
  } finally {
    await pool.end();
    rmSync(folder, { recursive: true });
  }
}
