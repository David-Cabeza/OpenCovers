import { and, count, eq, gte, inArray, isNotNull, isNull, lt, ne, notExists, or } from "drizzle-orm";
import { guestAudit, guestBlocklist, guests, membershipAudit, reservations, venues, waitlist } from "../db/schema";
import { appendEvents } from "./events";
import { forgetMergeState } from "./guests";
import { deleteLapsedInvitations } from "./invitations";
import { pruneEvents } from "./reservations";
import { deleteLapsedLinks } from "./self-service";
import { nightOf } from "./time";
import { eraseReservations, withMerged, type Db } from "./venue";

export interface RetentionBatch {
  size: number;
  perRun: number;
}

export const RETENTION_BATCH: RetentionBatch = { size: 200, perRun: 25 };

const DAY_MS = 86_400_000;

export async function runRetention(
  db: Db,
  now = new Date(),
  batch: RetentionBatch = RETENTION_BATCH,
): Promise<void> {
  await deleteLapsedInvitations(db, now);
  await deleteLapsedLinks(db, now);
  const all = await db
    .select({
      id: venues.id,
      retentionDays: venues.retentionDays,
      timezone: venues.timezone,
      dayChangeTime: venues.dayChangeTime,
    })
    .from(venues);
  for (const venue of all) {
    const cutoff = new Date(now.getTime() - venue.retentionDays * DAY_MS);
    await pruneEvents(db, venue.id, cutoff);
    await inBatches(batch, (limit) => expireGuests(db, venue.id, cutoff, limit));
    await inBatches(batch, (limit) => expireUnlinkedReservations(db, venue.id, cutoff, limit));
    await inBatches(batch, (limit) => expireWaitlist(db, venue.id, cutoff, limit));
    const tonight = nightOf(now, venue.dayChangeTime, venue.timezone);
    await inBatches(batch, (limit) => expirePublicWaitlist(db, venue.id, tonight, limit));
    await inBatches(batch, (limit) => expireMembershipAudit(db, venue.id, cutoff, limit));
    await inBatches(batch, (limit) => expireBlocklist(db, venue.id, cutoff, limit));
  }
}

async function inBatches(batch: RetentionBatch, step: (limit: number) => Promise<number>): Promise<void> {
  for (let i = 0; i < batch.perRun; i++) {
    if ((await step(batch.size)) < batch.size) return;
  }
}

async function expireGuests(db: Db, venueId: string, cutoff: Date, limit: number): Promise<number> {
  return db.transaction(async (tx) => {
    const roots = await tx
      .select()
      .from(guests)
      .where(
        and(
          eq(guests.venueId, venueId),
          isNull(guests.mergedInto),
          lt(guests.lastVisitAt, cutoff),
          or(isNotNull(guests.email), isNotNull(guests.phone), ne(guests.name, "")),
          notExists(
            tx
              .select({ id: reservations.id })
              .from(reservations)
              .where(
                and(
                  eq(reservations.venueId, venueId),
                  eq(reservations.guestId, guests.id),
                  eq(reservations.erased, false),
                  ne(reservations.status, "cancelled"),
                  gte(reservations.endsAt, cutoff),
                ),
              ),
          ),
        ),
      )
      .orderBy(guests.lastVisitAt, guests.id)
      .limit(limit)
      .for("update", { skipLocked: true });
    if (roots.length === 0) return 0;

    // A booking locks a merged guest before its root (linkGuest), and erasure and merge lock a guest's reservations
    // before the guest (ADR-0026). This holds the roots already, so waiting on either could close a cycle: a merged
    // guest or a reservation another write holds leaves the batch to the next run. The held roots keep the chains
    // still: merging into a root or unmerging from it needs the root's lock.
    const rootIds = new Set(roots.map((g) => g.id));
    const ids = (await withMerged(tx, venueId, roots, false)).map((g) => g.id);
    const absorbed = ids.filter((id) => !rootIds.has(id));
    if (absorbed.length > 0) {
      const held = await tx
        .select({ id: guests.id })
        .from(guests)
        .where(and(eq(guests.venueId, venueId), inArray(guests.id, absorbed)))
        .for("update", { skipLocked: true });
      if (held.length < absorbed.length) return 0;
    }
    const owned = and(eq(reservations.venueId, venueId), inArray(reservations.guestId, ids), eq(reservations.erased, false));
    const visits = await tx
      .select({ id: reservations.id, version: reservations.version })
      .from(reservations)
      .where(owned)
      .for("update", { skipLocked: true });
    const [{ total }] = await tx.select({ total: count() }).from(reservations).where(owned);
    if (visits.length < total) return 0;
    const erased = await eraseReservations(tx, venueId, visits);
    await tx
      .update(guests)
      .set({ email: null, phone: null, name: "" })
      .where(and(eq(guests.venueId, venueId), inArray(guests.id, ids)));
    await tx
      .insert(guestAudit)
      .values(ids.map((id) => ({ venueId, guestId: id, action: "expired" as const, principal: "retention" })));
    await forgetMergeState(tx, venueId, ids);
    await appendEvents(tx, venueId, erased);
    return roots.length;
  });
}

