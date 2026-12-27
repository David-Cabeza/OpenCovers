import { and, count, eq, inArray, isNotNull, isNull, lt, max, ne, notExists, or, sql } from "drizzle-orm";
import { anyOf } from "./any-of";
import { oauthAccessToken, oauthClient, oauthConsent, oauthRefreshToken, blockedData, emailOutbox, guestBlocklist, guests, membershipAudit, reservations, venues, waitlist } from "../db/schema";
import { seal } from "./blocking";
import { sealBlocklistEntries } from "./blocklist";
import { appendEvents } from "./events";
import { auditGuests, forgetLeft, forgetMergeState, withMerged } from "./guests";
import { loggable } from "./loggable";
import { deleteLapsedInvitations } from "./invitations";
import { pruneEvents } from "./reservations";
import { deleteLapsedLinks } from "./self-service";
import { addDays, nightOf, nightRange } from "./time";
import { eraseReservations, sealGuests, sealWaitlist, SEALED_WAITLIST, type Db, type DbTx } from "./venue";

export interface RetentionBatch {
  size: number;
  perRun: number;
}

export const RETENTION_BATCH: RetentionBatch = { size: 200, perRun: 25 };

const DAY_MS = 86_400_000;

/** The membership audit log is a security record: a shorter retention period never shortens it (C111). */
const AUDIT_MIN_RETENTION_DAYS = 400;

/** Nights after the night of a visit until its allergies and diets go. No venue setting changes it (ADR-0067). */
const DIETARY_RETENTION_NIGHTS = 7;

/** Days an OAuth client may sit with no token and no consent before retention deletes it (ADR-0014). */
export const OAUTH_CLIENT_RETENTION_DAYS = 30;

/** `OAUTH_CLIENT_RETENTION_DAYS` from the environment: a whole number of days from 1 up, else the default. */
export function oauthClientRetentionDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.OAUTH_CLIENT_RETENTION_DAYS;
  const days = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isInteger(days) && days >= 1 ? days : OAUTH_CLIENT_RETENTION_DAYS;
}

/**
 * Deletes the OAuth clients that the metadata-document flow stored (client_discovery_id set) and nobody uses: no
 * consent and no token, last written more than the retention period ago. Tokens that expired or were revoked before
 * the cutoff go first, or they would keep their client for ever. Clients an operator pre-registered are kept.
 */
export async function deleteUnusedOAuthClients(db: Db, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - oauthClientRetentionDays() * DAY_MS);
  return db.transaction(async (tx) => {
    const dead = (t: typeof oauthAccessToken | typeof oauthRefreshToken) =>
      or(lt(t.expiresAt, cutoff), lt(t.revoked, cutoff));
    // Access tokens first: they reference refresh tokens. A refresh token with a younger access token stays.
    await tx.delete(oauthAccessToken).where(dead(oauthAccessToken));
    await tx
      .delete(oauthRefreshToken)
      .where(
        and(
          dead(oauthRefreshToken),
          notExists(tx.select({ id: oauthAccessToken.id }).from(oauthAccessToken).where(eq(oauthAccessToken.refreshId, oauthRefreshToken.id))),
        ),
      );
    const gone = await tx
      .delete(oauthClient)
      .where(
        and(
          isNotNull(oauthClient.clientDiscoveryId),
          lt(sql`coalesce(${oauthClient.updatedAt}, ${oauthClient.createdAt}, 'epoch'::timestamp)`, cutoff),
          notExists(tx.select({ id: oauthAccessToken.id }).from(oauthAccessToken).where(eq(oauthAccessToken.clientId, oauthClient.clientId))),
          notExists(tx.select({ id: oauthRefreshToken.id }).from(oauthRefreshToken).where(eq(oauthRefreshToken.clientId, oauthClient.clientId))),
          notExists(tx.select({ id: oauthConsent.id }).from(oauthConsent).where(eq(oauthConsent.clientId, oauthClient.clientId))),
        ),
      )
      .returning({ id: oauthClient.id });
    return gone.length;
  });
}

/** A retention step that threw. It names where the fault is and carries no guest value. */
export interface RetentionFailure {
  /** Null for the instance-wide steps that belong to no venue. */
  venueId: string | null;
  step: string;
}

export interface RetentionResult {
  venues: number;
  failures: RetentionFailure[];
}

/**
 * One pass of retention over the instance. Each step of each venue runs in its own transactions and a step that throws
 * is logged and counted, not raised: one venue whose step always fails must not keep the venues scanned after it, or
 * its own other steps, past their retention period. A failed step is met again on the next run. Once `stopping` is
 * aborted the batch in flight finishes and nothing else starts.
 */
