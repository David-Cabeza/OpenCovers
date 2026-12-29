// Shared by the upgrade tests (`*-upgrade.test.ts`). Each builds an older schema in its worker's own database
// (test/worker-database.ts) and empties it when done, so the next file on that worker starts as on a new database.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { expect } from "vitest";

/** For `toEqual`, after every migration: the same rows with the same values, plus whatever columns later ones added. */
export const allowingNewColumns = (rows: object[]) => rows.map((row) => expect.objectContaining(row));

/** Removes the engine's schema and the record of the applied migrations from the worker's database. */
export async function resetDatabase() {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("DROP SCHEMA IF EXISTS public, drizzle CASCADE; CREATE SCHEMA public");
  } finally {
    await client.end();
  }
}

/** Empties the worker's database and applies the migrations before `tag`, as a database deployed before it did. */
export async function migrateBefore(tag: string) {
  await resetDatabase();
  await runMigrationsBefore(tag);
}

/** Runs the migrations before `tag` on the database as it is, as the release from before `tag` does when it starts. */
export async function runMigrationsBefore(tag: string) {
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