async function expireUnlinkedReservations(
  db: Db,
  venueId: string,
  cutoff: Date,
  limit: number,
): Promise<number> {
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ id: reservations.id, version: reservations.version })
      .from(reservations)
      .where(
        and(
          eq(reservations.venueId, venueId),
          isNull(reservations.guestId),
          eq(reservations.erased, false),
          lt(reservations.endsAt, cutoff),
          or(
            ne(reservations.guestName, ""),
            ne(reservations.guestContact, ""),
            ne(reservations.commentary, ""),
            isNotNull(reservations.dietary),
          ),
        ),
      )
      .orderBy(reservations.endsAt, reservations.id)
      .limit(limit)
      .for("update", { skipLocked: true });
    await appendEvents(tx, venueId, await eraseReservations(tx, venueId, due));
    return due.length;
  });
}

async function expireWaitlist(db: Db, venueId: string, cutoff: Date, limit: number): Promise<number> {
  // Pick the ids first and delete them by value. A `DELETE ... WHERE id IN (SELECT ... LIMIT ... FOR UPDATE)`
  // lets the planner re-run the subquery per row (an unmaterialized nested loop), so the batch limit is lost.
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ id: waitlist.id })
      .from(waitlist)
      .where(
        and(
          eq(waitlist.venueId, venueId),
          lt(waitlist.createdAt, cutoff),
          or(ne(waitlist.guestName, ""), ne(waitlist.guestContact, "")),
        ),
      )
      .orderBy(waitlist.createdAt, waitlist.id)
      .limit(limit)
      .for("update", { skipLocked: true });
    if (due.length === 0) return 0;
    await tx.delete(waitlist).where(
      and(
        eq(waitlist.venueId, venueId),
        inArray(
          waitlist.id,
          due.map((r) => r.id),
        ),
      ),
    );
    return due.length;
  });
}

/**
 * A public entry has no use once its night is over, so it goes on the first run after the end of that night, in any
 * status, before the retention period (C78, C105). Its leave link goes with it (cascade).
 */
async function expirePublicWaitlist(db: Db, venueId: string, tonight: string, limit: number): Promise<number> {
  // Same shape as expireWaitlist: choose the ids, then delete exactly those.
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ id: waitlist.id })
      .from(waitlist)
      .where(and(eq(waitlist.venueId, venueId), eq(waitlist.source, "widget"), lt(waitlist.date, tonight)))
      .orderBy(waitlist.date, waitlist.id)
      .limit(limit)
      .for("update", { skipLocked: true });
    if (due.length === 0) return 0;
    await tx.delete(waitlist).where(
      and(
        eq(waitlist.venueId, venueId),
        inArray(
          waitlist.id,
          due.map((r) => r.id),
        ),
      ),
    );
    return due.length;
  });
}

async function expireBlocklist(db: Db, venueId: string, cutoff: Date, limit: number): Promise<number> {
  // Same shape as expireWaitlist: choose the ids, then delete exactly those (see the note there).
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ id: guestBlocklist.id })
      .from(guestBlocklist)
      .where(and(eq(guestBlocklist.venueId, venueId), lt(guestBlocklist.createdAt, cutoff)))
      .orderBy(guestBlocklist.createdAt, guestBlocklist.id)
      .limit(limit)
      .for("update", { skipLocked: true });
    if (due.length === 0) return 0;
    await tx.delete(guestBlocklist).where(
      and(
        eq(guestBlocklist.venueId, venueId),
        inArray(
          guestBlocklist.id,
          due.map((r) => r.id),
        ),
      ),
    );
    return due.length;
  });
}

async function expireMembershipAudit(
  db: Db,
  venueId: string,
  cutoff: Date,
  limit: number,
): Promise<number> {
  const due = await db
    .select({ id: membershipAudit.id })
    .from(membershipAudit)
    .where(and(eq(membershipAudit.venueId, venueId), lt(membershipAudit.occurredAt, cutoff)))
    .orderBy(membershipAudit.occurredAt, membershipAudit.id)
    .limit(limit);
  if (due.length === 0) return 0;
  await db.delete(membershipAudit).where(
    inArray(
      membershipAudit.id,
      due.map((r) => r.id),
    ),
  );
  return due.length;
}