export async function runRetention(
  db: Db,
  now = new Date(),
  batch: RetentionBatch = RETENTION_BATCH,
  stopping?: AbortSignal,
): Promise<RetentionResult> {
  const failures: RetentionFailure[] = [];
  const attempt = async (venueId: string | null, step: string, run: () => Promise<unknown>) => {
    if (stopping?.aborted) return;
    try {
      await run();
    } catch (err) {
      failures.push({ venueId, step });
      console.error("retention step failed", { venueId, step }, loggable(err));
    }
  };
  await attempt(null, "invitations", () => deleteLapsedInvitations(db, now));
  await attempt(null, "self-service links", () => deleteLapsedLinks(db, now));
  await attempt(null, "oauth clients", () => deleteUnusedOAuthClients(db, now));
  await attempt(null, "undelivered mail", () => inBatches(batch, stopping, (limit) => expireUndeliveredMail(db, limit)));
  const all = await db
    .select({ id: venues.id, timezone: venues.timezone, dayChangeTime: venues.dayChangeTime })
    .from(venues)
    .orderBy(venues.id);
  for (const venue of all) {
    // The prune writes the venue row, so it locks it for that from the start: two runs upgrading a share would deadlock.
    await attempt(venue.id, "events", () =>
      db.transaction(async (tx) => pruneEvents(tx, venue.id, await lockedCutoff(tx, venue.id, now, "no key update"))),
    );
    await attempt(venue.id, "guests", () => inBatches(batch, stopping, (limit) => expireGuests(db, venue.id, now, limit)));
    await attempt(venue.id, "unlinked reservations", () =>
      inBatches(batch, stopping, (limit) => expireUnlinkedReservations(db, venue.id, now, limit)),
    );
    await attempt(venue.id, "allergies and diets", () => {
      const tonight = nightOf(now, venue.dayChangeTime, venue.timezone);
      const firstKept = nightRange(addDays(tonight, 1 - DIETARY_RETENTION_NIGHTS), venue.dayChangeTime, venue.timezone).start;
      return inBatches(batch, stopping, (limit) => expireDietary(db, venue.id, firstKept, limit));
    });
    await attempt(venue.id, "waitlist", () => inBatches(batch, stopping, (limit) => expireWaitlist(db, venue.id, now, limit)));
    await attempt(venue.id, "public waitlist", () => {
      const tonight = nightOf(now, venue.dayChangeTime, venue.timezone);
      return inBatches(batch, stopping, (limit) => expirePublicWaitlist(db, venue.id, tonight, limit));
    });
    await attempt(venue.id, "guest history", () => db.transaction((tx) => forgetLeft(tx, venue.id)));
    await attempt(venue.id, "membership audit", () =>
      inBatches(batch, stopping, (limit) => expireMembershipAudit(db, venue.id, now, limit)),
    );
    await attempt(venue.id, "blocklist", () => inBatches(batch, stopping, (limit) => expireBlocklist(db, venue.id, now, limit)));
    await attempt(venue.id, "blocked data", () => inBatches(batch, stopping, (limit) => destroyBlocked(db, venue.id, now, limit)));
  }
  return { venues: all.length, failures };
}

/**
 * Where the venue's retention period starts, read under a lock on the venue row that lasts until the transaction ends.
 * A config save takes the row FOR NO KEY UPDATE, so it waits for the steps in flight, and once it has answered no step
 * deletes by the period it replaced (C111). Bookings take only FOR KEY SHARE on the row and do not wait.
 * It must be the first lock of the step.
 */
async function lockedCutoff(
  tx: DbTx,
  venueId: string,
  now: Date,
  strength: "share" | "no key update" = "share",
  atLeastDays = 0,
): Promise<Date> {
  const [venue] = await tx
    .select({ retentionDays: venues.retentionDays })
    .from(venues)
    .where(eq(venues.id, venueId))
    .for(strength);
  // A venue deleted during the run has no rows left to expire.
  if (!venue) return new Date(0);
  return new Date(now.getTime() - Math.max(venue.retentionDays, atLeastDays) * DAY_MS);
}

async function inBatches(
  batch: RetentionBatch,
  stopping: AbortSignal | undefined,
  step: (limit: number) => Promise<number>,
): Promise<void> {
  for (let i = 0; i < batch.perRun && !stopping?.aborted; i++) {
    if ((await step(batch.size)) < batch.size) return;
  }
}

