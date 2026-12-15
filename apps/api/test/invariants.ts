// State invariants, checked after every test (hooked in setup.ts).
//
// Each check is a read-only query that returns the rows that BREAK a rule the engine keeps. A test that leaves such a
// row behind fails, unless its file is in EXCEPTIONS with the reason. The rules come from the invariant catalogue in
// the audit; the ones that only restate a database constraint are left out.
//
// A check never counts a row twice for the same file: a row left behind by test N is reported on test N, not on
// every test after it.
import pg from "pg";

const HOLD = `('booked','seated')`;

export const CHECKS: Record<string, string> = {
  // A table allocation is active exactly while its reservation holds the table.
  alloc_active_mismatch: `select a.reservation_id, a.table_id, a.active, r.status from table_allocations a join reservations r on r.id = a.reservation_id where a.active <> (r.status in ${HOLD})`,
  // An allocation copies the window and venue of its reservation.
  alloc_window_mismatch: `select a.reservation_id, a.table_id, a.starts_at, r.starts_at as r_starts, a.ends_at, r.ends_at as r_ends, a.venue_id, r.venue_id as r_venue from table_allocations a join reservations r on r.id = a.reservation_id where a.starts_at <> r.starts_at or a.ends_at <> r.ends_at or a.venue_id <> r.venue_id`,
  // No two active allocations of one table overlap (the GiST constraint; this catches a constraint that went missing).
  active_overlap: `select a.venue_id, a.table_id, a.reservation_id, b.reservation_id as other from table_allocations a join table_allocations b on a.venue_id = b.venue_id and a.table_id = b.table_id and a.reservation_id < b.reservation_id and a.active and b.active and tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(b.starts_at, b.ends_at, '[)')`,
  res_window_not_positive: `select id, starts_at, ends_at, status from reservations where not (starts_at < ends_at)`,
  res_status_unknown: `select id, status from reservations where status not in ('booked','seated','attended','no_show','cancelled')`,
  res_party_not_positive: `select id, party_size, status from reservations where party_size < 1`,
  seated_without_active_table: `select r.id from reservations r where r.status = 'seated' and not exists (select 1 from table_allocations a where a.reservation_id = r.id and a.active)`,
  // A cancelled reservation holds no table and leaves a tombstone.
  cancelled_with_allocation: `select r.id from reservations r where r.status = 'cancelled' and exists (select 1 from table_allocations a where a.reservation_id = r.id)`,
  cancelled_without_tombstone: `select r.id from reservations r where r.status = 'cancelled' and not exists (select 1 from tombstones t where t.reservation_id = r.id)`,
  // Versions only go up, and the reservation carries the version of its last event.
  version_ne_last_event: `select r.id, r.version, m.v as max_event_version, r.status from reservations r join (select venue_id, reservation_id, max(version) v from events group by 1, 2) m on m.reservation_id = r.id and m.venue_id = r.venue_id where m.v <> r.version`,
  event_versions_go_back: `select e1.reservation_id, e1.seq, e1.version, e2.seq as later_seq, e2.version as later_version from events e1 join events e2 on e1.venue_id = e2.venue_id and e1.reservation_id = e2.reservation_id and e1.seq < e2.seq and e1.version > e2.version`,
  // An idempotency key never remembers a version the reservation has not reached, and never points at nothing.
  idem_version_ahead: `select k.key, k.kind, k.version, r.version as r_version from idempotency_keys k join reservations r on r.id = k.reservation_id and r.venue_id = k.venue_id where k.version > r.version`,
  idem_orphan: `select k.key, k.kind, k.reservation_id from idempotency_keys k where k.kind in ('create','modify','modify_unchanged','cancel','status') and not exists (select 1 from reservations r where r.id = k.reservation_id and r.venue_id = k.venue_id)`,
  // The feed sequence: the counter is at or above every event, and a later event never has a lower id.
  event_seq_above_counter: `select e.venue_id, max(e.seq) as max_seq, s.last_value from events e left join venue_sequences s on s.venue_id = e.venue_id and s.name = 'events' group by e.venue_id, s.last_value having s.last_value is null or max(e.seq) > s.last_value`,
  event_seq_vs_insert_order: `select e1.venue_id, e1.seq, e1.id, e2.seq as seq2, e2.id as id2 from events e1 join events e2 on e1.venue_id = e2.venue_id and e1.seq < e2.seq and e1.id > e2.id`,
  // The stored date is the venue-local date of the start.
  date_ne_local_start_date: `select r.id, r.date, r.starts_at, v.timezone, (r.starts_at at time zone v.timezone)::date as local_date from reservations r join venues v on v.id = r.venue_id where v.timezone in (select name from pg_timezone_names) and r.date <> (r.starts_at at time zone v.timezone)::date`,
  // Erasure leaves no guest data on the reservation.
  erased_with_guest_data: `select id, guest_name <> '' as name, guest_contact <> '' as contact, commentary <> '' as note, dietary is not null as dietary, guest_id is not null as guest from reservations where erased and (guest_name <> '' or guest_contact <> '' or commentary <> '' or dietary is not null or guest_id is not null)`,
  late_notice_off_booked: `select id, status, late_minutes from reservations where late_minutes is not null and status <> 'booked'`,
  // Guests stay inside their venue; a merged guest points at a guest of the same venue and holds no booking.
  guest_other_venue: `select r.id, r.venue_id, g.venue_id as guest_venue from reservations r join guests g on g.id = r.guest_id where g.venue_id <> r.venue_id`,
  guest_merge_dangling: `select g.id, g.merged_into from guests g where g.merged_into is not null and not exists (select 1 from guests t where t.id = g.merged_into and t.venue_id = g.venue_id)`,
  booked_on_merged_guest: `select r.id, r.guest_id from reservations r join guests g on g.id = r.guest_id where g.merged_into is not null`,
  waitlist_seated_without_reservation: `select w.id, w.reservation_id from waitlist w where w.status = 'seated' and not exists (select 1 from reservations r where r.id = w.reservation_id and r.venue_id = w.venue_id)`,
  waitlist_status_unknown: `select id, status from waitlist where status not in ('waiting','seated','cancelled')`,
};

