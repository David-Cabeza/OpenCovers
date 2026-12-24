import { loggable } from "./loggable";
import { RETENTION_BATCH, runRetention } from "./retention";
import type { Db } from "./venue";

export const RETENTION_INTERVAL_MS = 60 * 60 * 1000;

const OVERDUE_MS = 3 * RETENTION_INTERVAL_MS;

const status: { startedAt: number; last: { finishedAt: number; clean: boolean } | null } = {
  startedAt: Date.now(),
  last: null,
};

export function retentionHealthy(): boolean {
  const { startedAt, last } = status;
  return last?.clean !== false && Date.now() - (last?.finishedAt ?? startedAt) <= OVERDUE_MS;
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