/**
 * Deletes the mails that were given up, once their booking has ended and the team has had 24 hours to see them
 * (ADR-0060). The database's clock judges both, as it judges every limit of these rows. A row that a newer mail is
 * replacing is held, so it is skipped.
 */
async function expireUndeliveredMail(db: Db, limit: number): Promise<number> {
  const gone = await db.execute(sql`
    WITH due AS MATERIALIZED (
      SELECT o.reservation_id, o.recipient
      FROM ${emailOutbox} o JOIN ${reservations} r ON r.id = o.reservation_id
      WHERE o.state <> 'pending' AND o.finished_at <= now() - interval '24 hours' AND r.ends_at <= now()
      ORDER BY o.finished_at
      LIMIT ${limit}
      FOR UPDATE OF o SKIP LOCKED
    )
    DELETE FROM ${emailOutbox} o USING due
    WHERE o.reservation_id = due.reservation_id AND o.recipient = due.recipient`);
  return gone.rowCount ?? 0;
}

/**
 * A guest goes once their last visit is out of the period, and a cancelled booking is not a visit (C18). `lastVisitAt`
 * cannot say it alone: a booking moves it and the cancellation does not move it back. With no visit the period counts
 * from the record, `createdAt` at the latest, which no booking moves.
 */
async function expireGuests(db: Db, venueId: string, now: Date, limit: number): Promise<number> {
  return db.transaction(async (tx) => {
    const cutoff = await lockedCutoff(tx, venueId, now);
    const lastVisitEnd = tx
      .select({ at: max(reservations.endsAt) })
      .from(reservations)
      .where(
        and(
          eq(reservations.venueId, venueId),
          eq(reservations.guestId, guests.id),
          eq(reservations.erased, false),
          ne(reservations.status, "cancelled"),
        ),
      );
    const roots = await tx
      .select()
      .from(guests)
      .where(
        and(
          eq(guests.venueId, venueId),
          isNull(guests.mergedInto),
          or(isNotNull(guests.email), isNotNull(guests.phone), ne(guests.name, "")),
          lt(sql`coalesce(${lastVisitEnd}, least(${guests.createdAt}, ${guests.lastVisitAt}))`, cutoff),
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
        .where(and(eq(guests.venueId, venueId), anyOf(guests.id, absorbed)))
        .for("update", { skipLocked: true });
      if (held.length < absorbed.length) return 0;
    }
    const owned = and(eq(reservations.venueId, venueId), anyOf(reservations.guestId, ids), eq(reservations.erased, false));
    const visits = await tx
      .select({
        id: reservations.id,
        version: reservations.version,
        guestId: reservations.guestId,
        status: reservations.status,
        endsAt: reservations.endsAt,
      })
      .from(reservations)
      .where(owned)
      .for("update", { skipLocked: true });
    const [{ total }] = await tx.select({ total: count() }).from(reservations).where(owned);
    if (visits.length < total) return 0;
    // A booking made or moved after the read of the roots is only seen now, under the locks: its guest is not due.
    if (visits.some((v) => rootIds.has(v.guestId as string) && v.status !== "cancelled" && v.endsAt >= cutoff)) return 0;
    const erased = await eraseReservations(tx, venueId, visits, "retention");
    // Read under the locks this step holds now: the merged guests were first read without one.
    const family = await tx
      .select({ id: guests.id, email: guests.email, phone: guests.phone, name: guests.name })
      .from(guests)
      .where(and(eq(guests.venueId, venueId), anyOf(guests.id, ids)));
    await sealGuests(tx, venueId, family, "retention");
    await tx
      .update(guests)
      .set({ email: null, phone: null, name: "" })
      .where(and(eq(guests.venueId, venueId), anyOf(guests.id, ids)));
    await auditGuests(tx, venueId, ids, "expired", "retention");
    await forgetMergeState(tx, venueId, ids, "retention");
    await appendEvents(tx, venueId, erased.events);
    return roots.length;
  });
}

async function expireUnlinkedReservations(
  db: Db,
  venueId: string,
  now: Date,
  limit: number,
): Promise<number> {
  return db.transaction(async (tx) => {
    const cutoff = await lockedCutoff(tx, venueId, now);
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
    await appendEvents(tx, venueId, (await eraseReservations(tx, venueId, due, "retention")).events);
    return due.length;
  });
}

/**
 * Clears `dietary` from each reservation that starts before `firstKept`, whatever its status, and from each cancelled
 * one: an engine from before ADR-0067 left those, and so does a restored dump. It writes no version and no event. An
 * event whose only news is that a value went would say for the whole retention period that this booking had an allergy.
 *
 * PostgreSQL checks the conditions again on the row it locks, so a booking that a write just moved ahead keeps its value.
 */
async function expireDietary(db: Db, venueId: string, firstKept: Date, limit: number): Promise<number> {
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ id: reservations.id, dietary: reservations.dietary })
      .from(reservations)
      .where(
        and(
          eq(reservations.venueId, venueId),
          isNotNull(reservations.dietary),
          or(eq(reservations.status, "cancelled"), lt(reservations.startsAt, firstKept)),
        ),
      )
      .orderBy(reservations.startsAt, reservations.id)
      .limit(limit)
      .for("update", { skipLocked: true });
    if (due.length === 0) return 0;
    await seal(
      tx,
      { venueId, subjectKind: "reservation", reason: "retention" },
      due.map(({ id, dietary }) => ({ subjectId: id, values: { dietary } })),
    );
    await tx
      .update(reservations)
      .set({ dietary: null })
      .where(and(eq(reservations.venueId, venueId), anyOf(reservations.id, due.map((r) => r.id))));
    return due.length;
  });
}

