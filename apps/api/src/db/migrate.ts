import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { db } from "./client";

export async function migrateDb(): Promise<void> {
  // A migration may scan or rewrite a whole table, or wait out the writes of the API it replaces, for longer than a
  // request is allowed to (ADR-0056).
  const client = await db.$client.connect();
  try {
    await client.query("set lock_timeout = 0; set statement_timeout = 0; set idle_in_transaction_session_timeout = 0");
    const unbounded = drizzle(client);
    await unbounded.execute(sql`CREATE EXTENSION IF NOT EXISTS btree_gist`);
    await migrate(unbounded, { migrationsFolder: "migrations" });
  } finally {
    // Closed, not returned: a request must never get a connection with the limits off.
    client.release(true);
  }
}
