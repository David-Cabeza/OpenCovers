import { setImmediate as otherRequests } from "node:timers/promises";
import { and, eq, ne, or, sql } from "drizzle-orm";
import { guests, reservations, waitlist, type venues } from "../db/schema";
import { anyOf } from "./any-of";
import { digitRuns, holdsNumber, lineOf, MAX_CONTACT_LENGTH, normalizeContact, numbersOf, readWhere, typedNumbers, venueCountry } from "./contact";
import type { DbTx } from "./venue";

type Guest = typeof guests.$inferSelect;

/** A booking or a waitlist entry that holds a contact, as an erasure compares it. */
interface Held {
  id: string;
  text: string;
  /** The contact as it was read when the row was written: empty if it could not be, null in a row older than the column. */
  key: string | null;
  guestId: string | null;
}

/** With the contact it is compared by. Null when nobody can tell which it is. */
type Read<T extends Held = Held> = T & { known: string | null };

/** What an erasure is about: guest records with their normalized contacts, or a text that no row could read. */
export interface ErasureSubject {
  guests: Guest[];
  /** Normalized contacts, those of `guests` included. */
  keys: string[];
  /** A contact given as text. It covers the rows with no reading and no guest that hold exactly this. */
  unread: string | null;
  /** A phone given without its prefix that can be more than one person's: nothing is erased, and theirs are counted. */
  ambiguous: string | null;
}

export interface ErasureScope {
  bookings: string[];
  entries: string[];
  /** Bookings that link to an erased guest and can be another person's: they lose the link and stay. */
  unlinked: string[];
  /** The rows and guest records that stay and can be the person's. */
  possible: string[];
}

type Venue = Pick<typeof venues.$inferSelect, "id" | "phoneCountry" | "timezone">;

export const NOTHING: ErasureScope = { bookings: [], entries: [], unlinked: [], possible: [] };

/** The stored reading. A row without one is read only if every country reads the same in it: an email, or a prefix. */
export function readingOf(row: Pick<Held, "key" | "text">): string | null {
  return row.key || (normalizeContact(row.text, null)?.value ?? null);
}

/**
 * Decides an erasure by the contacts stored when each row was written. The digits of a text say only that it can be
 * someone's phone, which counts it and never erases it.
 */
export async function scopeOf(tx: DbTx, venue: Venue, subject: ErasureSubject): Promise<ErasureScope> {
  const group = new Set(subject.guests.map((g) => g.id));
  const keys = new Set(subject.keys);
  const { bookings, entries } = await heldRows(tx, venue, [...group]);
  const others = bookings.some((b) => b.key === null && b.guestId !== null && group.has(b.guestId))
    ? await mergedWith(tx, venue.id, [...group])
    : new Set<string>();
  const othersPhones = byNumber(others);

  const theirs = new Set<string>();
  const unlinked: string[] = [];
  const held = new Set<string>();
  const covered = (row: Read) =>
    keys.has(row.known ?? "") ||
    (row.text === subject.unread && !row.key && row.guestId === null && normalizeContact(row.text, null) === null);
  await eachInTurns(bookings, (row) => {
    const linked = row.guestId !== null && group.has(row.guestId);
    const anothers = row.known === null ? readsAsOneOf(row.text, othersPhones) : others.has(row.known);
    if (covered(row) || (linked && row.key === null && !anothers)) theirs.add(row.id);
    else if (linked) {
      unlinked.push(row.id);
      if (row.key === null) held.add(row.id);
    }
  });
  await eachInTurns(entries, (row) => {
    if (covered(row) || (row.key === null && row.bookingId !== null && theirs.has(row.bookingId))) theirs.add(row.id);
  });

  // What stays and can be one of these numbers is counted: the caller has to know that it may not be over.
  const rest = [...bookings, ...entries].filter((row) => !theirs.has(row.id));
  const left = await whatCanBe(tx, venue, rest, keys, subject.ambiguous ?? subject.unread);
  return {
    bookings: bookings.filter((b) => theirs.has(b.id)).map((b) => b.id),
    entries: entries.filter((e) => theirs.has(e.id)).map((e) => e.id),
    unlinked,
    possible: [...new Set([...held, ...left])].filter((id) => !group.has(id)),
  };
}

/**
 * Whether a phone typed without its prefix, which the venue's country reads as `now`, can be someone else's: the venue
 * holds another phone that it also is, or a contact nobody could read when it was written and that now reads the same.
 */
export async function canBeAnothers(tx: DbTx, venue: Venue, text: string, now: string | null): Promise<boolean> {
  const { bookings, entries } = await heldRows(tx, venue, []);
  const rows = [...bookings, ...entries];
  const cards = await cardsEnding(tx, venue.id, [text]);
  if (readsAsOneOf(text, byNumber([...cards.map((g) => g.phone), ...phonesOf(rows)]), now)) return true;
  const country = venueCountry(venue);
  return now !== null && rows.some((row) => row.known === null && normalizeContact(row.text, country)?.value === now);
}

