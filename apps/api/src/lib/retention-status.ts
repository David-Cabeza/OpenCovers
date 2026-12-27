import { loggable } from "./loggable";
import { RETENTION_BATCH, runRetention } from "./retention";
import type { Db } from "./venue";

export const RETENTION_INTERVAL_MS = 60 * 60 * 1000;

/** Long enough for the API to be answering, and for an API that restarts every few minutes to run a pass each time. */
export const FIRST_RETENTION_MS = 60 * 1000;

const OVERDUE_MS = 3 * RETENTION_INTERVAL_MS;

/** How long after the start the first pass may take to finish. Short, because a restart starts the count again. */
export const FIRST_OVERDUE_MS = 15 * 60 * 1000;

const status: { startedAt: number; last: { finishedAt: number; clean: boolean } | null } = {
  startedAt: Date.now(),
  last: null,
};

export function retentionHealthy(): boolean {
  const { startedAt, last } = status;
  if (!last) return Date.now() - startedAt <= FIRST_OVERDUE_MS;
  return last.clean && Date.now() - last.finishedAt <= OVERDUE_MS;
}

/** The pass the API schedules. It never rejects: the outcome is logged and kept for `retentionHealthy`. */
export async function runScheduledRetention(db: Db, stopping?: AbortSignal): Promise<void> {
  let clean = false;
  try {
    const { venues, failures } = await runRetention(db, new Date(), RETENTION_BATCH, stopping);
    // Each failed step has its own log line; this one says the run left work for the next.
    if (failures.length > 0) console.error(`retention finished with ${failures.length} failed steps over ${venues} venues`);
    clean = failures.length === 0;
  } catch (err) {
    console.error("retention failed", loggable(err));
  }
  status.last = { finishedAt: Date.now(), clean };
}

/** Runs a pass soon after the start and then every hour. Returns what stops it. */
export function scheduleRetention(db: Db, stopping?: AbortSignal): () => void {
  const pass = () => void runScheduledRetention(db, stopping);
  const first = setTimeout(pass, FIRST_RETENTION_MS);
  const hourly = setInterval(pass, RETENTION_INTERVAL_MS);
  return () => {
    clearTimeout(first);
    clearInterval(hourly);
  };
}