async function expireWaitlist(db: Db, venueId: string, now: Date, limit: number): Promise<number> {
  // Pick the ids first and delete them by value. A `DELETE ... WHERE id IN (SELECT ... LIMIT ... FOR UPDATE)`
  // lets the planner re-run the subquery per row (an unmaterialized nested loop), so the batch limit is lost.
  return db.transaction(async (tx) => {
    const cutoff = await lockedCutoff(tx, venueId, now);
    const due = await tx
      .select(SEALED_WAITLIST)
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
    await sealWaitlist(tx, venueId, due, "retention");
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
      .select(SEALED_WAITLIST)
      .from(waitlist)
      .where(and(eq(waitlist.venueId, venueId), eq(waitlist.source, "widget"), lt(waitlist.date, tonight)))
      .orderBy(waitlist.date, waitlist.id)
      .limit(limit)
      .for("update", { skipLocked: true });
    if (due.length === 0) return 0;
    await sealWaitlist(tx, venueId, due, "retention");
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

async function expireBlocklist(db: Db, venueId: string, now: Date, limit: number): Promise<number> {
  // Same shape as expireWaitlist: choose the ids, then delete exactly those (see the note there).
  return db.transaction(async (tx) => {
    const cutoff = await lockedCutoff(tx, venueId, now);
    const due = await tx
      .select()
      .from(guestBlocklist)
      .where(and(eq(guestBlocklist.venueId, venueId), lt(guestBlocklist.createdAt, cutoff)))
      .orderBy(guestBlocklist.createdAt, guestBlocklist.id)
      .limit(limit)
      .for("update", { skipLocked: true });
    if (due.length === 0) return 0;
    await sealBlocklistEntries(tx, venueId, due, "retention");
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

async function expireMembershipAudit(db: Db, venueId: string, now: Date, limit: number): Promise<number> {
  return db.transaction(async (tx) => {
    const cutoff = await lockedCutoff(tx, venueId, now, "share", AUDIT_MIN_RETENTION_DAYS);
    const due = await tx
      .select({ id: membershipAudit.id })
      .from(membershipAudit)
      .where(and(eq(membershipAudit.venueId, venueId), lt(membershipAudit.occurredAt, cutoff)))
      .orderBy(membershipAudit.occurredAt, membershipAudit.id)
      .limit(limit);
    if (due.length === 0) return 0;
    await tx.delete(membershipAudit).where(
      inArray(
        membershipAudit.id,
        due.map((r) => r.id),
      ),
    );
    return due.length;
  });
}

/**
 * Destroys the venue's sealed rows on the first run after their destroy date (C132), whatever `BLOCKING` says now.
 * Same shape as expireWaitlist: choose the ids, then delete exactly those.
 */
async function destroyBlocked(db: Db, venueId: string, now: Date, limit: number): Promise<number> {
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ id: blockedData.id })
      .from(blockedData)
      .where(and(eq(blockedData.venueId, venueId), lt(blockedData.destroyAfter, now)))
      .orderBy(blockedData.destroyAfter, blockedData.id)
      .limit(limit)
      .for("update", { skipLocked: true });
    if (due.length === 0) return 0;
    await tx.delete(blockedData).where(
      and(
        eq(blockedData.venueId, venueId),
        anyOf(
          blockedData.id,
          due.map((r) => r.id),
        ),
      ),
    );
    return due.length;
  });
}
