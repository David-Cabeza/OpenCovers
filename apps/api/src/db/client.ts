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
  // An idle connection does not keep the process alive, so a stop can tell when the work has ended (lib/shutdown.ts).
  allowExitOnIdle: true,
});
// An `error` event with no listener ends the process. The pool listens only while a connection waits in it, and
// PostgreSQL also ends one that is checked out: a transaction idle past its limit (ADR-0056).
pool.on("connect", (client) => {
  client.on("error", (err) => console.error("database: a connection failed and is dropped", loggable(err)));
});
// The pool repeats the error of a connection that failed while it waited, already logged above.
pool.on("error", () => {});

export const db = drizzle(pool, { schema });
