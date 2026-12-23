// State invariants, checked after every test (hooked in setup.ts).
//
// Each check is a read-only query that returns the rows that BREAK a rule the engine keeps. A test that leaves such a
// row behind fails, unless its file is in EXCEPTIONS with the reason. The rules come from the invariant catalogue in
// the audit; the ones that only restate a database constraint are left out.
//
// A check never counts a row twice for the same file: a row left behind by test N is reported on test N, not on
// every test after it.
import { readdirSync, readFileSync } from "node:fs";
import pg from "pg";

// One query per file, named after its check, shared with the restore drill (scripts/drill.sh). The `--` lines at the
// top of a file say why the rule holds.
const QUERIES = new URL("../../../scripts/invariants/", import.meta.url);

export const CHECKS: Record<string, string> = Object.fromEntries(
  readdirSync(QUERIES)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => [file.slice(0, -4), readFileSync(new URL(file, QUERIES), "utf8").replace(/^--.*\n/gm, "").trim()]),
);
if (Object.keys(CHECKS).length === 0) throw new Error(`no invariant queries in ${QUERIES.pathname}`);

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
  "database-checks-upgrade.test.ts": {
    res_party_not_positive: `${SQL_DIRECT}: stores a party of 0 before the check exists and leaves it, to show the API still starts`,
    seated_without_active_table: `${SQL_DIRECT}: the bad row for reservations_late_only_booked is a seated reservation with no allocation`,
  },
  "dietary.test.ts": {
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
  },
  "link-resend.test.ts": {
    date_ne_local_start_date: `${SQL_DIRECT}: moves starts_at without the stored date`,
  },
  "public-booking.test.ts": {
    idem_orphan: "the grid test deletes the widget reservations by SQL and leaves their idempotency keys",
    date_ne_local_start_date: `${SQL_DIRECT}: moves starts_at without the stored date`,
  },
  "public-waitlist.test.ts": {
    waitlist_seated_without_reservation: `${SQL_DIRECT}: marks a waitlist row seated without a reservation, to test that the cap does not count it`,
  },
  "reservation-read-bounds.test.ts": {
    date_ne_local_start_date: `${SQL_DIRECT}: bulk-inserts reservations with a date that is not the venue-local date of the start`,
  },
  "self-service.test.ts": {
    date_ne_local_start_date: `${SQL_DIRECT}: moves starts_at without the stored date`,
  },
};

let client: pg.Client | null = null;
let unavailable = false;

async function connection(): Promise<pg.Client | null> {
  if (client || unavailable) return client;
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  // A dropped connection (the server restarted or ended it) must not end the run with an unhandled error.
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
 * Does nothing when there are no tables yet: a new worker database, or one an upgrade test emptied.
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