type Reason = string;
const SQL_DIRECT = "the test writes the table directly (SQL or the ORM), not through the engine";

/**
 * Files that leave a state the rules forbid on purpose, with the check and why. A file not listed here is held to every
 * check. Add a line only for a test that seeds an impossible state to test something else, and say why.
 */
export const EXCEPTIONS: Record<string, Record<string, Reason>> = {
  "bind-limit.test.ts": {
    res_status_unknown: `${SQL_DIRECT}: bulk-inserts reservations with the legacy status 'completed' to pass the bind limit`,
  },
  "dietary.test.ts": {
    alloc_window_mismatch: `${SQL_DIRECT}: moves reservation dates without moving the allocation`,
    date_ne_local_start_date: `${SQL_DIRECT}: moves starts_at without the stored date`,
    waitlist_seated_without_reservation: `${SQL_DIRECT}: marks a waitlist row seated without a reservation, then tests erasure`,
  },
  "events-commit-order.test.ts": {
    version_ne_last_event: "the test appends events with chosen versions to test their numbering; the reservation row is not bumped",
  },
  "export-plan.test.ts": {
    event_seq_above_counter: "writes one row of every table with sentinel values, so the export has something in each; not a reachable state",
    guest_merge_dangling: "same sentinel rows (merged_into points at a guest that does not exist)",
    booked_on_merged_guest: "same sentinel rows",
    waitlist_seated_without_reservation: "same sentinel rows (a seated waitlist entry whose reservation id is a sentinel; the status itself must be valid since ADR-0048)",
  },
  "guest-merge.test.ts": {
    booked_on_merged_guest: `${SQL_DIRECT}: sets merged_into by hand to test the unmerge refusals`,
  },
  "guest-read.test.ts": {
    booked_on_merged_guest: `${SQL_DIRECT}: sets merged_into by hand to test that the list hides merged guests`,
  },
  "guests.test.ts": {
    erased_with_guest_data: `${SQL_DIRECT}: inserts legacy reservations (erased with a contact left) for the backfill`,
  },
  "late-notice.test.ts": {
    date_ne_local_start_date: `${SQL_DIRECT}: moves starts_at without the stored date`,
    alloc_window_mismatch: `${SQL_DIRECT}: moves starts_at and ends_at (set apart by the test) while the allocation keeps the old window`,
    res_window_not_positive: `${SQL_DIRECT}: moves starts_at and ends_at (set apart by the test) while the allocation keeps the old window`,
  },
  "link-resend.test.ts": {
    alloc_window_mismatch: `${SQL_DIRECT}: moves the reservation into the past or future without the allocation`,
    date_ne_local_start_date: `${SQL_DIRECT}: moves starts_at without the stored date`,
  },
  "move-reservation.test.ts": {
    alloc_active_mismatch: `${SQL_DIRECT}: sets attended, no_show and cancelled on a reservation whose allocation stays active, to test that move refuses it`,
    cancelled_with_allocation: `${SQL_DIRECT}: sets cancelled by hand to test that move refuses it`,
    cancelled_without_tombstone: `${SQL_DIRECT}: sets cancelled by hand to test that move refuses it`,
  },
  "public-booking.test.ts": {
    idem_orphan: "the grid test deletes the widget reservations by SQL and leaves their idempotency keys",
    alloc_window_mismatch: `${SQL_DIRECT}: moves a reservation into the past without the allocation, to test the per-contact cap`,
    date_ne_local_start_date: `${SQL_DIRECT}: moves starts_at without the stored date`,
  },
  "public-hardening.test.ts": {
    alloc_window_mismatch: `${SQL_DIRECT}: moves a booking to 2020 to test retention without moving its allocation`,
  },
  "public-waitlist.test.ts": {
    waitlist_seated_without_reservation: `${SQL_DIRECT}: marks a waitlist row seated without a reservation, to test that the cap does not count it`,
  },
  "reservation-read-bounds.test.ts": {
    date_ne_local_start_date: `${SQL_DIRECT}: bulk-inserts reservations with a date that is not the venue-local date of the start`,
  },
  "self-service.test.ts": {
    alloc_window_mismatch: `${SQL_DIRECT}: moves the start near now to test the cutoff, without the allocation`,
    date_ne_local_start_date: `${SQL_DIRECT}: moves starts_at without the stored date`,
  },
};

