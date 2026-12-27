import type { Pool } from "pg";
import { db } from "../db/client";
import { newestMigration } from "../db/migrate";
import { loggable } from "./loggable";

/** How long the database has to answer. Well under the 5 seconds Docker and most monitors wait. */
export const READINESS_DEADLINE_MS = 2_000;
/** An answer is reused this long, so the route costs the database the same however often it is asked. */
export const READINESS_CACHE_MS = 2_000;

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer from the database in ${ms} ms`)), ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** Whether the database answers in time, holds every migration this build ships and takes writes. */
export function createReadiness(pool: Pool, expected: () => number = newestMigration) {
  let wanted: number | undefined;
  let answer: { ready: boolean; at: number } | undefined;
  let asking: Promise<boolean> | undefined;
  let wasReady = true;

  const ask = async (): Promise<boolean> => {
    wanted ??= expected();
    const client = await pool.connect();
    let answered = false;
    try {
      // One round trip. The server gives up on a locked or slow table, so no query outlives the probe.
      const results = (await within(
        client.query(
          `begin; set local statement_timeout = ${READINESS_DEADLINE_MS};
           select max(created_at) as applied, current_setting('transaction_read_only') as read_only
             from drizzle.__drizzle_migrations; commit`,
        ),
        READINESS_DEADLINE_MS,
      )) as unknown as { rows: { applied: string | null; read_only: string }[] }[];
      answered = true;
      const [state] = results[2].rows;
      if (Number(state.applied ?? 0) < wanted) throw new Error(`the newest migration is not applied`);
      // An update that stopped half way leaves it so (ADR-0059): pages load, and no booking can be saved.
      if (state.read_only === "on") throw new Error("the database refuses writes");
      return true;
    } finally {
      // A connection that did not answer is closed, not returned to the pool.
      client.release(!answered);
    }
  };

  const report = (ready: boolean, cause?: unknown) => {
    if (ready !== wasReady) {
      if (ready) console.log("readiness: ready again");
      else console.error("readiness: not ready", loggable(cause));
    }
    wasReady = ready;
    return ready;
  };

  return async function ready(): Promise<boolean> {
    if (answer && performance.now() - answer.at < READINESS_CACHE_MS) return answer.ready;
    // One probe at a time: while the database hangs, callers share it and do not pile up connections.
    asking ??= ask()
      .then(
        (ok) => report(ok),
        (err) => report(false, err),
      )
      .then((ok) => {
        answer = { ready: ok, at: performance.now() };
        asking = undefined;
        return ok;
      });
    return within(asking, READINESS_DEADLINE_MS).catch((err) => report(false, err));
  };
}

export const databaseReady = createReadiness(db.$client);
