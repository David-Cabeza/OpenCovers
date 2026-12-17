import { setTimeout as sleep } from "node:timers/promises";
import { sql } from "drizzle-orm";
import { isLockFailure } from "../lib/reservations";
import type { Db, DbTx } from "../lib/venue";

/**
 * Tables that hold a `venue_id` and do not cascade from `venues`, children first. A test compares this list with
 * the live schema, so a new venue table that is missing here fails the build instead of blocking a cleanup.
 */
export const VENUE_TABLES_IN_DELETE_ORDER = [
  "self_service_links",
  "table_allocations",
  "sent_emails",
  "events",
  "venue_sequences",
  "tombstones",
  "idempotency_keys",
  "guest_audit",
  "waitlist",
  "reservations",
  "guests",
  "webhook_endpoints",
  "floor_items",
  "tables",
  "services",
  // A sandbox seals nothing (ADR-0045, C134), so these hold no row of one. They do not cascade, so they are listed.
  "blocked_data_access",
  "blocked_data",
] as const;

/** How long a purge keeps trying while writes hold rows of its venue, and how long it pauses between tries. */
const LOCK_TRIES_MS = 5_000;
const LOCK_PAUSE_MS = 25;

/**
 * Locks the venue row and then every row the purge goes on to delete, so that the deletes wait for nobody. A write
 * that holds one of those rows may need the venue row for a foreign-key check, which FOR UPDATE stops, so waiting for
 * its row here would close a cycle (40P01). The rows are taken only if free: if one is held, every lock taken here
 * goes back, the venue row's included, the write finishes and the purge tries again.
 */
async function lockSandbox(tx: DbTx, venueId: string): Promise<void> {
  // Every table with a venue_id, the ones that cascade from `venues` included.
  const scoped = await tx.execute<{ table_name: string }>(sql`
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND column_name = 'venue_id' ORDER BY table_name`);
  const giveUpAt = Date.now() + LOCK_TRIES_MS;
  for (;;) {
    try {
      // A savepoint: rolling back to it lets go of the locks taken inside.
      await tx.transaction(async (attempt) => {
        // A write that inserted a row of the venue holds a share of this one until it ends.
        await attempt.execute(sql`SELECT 1 FROM venues WHERE id = ${venueId} FOR UPDATE`);
        for (const { table_name } of scoped.rows) {
          await attempt.execute(sql`SELECT 1 FROM ${sql.identifier(table_name)} WHERE venue_id = ${venueId} FOR UPDATE NOWAIT`);
        }
        // Keys carry no venue_id: they are the venue's through its grants.
        await attempt.execute(
          sql`SELECT 1 FROM api_keys WHERE hash IN (SELECT key_hash FROM grants WHERE venue_id = ${venueId}) FOR UPDATE NOWAIT`,
        );
      });
      return;
    } catch (error) {
      if (!isLockFailure(error) || Date.now() > giveUpAt) throw error;
      await sleep(LOCK_PAUSE_MS);
    }
  }
}

/**
 * Deletes a venue and everything it holds: bookings, guests, tables, services, keys, memberships. Used for sandboxes
 * only. A real venue is erased through the erasure route, which keeps hashes.
 */
export async function purgeVenue(db: Db, venueId: string): Promise<void> {
  await db.transaction(async (tx) => {
    // INVARIANT: no code path deletes a venue that has no demo_sandbox row. Checked inside the transaction that
    // deletes, so the row cannot vanish in between.
    const marked = await tx.execute(sql`SELECT 1 FROM demo_sandbox WHERE venue_id = ${venueId} FOR SHARE`);
    if (marked.rows.length === 0) throw new Error(`purgeVenue refused: ${venueId} is not a demo sandbox`);
    // A sandbox can be in use while it goes (demo/reset.ts). The locks let a write in flight finish before the first
    // delete. A write that starts later waits for this transaction and then finds nothing.
    await lockSandbox(tx, venueId);
    for (const table of VENUE_TABLES_IN_DELETE_ORDER) {
      await tx.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE venue_id = ${venueId}`);
    }
    // Keys made for this venue only. A key also granted elsewhere stays.
    const granted = await tx.execute<{ key_hash: string }>(
      sql`DELETE FROM grants WHERE venue_id = ${venueId} RETURNING key_hash`,
    );
    for (const { key_hash } of granted.rows) {
      await tx.execute(sql`
        DELETE FROM api_keys
        WHERE hash = ${key_hash} AND NOT EXISTS (SELECT 1 FROM grants g WHERE g.key_hash = api_keys.hash)
      `);
    }
    // Memberships, invitations, the blocklist, online booking and the audit log cascade from the venue row.
    await tx.execute(sql`DELETE FROM venues WHERE id = ${venueId}`);
  });
}