let client: pg.Client | null = null;
let unavailable = false;

async function connection(): Promise<pg.Client | null> {
  if (client || unavailable) return client;
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  // A dropped connection (a test that drops or restarts the database) must not end the run with an unhandled error.
  c.on("error", () => {
    if (client === c) client = null;
  });
  try {
    await c.connect();
    await c.query("set statement_timeout = '3s'");
    client = c;
  } catch {
    unavailable = true;
  }
  return client;
}

export async function closeInvariants(): Promise<void> {
  const c = client;
  client = null;
  await c?.end().catch(() => {});
}

/**
 * Empties every table of the worker's database. Each file starts on the state a fresh database has, whatever file ran
 * in this worker before it: a file truncates only the tables it knows, and a row an earlier file left in another
 * (events, say) would otherwise be read as broken state once this file truncated the table that explains it.
 * Keeps oauth_resource: the OAuth provider writes it when auth is created, as the test file is imported, before any hook.
 * Does nothing when the database or its tables do not exist yet (the upgrade tests build theirs in beforeAll).
 */
export async function clearLeftovers(): Promise<void> {
  const c = await connection();
  if (!c) return;
  try {
    await c.query("set statement_timeout = 0");
    const { rows } = await c.query<{ t: string }>("select quote_ident(tablename) as t from pg_tables where schemaname = 'public' and tablename <> 'oauth_resource'");
    if (rows.length > 0) await c.query(`truncate ${rows.map((r) => r.t).join(", ")} restart identity cascade`);
  } finally {
    await c.query("set statement_timeout = '3s'").catch(() => {});
  }
}

export type Violation = { check: string; rows: Record<string, unknown>[] };

/** Runs every check and returns the violations, minus the ones already reported (by `seen`) or excepted for `file`. */
export async function violations(file: string, seen: Set<string>, baseline = false): Promise<Violation[]> {
  const c = await connection();
  if (!c) return [];
  // The baseline, taken before a file's first test, records what an earlier file left behind: that is not this file's.
  const excepted = baseline ? {} : (EXCEPTIONS[file] ?? {});
  const found: Violation[] = [];
  for (const [check, text] of Object.entries(CHECKS)) {
    if (check in excepted) continue;
    try {
      const res = await c.query(`select * from (${text}) q limit 4`);
      const fresh = res.rows.filter((row) => {
        const key = `${check}:${JSON.stringify(row)}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      if (fresh.length > 0) found.push({ check, rows: fresh });
    } catch (error) {
      const code = (error as { code?: string }).code;
      // 42P01 / 42703: the test runs on an older or dropped schema (the upgrade tests). 57014: a lock or a long
      // statement held the query past 3 s; the next test sweeps again. 57P01 / 08xxx: the connection went away.
      if (code === "42P01" || code === "42703" || code === "57014") continue;
      if (c !== client || code === "57P01" || code?.startsWith("08") || code === undefined) continue;
      throw error;
    }
  }
  return found;
}