/** The venue's live rows that hold a contact, or link to one of these guests, each with the contact it is compared by. */
export async function heldRows(tx: DbTx, venue: Venue, guestIds: string[]) {
  const bookings = await read(await heldBookings(tx, venue.id, guestIds));
  const entries = await read(await heldEntries(tx, venue.id));
  await readOldRows(tx, venue, [...bookings, ...entries]);
  return { bookings, entries };
}

/**
 * A phone without its prefix in a row older than the stored contact is read with the country the venue has now. It stays
 * unread when the venue also holds another phone that it can be.
 */
async function readOldRows(tx: DbTx, venue: Venue, rows: Read[]) {
  const country = venueCountry(venue);
  const old: { row: Read; now: string }[] = [];
  await eachInTurns(rows, (row) => {
    const now = row.known === null && row.key === null ? normalizeContact(row.text, country) : null;
    if (now) old.push({ row, now: now.value });
  });
  if (old.length === 0) return;
  const cards = await cardsEnding(tx, venue.id, old.map(({ row }) => row.text));
  const phones = byNumber([...cards.map((g) => g.phone), ...phonesOf(rows)]);
  await eachInTurns(old, ({ row, now }) => {
    if (!readsAsOneOf(row.text, phones, now)) row.known = now;
  });
}

const isPhone = (contact: string | null): contact is string => contact !== null && contact.startsWith("+");

const phonesOf = (rows: Read[]) => new Set(rows.map((row) => row.known).filter(isPhone));

/** The phones among these contacts, by each number that is one of them typed without its prefix. */
function byNumber(contacts: Iterable<string>): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const phone of new Set(contacts)) {
    if (isPhone(phone)) for (const number of numbersOf(phone)) found.set(number, [...(found.get(number) ?? []), phone]);
  }
  return found;
}

/** Whether `text`, whole, is one of these phones for someone in that phone's country, other than `except`. */
function readsAsOneOf(text: string, phones: Map<string, string[]>, except: string | null = null): boolean {
  for (const run of digitRuns(text)) {
    if (phones.get(run)?.some((phone) => phone !== except && readWhere(text, phone) === phone)) return true;
  }
  return false;
}

/** The most the engine works on a venue's rows before it lets other requests in. */
const TURN_MS = 5;

export async function eachInTurns<T>(items: Iterable<T>, visit: (item: T) => void) {
  let since = performance.now();
  for (const item of items) {
    visit(item);
    if (performance.now() - since < TURN_MS) continue;
    await otherRequests();
    since = performance.now();
  }
}

async function read<T extends Held>(rows: T[]): Promise<Read<T>[]> {
  const done: Read<T>[] = [];
  await eachInTurns(rows, (row) => done.push({ ...row, known: readingOf(row) }));
  return done;
}

/**
 * Of these rows and the venue's guest records, the ids of those stored with one of these contacts, that can hold one of
 * their phones, or whose phone the `given` text can hold. An email, or a phone with its prefix, is only itself.
 */
async function whatCanBe(tx: DbTx, venue: Venue, rows: Read[], contacts: ReadonlySet<string>, given: string | null): Promise<string[]> {
  const phones = byNumber(contacts);
  if (phones.size === 0 && given === null) return rows.filter((row) => contacts.has(row.known ?? "")).map((row) => row.id);
  const lines = new Set([...contacts].filter(isPhone).map(lineOf));
  const cards = await cardsEnding(tx, venue.id, [...phones.keys(), ...(given === null ? [] : [given])]);
  const inGiven = await phonesIn(given ?? "", byNumber([...cards.map((g) => g.phone), ...phonesOf(rows)]));
  const typed = typedNumbers(given ?? "");
  // A phone the venue's country reads is that one, whole. Any other text can hold a shorter number that a row has alone.
  const free = given !== null && normalizeContact(given, venueCountry(venue)) === null;
  const givenRuns = new Set<string>();
  await eachInTurns(free ? digitRuns(given) : [], (run) => givenRuns.add(run));

  const canBe = (row: Read) => {
    if (row.known !== null && (contacts.has(row.known) || inGiven.has(row.known) || lines.has(lineOf(row.known)))) return true;
    if (normalizeContact(row.text, null) !== null) return false;
    const runs = new Set(digitRuns(row.text));
    if ([...runs].some((run) => phones.get(run)?.some((phone) => holds(row.text, run, phone, row.known === null)))) return true;
    return row.known === null && ([...typed].some((number) => runs.has(number)) || [...typedNumbers(row.text)].some((number) => givenRuns.has(number)));
  };
  const found = new Set<string>();
  const stored = new Map<string, boolean>();
  await eachInTurns(rows, (row) => {
    const can = canBe(row);
    if (can) found.add(row.id);
    if (row.known !== null) stored.set(row.known, can || (stored.get(row.known) ?? false));
  });
  // A record does not say how its phone was typed. Its rows do: with none left, nobody knows.
  for (const { id, phone } of cards) {
    const number = numbersOf(phone)[0]!;
    const alike = stored.get(phone) !== false && phones.get(number)?.some((mine) => holds(number, number, mine, false));
    if (inGiven.has(phone) || lines.has(lineOf(phone)) || alike) found.add(id);
  }
  return [...found];
}

