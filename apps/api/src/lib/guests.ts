import { and, desc, eq, gt, ilike, inArray, isNotNull, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { anyOf } from "./any-of";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { guestAudit, guests, idempotencyKeys, reservations, venues, waitlist, type GuestSnapshot } from "../db/schema";
import * as schema from "../db/schema";
import { seal, type BlockedReason } from "./blocking";
import { guestContactKeys } from "./blocklist";
import { contactKeyOf, normalizeContact, storedReading, venueCountry, type ContactKey } from "./contact";
import { heldRows, readingOf } from "./erasure-scope";

export type Db = NodePgDatabase<typeof schema>;
type DbTx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Guest = typeof guests.$inferSelect;

export type GuestError =
  | "invalid_request"
  | "guest_not_found"
  | "guest_merged"
  | "guest_not_merged"
  | "unmerge_unavailable";

export type GuestWrite = { ok: true; guestId: string } | { ok: false; code: GuestError };

export interface GuestSummary {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  lastVisitAt: string;
}

export interface GuestDetail extends GuestSummary {
  visitCount: number;
  firstVisitAt: string | null;
  reservations: { id: string; status: string }[];
  mergedGuests: Omit<GuestSummary, "lastVisitAt">[];
}

export interface GuestCursor {
  lastVisitAt: Date;
  id: string;
}

class GuestFailure extends Error {
  constructor(readonly code: GuestError) {
    super(code);
  }
}

const holdsPersonalData = or(isNotNull(guests.email), isNotNull(guests.phone), ne(guests.name, ""));

function isCleared(g: Guest): boolean {
  return g.email === null && g.phone === null && g.name === "";
}

/**
 * Links a booking's contact to its guest record. `lastVisitAt` never moves past now: a booking that has not
 * happened yet counts from the moment it was made. A cancellation does not move it back, so retention counts from the
 * bookings themselves (`expireGuests`).
 */
export async function linkGuest(
  tx: DbTx,
  venueId: string,
  key: ContactKey,
  name: string,
  visitAt: Date,
  actor: string,
): Promise<{ id: string; created: boolean }> {
  const column = key.kind === "email" ? guests.email : guests.phone;
  const [row] = await tx
    .insert(guests)
    .values({
      id: crypto.randomUUID(),
      venueId,
      [key.kind]: key.value,
      name,
      lastVisitAt: sql`least(${visitAt.toISOString()}::timestamptz, now())`,
    })
    .onConflictDoUpdate({
      target: [guests.venueId, column],
      set: {
        lastVisitAt: sql`greatest(${guests.lastVisitAt}, excluded.last_visit_at)`,
        name: sql`case when ${guests.name} = '' then excluded.name else ${guests.name} end`,
      },
    })
    .returning({ id: guests.id, mergedInto: guests.mergedInto, inserted: sql<boolean>`(xmax = 0)` });
  if (row.inserted) {
    await tx.insert(guestAudit).values({ venueId, guestId: row.id, action: "created", principal: actor });
  }
  if (!row.mergedInto) return { id: row.id, created: row.inserted };
  let rootId = row.mergedInto;
  for (;;) {
    // Locked as it is read, so that an unmerge of a guest halfway up ends first and the chain is the one it leaves.
    const [next] = await tx
      .select({ mergedInto: guests.mergedInto })
      .from(guests)
      .where(and(eq(guests.venueId, venueId), eq(guests.id, rootId)))
      .for("no key update");
    if (!next?.mergedInto) break;
    rootId = next.mergedInto;
  }
  await tx
    .update(guests)
    .set({ lastVisitAt: sql`greatest(${guests.lastVisitAt}, least(${visitAt.toISOString()}::timestamptz, now()))` })
    .where(and(eq(guests.venueId, venueId), eq(guests.id, rootId)));
  return { id: rootId, created: false };
}

type Booking = Pick<
  typeof reservations.$inferSelect,
  "id" | "venueId" | "guestId" | "guestName" | "guestContact" | "contactKey" | "startsAt"
>;

export interface Correction {
  guestName: string;
  guestContact: string;
  contactKey: string | null;
  guestId: string | null;
  /** The contact now reaches somebody else, or nobody, and not only reads differently. */
  moved: boolean;
}

/**
 * What a booking holds once staff correct its name or contact (C4, ADR-0065), with what that asks of the guest records. The
 * caller holds the booking's row lock and writes the booking.
 *
 * A contact that moves links the booking to the record of the new one, as a create would, except that a record that
 * was there keeps its name. The record of the old contact, when it is this booking's alone (no other booking is linked
 * to it and none was merged into it), is deleted, whatever name it says. Deleted and not cleared: an erasure that still
 * names it must not count a guest it did not erase. When others stay on it, it says one of them (`nameOfThoseLeft`).
 *
 * A name corrected alone reaches the record only when it is this booking's alone and said the old name. What a record
 * stops saying is sealed (ADR-0045).
 */
export async function correctGuest(
  tx: DbTx,
  venue: Parameters<typeof venueCountry>[0],
  booking: Booking,
  input: { name?: string; contact?: string },
  actor: string,
): Promise<Correction> {
  const { venueId } = booking;
  const name = input.name ?? booking.guestName;
  const contact = input.contact ?? booking.guestContact;
  const country = venueCountry(venue);
  const read = (text: string) => normalizeContact(text, country);
  const before = booking.contactKey ?? read(booking.guestContact)?.value ?? "";
  const key = read(contact);
  const moved =
    contact !== booking.guestContact &&
    (key ? key.value !== before : before !== "" || contact.trim() !== booking.guestContact.trim());

  const recordOf = async (): Promise<Guest | undefined> => {
    if (!moved || !key) return undefined;
    const column = key.kind === "email" ? guests.email : guests.phone;
    return (await tx.select().from(guests).where(and(eq(guests.venueId, venueId), eq(column, key.value))))[0];
  };
  // Every record this write may lock, with those each was merged into, in the order a merge and an erasure take them.
  const family: Guest[] = [];
  for (const start of [(await recordOf())?.id, booking.guestId]) {
    for (let id = start; id && !family.some((g) => g.id === id); ) {
      const [next] = await tx.select().from(guests).where(and(eq(guests.venueId, venueId), eq(guests.id, id)));
      if (!next) break;
      family.push(next);
      id = next.mergedInto;
    }
  }
  await lockChains(tx, venueId, family);

  let guestId = booking.guestId;
  if (moved) {
    // Read again under the locks: one that was cleared meanwhile is no longer there to keep its name.
    const kept = await recordOf();
    guestId = key ? (await linkGuest(tx, venueId, key, kept ? "" : name, booking.startsAt, actor)).id : null;
  }

  const correction = {
    guestName: name,
    guestContact: contact,
    // Text that did not change keeps its stored reading: the venue's phone country can have changed since.
    contactKey: contact === booking.guestContact ? booking.contactKey : storedReading(contact, key),
    guestId,
    moved,
  };
  if (!booking.guestId || (!moved && name === booking.guestName)) return correction;

  const [record] = await tx.select().from(guests).where(and(eq(guests.venueId, venueId), eq(guests.id, booking.guestId)));
  if (!record || record.mergedInto || (record.email ?? record.phone) !== before) return correction;
  const [shared] = await tx
    .select({ id: reservations.id })
    .from(reservations)
    .where(and(eq(reservations.venueId, venueId), eq(reservations.guestId, record.id), ne(reservations.id, booking.id)))
    .limit(1);
  const [absorbed] = await tx
    .select({ id: guests.id })
    .from(guests)
    .where(and(eq(guests.venueId, venueId), eq(guests.mergedInto, record.id)))
    .limit(1);
  const alone = !shared && !absorbed;
  const deleted = alone && moved;
  let recordName = record.name;
  if (moved && !alone) recordName = await nameOfThoseLeft(tx, record, before, booking.id);
  else if (alone && [booking.guestName, ""].includes(record.name)) recordName = name;
  if (!deleted && recordName === record.name) return correction;

  await seal(tx, { venueId, subjectKind: "guest", reason: "rectification" }, [
    { subjectId: record.id, values: { email: record.email, phone: record.phone, name: record.name } },
  ]);
  const itself = and(eq(guests.venueId, venueId), eq(guests.id, record.id));
  if (deleted) {
    await tx.update(reservations).set({ guestId }).where(and(eq(reservations.venueId, venueId), eq(reservations.id, booking.id)));
    await tx.delete(guests).where(itself);
  } else {
    await tx.update(guests).set({ name: recordName }).where(itself);
  }
  await tx.insert(guestAudit).values({ venueId, guestId: record.id, action: "corrected", principal: actor });
  return correction;
}

/**
 * The name a record goes by once a booking stops holding its contact (`contact`): its own while another booking with that
 * contact says it, else that of the latest one, else none. An erasure of the person who left goes by their contact of
 * now and does not reach this record, so it must not go on saying their name (C5). A booking with the contact of a
 * record merged into this one does not count: undoing the merge takes it away and would leave its name here.
 */
async function nameOfThoseLeft(tx: DbTx, record: Guest, contact: string, leavingId: string): Promise<string> {
  const [stays] = await tx
    .select({ name: reservations.guestName })
    .from(reservations)
    .where(
      and(
        eq(reservations.venueId, record.venueId),
        eq(reservations.guestId, record.id),
        ne(reservations.id, leavingId),
        ne(reservations.guestName, ""),
        // One without a stored reading (rows an upgrade could not settle) can be of a merged record, so it gives no name.
        eq(reservations.contactKey, contact),
      ),
    )
    .orderBy(desc(eq(reservations.guestName, record.name)), desc(reservations.startsAt), reservations.id)
    .limit(1);
  return stays?.name ?? "";
}

/**
 * Seals and clears who the waitlist entry of a corrected booking says it was, so that only the booking says it. An
 * erasure finds an entry by its own contact, and one that kept the old contact would outlive it (C5). The caller holds
 * the booking's row lock and no guest yet, the order an erasure takes them in.
 */
export async function clearSeatedEntry(tx: DbTx, venueId: string, reservationId: string): Promise<void> {
  const itself = and(eq(waitlist.venueId, venueId), eq(waitlist.reservationId, reservationId));
  const [entry] = await tx.select().from(waitlist).where(itself).for("update");
  if (!entry || (entry.guestName === "" && entry.guestContact === "")) return;
  const { guestName, guestContact, contactKey, consentAt } = entry;
  await seal(tx, { venueId, subjectKind: "waitlist", reason: "rectification" }, [
    { subjectId: entry.id, values: { guestName, guestContact, contactKey, consentAt } },
  ]);
  await tx.update(waitlist).set({ guestName: "", guestContact: "", contactKey: null, consentAt: null }).where(itself);
}

export function encodeGuestCursor(venueId: string, cursor: GuestCursor): string {
  return `${venueId}:${cursor.lastVisitAt.getTime()}:${cursor.id}`;
}

export function decodeGuestCursor(venueId: string, raw: string): GuestCursor | null {
  const prefix = `${venueId}:`;
  if (!raw.startsWith(prefix)) return null;
  const rest = raw.slice(prefix.length);
  const sep = rest.indexOf(":");
  const millis = Number(rest.slice(0, sep));
  const id = rest.slice(sep + 1);
  if (sep < 1 || !Number.isSafeInteger(millis) || id === "") return null;
  return { lastVisitAt: new Date(millis), id };
}

export async function listGuests(
  db: Db,
  venueId: string,
  filter: { contact?: string; namePrefix?: string; after?: GuestCursor; limit: number },
): Promise<{ guests: GuestSummary[]; next: GuestCursor | null }> {
  const conditions: (SQL | undefined)[] = [eq(guests.venueId, venueId), isNull(guests.mergedInto), holdsPersonalData];
  if (filter.contact !== undefined) {
    const [venue] = await db.select().from(venues).where(eq(venues.id, venueId)).limit(1);
    const key = venue ? normalizeContact(filter.contact, venueCountry(venue)) : null;
    if (!key) return { guests: [], next: null };
    conditions.push(eq(key.kind === "email" ? guests.email : guests.phone, key.value));
  }
  if (filter.namePrefix) {
    conditions.push(ilike(guests.name, `${filter.namePrefix.replace(/[\\%_]/g, "\\$&")}%`));
  }
  if (filter.after) {
    const { lastVisitAt, id } = filter.after;
    conditions.push(or(lt(guests.lastVisitAt, lastVisitAt), and(eq(guests.lastVisitAt, lastVisitAt), gt(guests.id, id))));
  }
  const rows = await db
    .select()
    .from(guests)
    .where(and(...conditions))
    .orderBy(desc(guests.lastVisitAt), guests.id)
    .limit(filter.limit + 1);
  const page = rows.slice(0, filter.limit);
  const last = page[page.length - 1];
  return {
    guests: page.map(toSummary),
    next: rows.length > filter.limit ? { lastVisitAt: last.lastVisitAt, id: last.id } : null,
  };
}

export async function getGuest(db: Db, venueId: string, id: string): Promise<GuestDetail | null> {
  const [guest] = await db
    .select()
    .from(guests)
    .where(and(eq(guests.venueId, venueId), eq(guests.id, id), isNull(guests.mergedInto), holdsPersonalData))
    .limit(1);
  if (!guest) return null;
  const held = await db
    .select({ id: reservations.id, status: reservations.status, startsAt: reservations.startsAt })
    .from(reservations)
    .where(and(eq(reservations.venueId, venueId), eq(reservations.guestId, id)))
    .orderBy(reservations.startsAt, reservations.id);
  const absorbed = await db
    .select()
    .from(guests)
    .where(and(eq(guests.venueId, venueId), eq(guests.mergedInto, id)))
    .orderBy(guests.id);
  return {
    ...toSummary(guest),
    visitCount: held.length,
    firstVisitAt: held[0]?.startsAt.toISOString() ?? null,
    reservations: held.map((r) => ({ id: r.id, status: r.status })),
    mergedGuests: absorbed.map((g) => ({ id: g.id, name: g.name, email: g.email, phone: g.phone })),
  };
}

/** Row-locks the reservations in id order, so two erasures, a merge, and the writers that lock one row never cross. */
export async function lockReservations(tx: DbTx, venueId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await tx
    .select({ id: reservations.id })
    .from(reservations)
    .where(and(eq(reservations.venueId, venueId), anyOf(reservations.id, ids)))
    .orderBy(reservations.id)
    .for("update");
}

export async function withMerged(tx: DbTx, venueId: string, roots: Guest[], lock = true): Promise<Guest[]> {
  const found = new Map(roots.map((g) => [g.id, g]));
  let frontier = [...found.keys()];
  while (frontier.length > 0) {
    let query = tx
      .select()
      .from(guests)
      .where(and(eq(guests.venueId, venueId), anyOf(guests.mergedInto, frontier)))
      .orderBy(guests.id)
      .$dynamic();
    if (lock) query = query.for("update");
    const absorbed = await query;
    frontier = absorbed.filter((g) => !found.has(g.id)).map((g) => g.id);
    for (const g of absorbed) found.set(g.id, g);
  }
  return [...found.values()];
}

/**
 * Row-locks the guests of `family` (what `withMerged` read) in the order a booking locks a merged chain: a merged
 * guest before the guest it was merged into, since linkGuest locks the guest its contact matched and then the root.
 * The deepest guests go first and the roots last, each depth in id order.
 */
export async function lockChains(tx: DbTx, venueId: string, family: Guest[]): Promise<void> {
  const byId = new Map(family.map((g) => [g.id, g]));
  const depth = (g: Guest): number => {
    const parent = g.mergedInto ? byId.get(g.mergedInto) : undefined;
    return parent ? depth(parent) + 1 : 0;
  };
  const levels = new Map<number, string[]>();
  for (const g of family) {
    const d = depth(g);
    const level = levels.get(d);
    if (level) level.push(g.id);
    else levels.set(d, [g.id]);
  }
  for (const level of [...levels.keys()].sort((a, b) => b - a)) {
    await tx
      .select({ id: guests.id })
      .from(guests)
      .where(and(eq(guests.venueId, venueId), anyOf(guests.id, levels.get(level) as string[])))
      .orderBy(guests.id)
      .for("update");
  }
}

/** Thrown when a booking committed between a merge's or an unmerge's first read and its guest locks. */
class MovedUnderfoot extends Error {}

/**
 * A merge that commits moves every booking of the source guest, one that committed late included, and leaves none
 * behind. An attempt that finds it holds no lock on such a booking writes nothing and starts over (MovedUnderfoot): to
 * move the booking it would wait for whoever holds it while it holds the guests, and an erasure holds bookings first.
 */
export async function mergeGuest(
  db: Db,
  venueId: string,
  sourceId: string,
  targetId: string,
  key: string,
  actor: string,
): Promise<GuestWrite> {
  if (sourceId === targetId) return { ok: false, code: "invalid_request" };
  for (;;) {
    try {
      return await mergeOnce(db, venueId, sourceId, targetId, key, actor);
    } catch (error) {
      if (error instanceof MovedUnderfoot) continue;
      if (error instanceof GuestFailure) return { ok: false, code: error.code };
      throw error;
    }
  }
}

function mergeOnce(
  db: Db,
  venueId: string,
  sourceId: string,
  targetId: string,
  key: string,
  actor: string,
): Promise<GuestWrite> {
  return db.transaction(async (tx) => {
    // Reservations before guests, the order erasure takes: a read without locks learns which rows to lock.
    const owned = await tx
      .select({ id: reservations.id })
      .from(reservations)
      .where(and(eq(reservations.venueId, venueId), eq(reservations.guestId, sourceId)));
    const lockedIds = new Set(owned.map((r) => r.id));
    await lockReservations(tx, venueId, [...lockedIds]);
    // Guests in the order erasure takes: the merged guests of both families before their roots (lockChains). The two
    // ids alone, in id order, cross an erasure that holds a merged guest and waits for its root.
    const named = await tx
      .select()
      .from(guests)
      .where(and(eq(guests.venueId, venueId), inArray(guests.id, [sourceId, targetId])));
    const seen = await withMerged(tx, venueId, named, false);
    await lockChains(tx, venueId, seen);
    const locked = await tx
      .select()
      .from(guests)
      .where(and(eq(guests.venueId, venueId), inArray(guests.id, [sourceId, targetId])))
      .orderBy(guests.id)
      .for("update");
    // A guest merged into one of these after the first read is not locked yet: start again rather than lock it last.
    const seenIds = new Set(seen.map((g) => g.id));
    if ((await withMerged(tx, venueId, locked, false)).some((g) => !seenIds.has(g.id))) throw new MovedUnderfoot();
    const [replay] = await tx
      .select()
      .from(idempotencyKeys)
      .where(and(eq(idempotencyKeys.venueId, venueId), eq(idempotencyKeys.key, key)))
      .limit(1);
    if (replay) {
      if (replay.kind !== "guest_merge" || replay.reservationId !== sourceId) {
        throw new GuestFailure("invalid_request");
      }
      const [entry] = await tx
        .select({ targetGuestId: guestAudit.targetGuestId })
        .from(guestAudit)
        .where(and(eq(guestAudit.venueId, venueId), eq(guestAudit.id, replay.version)));
      if (entry?.targetGuestId !== targetId) throw new GuestFailure("invalid_request");
      return { ok: true as const, guestId: targetId };
    }
    const source = locked.find((g) => g.id === sourceId);
    const target = locked.find((g) => g.id === targetId);
    if (!source || !target || isCleared(source) || isCleared(target)) {
      throw new GuestFailure("guest_not_found");
    }
    if (source.mergedInto || target.mergedInto) throw new GuestFailure("guest_merged");

    // With the source locked no booking can link to it, so this read is final. A booking that committed after the
    // first read is not locked yet: start again rather than lock it after the guests.
    const held = await tx
      .select({ id: reservations.id })
      .from(reservations)
      .where(and(eq(reservations.venueId, venueId), eq(reservations.guestId, sourceId)));
    if (held.some((r) => !lockedIds.has(r.id))) throw new MovedUnderfoot();

    const moved = await tx
      .update(reservations)
      .set({ guestId: targetId })
      .where(and(eq(reservations.venueId, venueId), eq(reservations.guestId, sourceId)))
      .returning({ id: reservations.id });
    await tx
      .update(guests)
      .set({ mergedInto: targetId })
      .where(and(eq(guests.venueId, venueId), eq(guests.id, sourceId)));
    if (source.lastVisitAt > target.lastVisitAt) {
      await tx
        .update(guests)
        .set({ lastVisitAt: source.lastVisitAt })
        .where(and(eq(guests.venueId, venueId), eq(guests.id, targetId)));
    }
    const [entry] = await tx
      .insert(guestAudit)
      .values({
        venueId,
        guestId: sourceId,
        action: "merged",
        principal: actor,
        targetGuestId: targetId,
        priorState: snapshot(source),
        reservationIds: moved.map((r) => r.id),
      })
      .returning({ id: guestAudit.id });
    await tx
      .insert(idempotencyKeys)
      .values({ key, venueId, reservationId: sourceId, kind: "guest_merge", version: entry.id });
    return { ok: true as const, guestId: targetId };
  });
}

export async function unmergeGuest(db: Db, venueId: string, guestId: string, actor: string): Promise<GuestWrite> {
  for (;;) {
    try {
      return await unmergeOnce(db, venueId, guestId, actor);
    } catch (error) {
      if (error instanceof MovedUnderfoot) continue;
      if (error instanceof GuestFailure) return { ok: false, code: error.code };
      throw error;
    }
  }
}

function unmergeOnce(db: Db, venueId: string, guestId: string, actor: string): Promise<GuestWrite> {
  return db.transaction(async (tx) => {
    // Reservations before guests, the order erasure takes: a read without locks learns which rows to lock.
    const [mergedEntry] = await tx
      .select({ reservationIds: guestAudit.reservationIds })
      .from(guestAudit)
      .where(and(eq(guestAudit.venueId, venueId), eq(guestAudit.guestId, guestId), eq(guestAudit.action, "merged")))
      .orderBy(desc(guestAudit.id))
      .limit(1);
    const [unlocked] = await tx
      .select({ mergedInto: guests.mergedInto })
      .from(guests)
      .where(and(eq(guests.venueId, venueId), eq(guests.id, guestId)));
    const lockedIds = new Set(
      unlocked?.mergedInto ? await givenBack(tx, venueId, guestId, unlocked.mergedInto, mergedEntry?.reservationIds ?? []) : [],
    );
    await lockReservations(tx, venueId, [...lockedIds]);
    // Absorbed before target, the order the booking path locks a merged chain in.
    const [source] = await tx
      .select()
      .from(guests)
      .where(and(eq(guests.venueId, venueId), eq(guests.id, guestId)))
      .for("update");
    if (!source) throw new GuestFailure("guest_not_found");
    if (!source.mergedInto) throw new GuestFailure("guest_not_merged");
    const [target] = await tx
      .select()
      .from(guests)
      .where(and(eq(guests.venueId, venueId), eq(guests.id, source.mergedInto)))
      .for("update");
    const [entry] = await tx
      .select()
      .from(guestAudit)
      .where(and(eq(guestAudit.venueId, venueId), eq(guestAudit.guestId, guestId), eq(guestAudit.action, "merged")))
      .orderBy(desc(guestAudit.id))
      .limit(1);
    if (!target || !entry?.priorState) throw new GuestFailure("unmerge_unavailable");
    if (target.mergedInto) throw new GuestFailure("guest_merged");

    // With both guests locked no booking can link to them or be corrected away, so this read is final. One that
    // committed after the first read is not locked yet: start again rather than lock it after the guests.
    const ids = await givenBack(tx, venueId, guestId, target.id, entry.reservationIds ?? []);
    if (ids.some((id) => !lockedIds.has(id))) throw new MovedUnderfoot();
    const restored =
      ids.length > 0
        ? await tx
            .update(reservations)
            .set({ guestId })
            .where(
              and(eq(reservations.venueId, venueId), anyOf(reservations.id, ids), eq(reservations.guestId, target.id)),
            )
            .returning({ id: reservations.id })
        : [];
    const prior = entry.priorState;
    await tx
      .update(guests)
      .set({
        mergedInto: null,
        email: prior.email,
        phone: prior.phone,
        name: prior.name,
        lastVisitAt: (await latestVisit(tx, venueId, guestId)) ?? new Date(prior.lastVisitAt),
      })
      .where(and(eq(guests.venueId, venueId), eq(guests.id, guestId)));
    await tx
      .update(guests)
      .set({ lastVisitAt: (await latestVisit(tx, venueId, target.id)) ?? target.lastVisitAt })
      .where(and(eq(guests.venueId, venueId), eq(guests.id, target.id)));
    await tx.update(guestAudit).set({ priorState: null }).where(eq(guestAudit.id, entry.id));
    await tx.insert(guestAudit).values({
      venueId,
      guestId,
      action: "unmerged",
      principal: actor,
      targetGuestId: target.id,
      reservationIds: restored.map((r) => r.id),
    });
    return { ok: true as const, guestId };
  });
}

/**
 * The bookings `holderId` holds that undoing the merge of `guestId` gives back: every one stored with a contact of that
 * guest or of a guest merged into it, and those the merge moved (`movedIds`), unless the contact stored with one is
 * by now of another record the holder has. A contact belongs to one record (ADR-0003), and staff can correct the contact
 * of a booking after the merge moved it (ADR-0065), so the list alone would hand one person's booking to another.
 */
async function givenBack(tx: DbTx, venueId: string, guestId: string, holderId: string, movedIds: string[]): Promise<string[]> {
  const ends = await tx.select().from(guests).where(and(eq(guests.venueId, venueId), inArray(guests.id, [guestId, holderId])));
  const familyOf = (id: string) => withMerged(tx, venueId, ends.filter((g) => g.id === id), false);
  const returning = await familyOf(guestId);
  const leaving = new Set(returning.map((g) => g.id));
  const contacts = (family: Guest[]) => new Set(family.flatMap(guestContactKeys).map((k) => k.value));
  const theirs = contacts(returning);
  const others = contacts((await familyOf(holderId)).filter((g) => !leaving.has(g.id)));
  const moved = new Set(movedIds);

  const rows = await tx
    .select({ id: reservations.id, text: reservations.guestContact, key: reservations.contactKey })
    .from(reservations)
    .where(and(eq(reservations.venueId, venueId), eq(reservations.guestId, holderId), eq(reservations.erased, false)));
  const [venue] = rows.some((r) => r.key === null && r.text !== "")
    ? await tx.select().from(venues).where(eq(venues.id, venueId))
    : [];
  const read = venue ? new Map((await heldRows(tx, venue, [])).bookings.map((b) => [b.id, b.known])) : null;
  return rows
    .filter((r) => theirs.has((read ? read.get(r.id) : r.key) ?? "") || (moved.has(r.id) && !others.has(r.key ?? "")))
    .map((r) => r.id);
}

/**
 * One audit row per guest in one statement: the ids travel as one array parameter, whatever the family's size. `left`
 * is what an erasure counted and left, so that a repeat counts it again.
 */
export async function auditGuests(
  tx: DbTx,
  venueId: string,
  guestIds: string[],
  action: "erased" | "expired",
  principal: string,
  left: string[] = [],
): Promise<void> {
  if (guestIds.length === 0) return;
  await tx.execute(sql`
    insert into guest_audit (venue_id, guest_id, action, principal, left_ids)
    select ${venueId}, id, ${action}, ${principal}, ${left.length > 0 ? sql.param(left) : null}::text[] from unnest(${sql.param(guestIds)}::text[]) with ordinality as g(id, n)
    order by n`);
}

/** Drops from the history the ids of what an erasure left, once the row or the guest record holds no contact any more. */
export async function forgetLeft(tx: DbTx, venueId: string): Promise<void> {
  const held = sql`(
    exists (select 1 from reservations r where r.id = l.id and not r.erased and r.guest_contact <> '')
    or exists (select 1 from waitlist w where w.id = l.id and w.guest_contact <> '')
    or exists (select 1 from guests g where g.id = l.id and (g.email is not null or g.phone is not null)))`;
  const { rows: stale } = await tx.execute<{ id: string }>(sql`
    select a.id from guest_audit a
    where a.venue_id = ${venueId} and a.left_ids is not null
      and exists (select 1 from unnest(a.left_ids) as l(id) where not ${held})
    order by a.id for update`);
  if (stale.length === 0) return;
  await tx.execute(sql`
    update guest_audit a set left_ids = (select array_agg(l.id) from unnest(a.left_ids) as l(id) where ${held})
    where a.id = any(${sql.param(stale.map((entry) => entry.id))}::bigint[])`);
}

/** Seals, then clears, the prior state of every merge about these guests, so no merge of theirs can be undone (C19). */
export async function forgetMergeState(
  tx: DbTx,
  venueId: string,
  guestIds: string[],
  reason: BlockedReason,
): Promise<Date | null> {
  if (guestIds.length === 0) return null;
  const entries = await tx
    .select({ id: guestAudit.id, priorState: guestAudit.priorState })
    .from(guestAudit)
    .where(
      and(
        eq(guestAudit.venueId, venueId),
        isNotNull(guestAudit.priorState),
        or(anyOf(guestAudit.guestId, guestIds), anyOf(guestAudit.targetGuestId, guestIds)),
      ),
    )
    .for("update");
  if (entries.length === 0) return null;
  const blockedUntil = await seal(
    tx,
    { venueId, subjectKind: "merge_state", reason },
    entries.map((e) => ({ subjectId: String(e.id), values: e.priorState })),
  );
  await tx
    .update(guestAudit)
    .set({ priorState: null })
    .where(and(eq(guestAudit.venueId, venueId), sql`${guestAudit.id} = any(${sql.param(entries.map((e) => e.id))}::bigint[])`));
  return blockedUntil;
}

async function latestVisit(tx: DbTx, venueId: string, guestId: string): Promise<Date | null> {
  const [row] = await tx
    .select({ at: sql<string | null>`least(max(${reservations.startsAt}), now())` })
    .from(reservations)
    .where(and(eq(reservations.venueId, venueId), eq(reservations.guestId, guestId)));
  return row?.at ? new Date(row.at) : null;
}

function snapshot(g: Guest): GuestSnapshot {
  return { email: g.email, phone: g.phone, name: g.name, lastVisitAt: g.lastVisitAt.toISOString() };
}

function toSummary(g: Guest): GuestSummary {
  return { id: g.id, name: g.name, email: g.email, phone: g.phone, lastVisitAt: g.lastVisitAt.toISOString() };
}

export interface BackfillResult {
  createdGuests: number;
  linkedReservations: number;
}

/**
 * Links the bookings that hold a contact and no guest. Runs after every migration, so it takes only a contact that is
 * settled: the stored one, or one that reads the same in every country.
 */
export async function backfillGuests(db: Db): Promise<BackfillResult> {
  const result: BackfillResult = { createdGuests: 0, linkedReservations: 0 };
  for (const venue of await db.select().from(venues)) {
    const rows = await db
      .select({
        id: reservations.id,
        guestName: reservations.guestName,
        text: reservations.guestContact,
        key: reservations.contactKey,
        startsAt: reservations.startsAt,
      })
      .from(reservations)
      .where(
        and(
          eq(reservations.venueId, venue.id),
          eq(reservations.erased, false),
          ne(reservations.guestContact, ""),
          isNull(reservations.guestId),
        ),
      )
      .orderBy(sql`${reservations.startsAt} desc`);
    const groups = new Map<string, { key: ContactKey; name: string; visitAt: Date; ids: string[] }>();
    for (const row of rows) {
      const reading = readingOf(row);
      if (!reading) continue;
      const key = contactKeyOf(reading);
      const id = `${key.kind}:${key.value}`;
      const group = groups.get(id) ?? { key, name: "", visitAt: row.startsAt, ids: [] };
      if (group.name === "") group.name = row.guestName;
      group.ids.push(row.id);
      groups.set(id, group);
    }
    for (const group of groups.values()) {
      await db.transaction(async (tx) => {
        const guest = await linkGuest(tx, venue.id, group.key, group.name, group.visitAt, "backfill");
        if (guest.created) result.createdGuests += 1;
        const linked = await tx
          .update(reservations)
          .set({ guestId: guest.id, contactKey: group.key.value })
          .where(and(eq(reservations.venueId, venue.id), anyOf(reservations.id, group.ids), isNull(reservations.guestId)))
          .returning({ id: reservations.id });
        result.linkedReservations += linked.length;
      });
    }
  }
  return result;
}
