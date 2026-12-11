import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { poolSettings } from "../demo/settings";
import { loggable } from "../lib/loggable";
import * as schema from "./schema";

const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ??
    "postgres://postgres:postgres@localhost:5432/opencovers",
  // A request that cannot get a connection fails after the timeout instead of waiting forever (ADR-0022 audit F1).
  ...poolSettings(),
});
// A connection that fails while it waits in the pool, or while it closes, is reported here and dropped by the pool.
// Without a listener the pool's `error` event would end the process: a database restart, or the server's own timeout
// on a cut export (ADR-0047), would take the API down.
pool.on("error", (err) => console.error("database pool: a connection failed and was dropped", loggable(err)));

export const db = drizzle(pool, { schema });