/** Whether a text with this number of a phone can hold it. A text that reads as a phone holds only that one. */
function holds(text: string, number: string, phone: string, free: boolean): boolean {
  const there = text.length > MAX_CONTACT_LENGTH ? null : readWhere(text, phone);
  return there === null ? free && holdsNumber(text, number, phone) : lineOf(there) === lineOf(phone);
}

/** Which of these phones `text` holds. */
async function phonesIn(text: string, phones: Map<string, string[]>): Promise<Set<string>> {
  const runs = new Set<string>();
  await eachInTurns(digitRuns(text), (run) => runs.add(run));
  const found = new Set<string>();
  await eachInTurns(runs, (run) => {
    for (const phone of phones.get(run) ?? []) if (holds(text, run, phone, true)) found.add(phone);
  });
  return found;
}

/** The guest records whose phone ends as a number in one of these texts does. */
async function cardsEnding(tx: DbTx, venueId: string, texts: Iterable<string>): Promise<{ id: string; phone: string }[]> {
  const endings = new Set<string>();
  await eachInTurns(texts, (text) => {
    for (const run of digitRuns(text)) if (run.length === 4) endings.add(run);
  });
  if (endings.size === 0) return [];
  return tx
    .select({ id: guests.id, phone: sql<string>`${guests.phone}` })
    .from(guests)
    .where(and(eq(guests.venueId, venueId), anyOf(sql`right(${guests.phone}, 4)`, [...endings])));
}

/** A row or a guest record that can be an erased person's, and where a person looks at it. It carries no contact. */
export interface PossibleMatch {
  type: "guest" | "reservation" | "waitlist_entry";
  id: string;
  /** The day of a booking, or of a waitlist entry: the one it is for, or the one it was written. */
  date: string | null;
}

/** Those of these ids that still hold a contact. */
export async function stillHeld(tx: DbTx, venue: Venue, ids: string[]): Promise<PossibleMatch[]> {
  if (ids.length === 0) return [];
  const { rows } = await tx.execute<{ type: PossibleMatch["type"]; id: string; date: string | null }>(sql`
    select 'guest' as type, id, null as date from guests
    where venue_id = ${venue.id} and id = any(${sql.param(ids)}::text[]) and (email is not null or phone is not null)
    union all
    select 'reservation', id, date::text from reservations
    where venue_id = ${venue.id} and id = any(${sql.param(ids)}::text[]) and not erased and guest_contact <> ''
    union all
    select 'waitlist_entry', id, coalesce(date, (created_at at time zone ${venue.timezone})::date)::text from waitlist
    where venue_id = ${venue.id} and id = any(${sql.param(ids)}::text[]) and guest_contact <> ''
    order by 1, 3, 2`);
  return rows;
}

/** The venue's live bookings that hold a contact or link to one of these guests. */
function heldBookings(tx: DbTx, venueId: string, guestIds: string[]): Promise<Held[]> {
  return tx
    .select({
      id: reservations.id,
      text: reservations.guestContact,
      key: reservations.contactKey,
      guestId: reservations.guestId,
    })
    .from(reservations)
    .where(
      and(
        eq(reservations.venueId, venueId),
        eq(reservations.erased, false),
        or(ne(reservations.guestContact, ""), anyOf(reservations.guestId, guestIds)),
      ),
    );
}

function heldEntries(tx: DbTx, venueId: string): Promise<(Held & { bookingId: string | null })[]> {
  return tx
    .select({
      id: waitlist.id,
      text: waitlist.guestContact,
      key: waitlist.contactKey,
      guestId: sql<null>`null`,
      bookingId: waitlist.reservationId,
    })
    .from(waitlist)
    .where(and(eq(waitlist.venueId, venueId), ne(waitlist.guestContact, "")));
}

/**
 * The contacts of the guests, outside this group, that the merge history joins to it. A booking with no stored contact
 * can be one of theirs: a merge moved it, or it was made while they were merged.
 */
async function mergedWith(tx: DbTx, venueId: string, guestIds: string[]): Promise<Set<string>> {
  const { rows } = await tx.execute<{ value: string }>(sql`
    with recursive joined (id) as (
      select id from unnest(${sql.param(guestIds)}::text[]) as g(id)
      union
      select case when a.guest_id = joined.id then a.target_guest_id else a.guest_id end
      from joined
      join guest_audit a on a.venue_id = ${venueId} and a.action = 'merged' and joined.id in (a.guest_id, a.target_guest_id)
    )
    select v.value
    from joined
    join guests g on g.id = joined.id and g.venue_id = ${venueId}
    cross join lateral (values (g.email), (g.phone)) as v(value)
    where v.value is not null and not g.id = any(${sql.param(guestIds)}::text[])`);
  return new Set(rows.map((r) => r.value));
}
