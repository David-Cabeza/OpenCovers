import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type { PoolClient } from "pg";
import { db } from "./client";

export const newestMigration = () => Math.max(...readMigrationFiles({ migrationsFolder: "migrations" }).map((m) => m.folderMillis));

async function upToDate(client: PoolClient): Promise<boolean> {
  const { rows: [journal] } = await client.query("select to_regclass('drizzle.__drizzle_migrations') as found");
  if (!journal.found) return false;
  const { rows: [newest] } = await client.query("select max(created_at) as applied from drizzle.__drizzle_migrations");
  return Number(newest.applied ?? 0) >= newestMigration();
}

export async function migrateDb(): Promise<void> {
  // A migration may scan or rewrite a whole table, or wait out the writes of the API it replaces, for longer than a
  // request is allowed to (ADR-0056).
  const client = await db.$client.connect();
  try {
    // The API starts on a database that refuses writes while an update is being checked (ADR-0059). Drizzle and the
    // extension write, or ask to, even with nothing left to apply.
    if (await upToDate(client)) return;
    await client.query("set lock_timeout = 0; set statement_timeout = 0; set idle_in_transaction_session_timeout = 0");
    const unbounded = drizzle(client);
    await unbounded.execute(sql`CREATE EXTENSION IF NOT EXISTS btree_gist`);
    await migrate(unbounded, { migrationsFolder: "migrations" });
  } finally {
    // Closed, not returned: a request must never get a connection with the limits off.
    client.release(true);
  }
}
