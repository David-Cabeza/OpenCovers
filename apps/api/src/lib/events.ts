import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "../db/schema";
import { originColumns, type Origin } from "./origin";

type Db = NodePgDatabase<typeof schema>;
type DbTx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The fields of `changed`, in the order an event lists them (C91). */
const PLACEMENT_FIELDS = ["date", "time", "service", "partySize", "zone", "tables"] as const;

/** Where a booking was, as a read showed it. Never a guest value: an erasure leaves the history in place. */
export interface Placement {
  date: string;
  time: string;
  service: string;
  partySize: number;
  zone: string;
  tables: string[];
}

/**
 * The placement before and after a `modified` write, stored on its event also when they are equal, so that "nothing
 * moved" and an event from before this history (null) read differently.
 */
export interface PlacementChange {
  from: Placement;
  to: Placement;
}

export function changedFields({ from, to }: PlacementChange) {
  return PLACEMENT_FIELDS.filter((field) => JSON.stringify(from[field]) !== JSON.stringify(to[field]));
}

export interface NewEvent {
  type: string;
  reservationId: string;
  version: number;
  tombstoneHash?: string;
  placement?: PlacementChange;
  origin?: Origin | null;
}

/**
 * The only way to write events, and the only writer of the venue's `events` counter in `venue_sequences`. A row is
 * visible only at commit, so without this lock a later number of a venue could commit while an earlier one is still
 * pending, and a cursor reader would pass the earlier one for good (C11). The per-venue lock, held to commit, makes a
 * venue's commit order its number order: the next writer takes its numbers only after the previous one committed
 * (ADR-0026). The numbers count only this venue's events (ADR-0044): the counter row moves forward by the rows
 * written, under the lock, so its row lock never waits, and a rollback gives the numbers back.
 *
 * Lock order: this lock is the last one a write takes, after the idempotency key, guest-day, online-open, the
 * planner, the reservation, link, waitlist and guest rows, and overbooking. Call it as the last statement of the
 * transaction: nothing after it may wait on a lock, or a writer queued here could close a cycle. Writers queued
 * here each hold a pool connection, so the lock must be held only for this insert and the commit: a write passes
 * all of its events in this one call.
 */
export async function appendEvents(tx: DbTx, venueId: string, rows: NewEvent[]): Promise<void> {
  if (rows.length === 0) return;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`events:${venueId}`}, 0))`);
  const counted = await tx.execute<{ last_value: string }>(sql`
    insert into venue_sequences (venue_id, name, last_value) values (${venueId}, 'events', ${rows.length})
    on conflict (venue_id, name) do update set last_value = venue_sequences.last_value + ${rows.length}
    returning last_value`);
  const first = Number(counted.rows[0].last_value) - rows.length;
  // One statement for any count: a multi-row VALUES would hit the 65,535 bind parameter limit on a large erasure.
  const payload = JSON.stringify(
    rows.map((r) => ({
      type: r.type,
      reservation_id: r.reservationId,
      version: r.version,
      tombstone_hash: r.tombstoneHash ?? null,
      placement: r.placement ?? null,
      ...originColumns(r.origin),
    })),
  );
  await tx.execute(sql`
    insert into events (venue_id, seq, type, reservation_id, version, tombstone_hash, placement, channel, actor)
    select ${venueId}, ${first}::bigint + n, e->>'type', e->>'reservation_id', (e->>'version')::int, e->>'tombstone_hash',
      nullif(e->'placement', 'null'::jsonb), e->>'channel', e->>'actor'
    from jsonb_array_elements(${payload}::jsonb) with ordinality as rows(e, n)
    order by n`);
}
