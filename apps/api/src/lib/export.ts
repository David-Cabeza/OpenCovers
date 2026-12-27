// ADR-0047: a venue exports everything it holds, in one snapshot, streamed as it is read (C137 to C140).
import { getTableColumns, is } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { getTableConfig, PgTable, type PgColumn } from "drizzle-orm/pg-core";
import type { Pool, PoolClient } from "pg";
import * as schema from "../db/schema";
import { demoMode, poolSettings, sandboxLimits } from "../demo/settings";
import { recordMembershipAudit } from "./membership-audit";
import { CONTRACT_VERSION } from "./venue";

type Env = Record<string, string | undefined>;

const VENUE_ID = "The document names its venue once, in `venueId`.";

type Section =
  | "venue" | "onlineBooking" | "logo" | "services" | "tables" | "floorItems" | "members" | "invitations" | "apiKeys"
  | "webhooks" | "guests" | "guestAudit" | "reservations" | "tableAllocations" | "waitlist" | "blocklist" | "tombstones"
  | "sentEmails" | "audit" | "events";

export type PlanEntry =
  | {
      decision: "exported";
      section: Section;
      /** The SQL columns that go out, in this order. */
      columns: readonly string[];
      /** Every other SQL column, with why it stays in. */
      omit: Readonly<Record<string, string>>;
    }
  | { decision: "excluded" | "notVenueData"; reason: string };

/**
 * Every table of `db/schema.ts`, and what the export does with it: the table "Every table" of ADR-0047. The export
 * builds its queries from the `columns` here, and test/export-plan.test.ts fails when a table or a column of the
 * schema or the database has no decision.
 */
export const EXPORT_PLAN: Readonly<Record<string, PlanEntry>> = {
  venues: {
    decision: "exported",
    section: "venue",
    columns: [
      "id", "name", "timezone", "enabled", "notice_address", "notifications_enabled", "email_confirmed_by",
      "email_confirmed_at", "email_confirmed_digest", "email_confirmed_template", "from_email", "slot_interval_minutes",
      "lead_time_minutes", "last_seating_offset_minutes", "retention_days", "blocking_years", "phone_country",
      "turn_times", "overbooking_ceiling", "max_advance_days", "max_active_per_guest_per_day", "blocked_dates",
      "day_change_time", "public_profile_enabled", "public_street", "public_locality", "public_postal_code",
      "public_region", "public_country", "public_phone", "public_website_url", "public_booking_url", "public_cuisine",
      "public_price_range", "public_latitude", "public_longitude",
    ],
    omit: {
      resend_api_key: "A secret.",
      events_watermark: "The engine's record of where it pruned the event feed.",
    },
  },
  venue_online_booking: {
    decision: "exported",
    section: "onlineBooking",
    columns: [
      "enabled", "booking_key", "allowed_origins", "services", "weekdays", "min_party_size", "max_party_size",
      "lead_time_minutes", "max_advance_days", "self_service_cutoff_minutes", "max_open_bookings_per_contact",
      "confirmation_mode", "ask_consent", "locale", "theme", "privacy_notice_url", "controller_name",
      "controller_contact", "public_zones", "show_service_names", "waitlist_enabled", "updated_at",
    ],
    omit: { venue_id: VENUE_ID },
  },
  venue_logos: {
    decision: "exported",
    section: "logo",
    columns: ["public_id", "bytes", "content_type", "sha256", "width", "height", "byte_size", "version", "updated_at"],
    omit: { venue_id: VENUE_ID },
  },
  services: {
    decision: "exported",
    section: "services",
    columns: ["name", "open_start", "open_end", "min_party_size", "max_party_size", "days"],
    omit: { venue_id: VENUE_ID },
  },
  tables: {
    decision: "exported",
    section: "tables",
    columns: ["id", "name", "seats", "zone", "shape", "pos_x", "pos_y", "rotation"],
    omit: { venue_id: VENUE_ID },
  },
  floor_items: {
    decision: "exported",
    section: "floorItems",
    columns: ["id", "type", "label", "pos_x", "pos_y", "width", "height", "rotation"],
    omit: { venue_id: VENUE_ID },
  },
  venue_memberships: {
    decision: "exported",
    section: "members",
    columns: ["user_id", "role"],
    omit: { venue_id: VENUE_ID },
  },
  user: {
    decision: "exported",
    section: "members",
    columns: ["name", "email"],
    omit: {
      id: "The same value as the member's `userId`.",
      email_verified: "The account's, not the venue's.",
      image: "The account's, not the venue's.",
      created_at: "The account's, not the venue's.",
      updated_at: "The account's, not the venue's.",
      first_signup: "Marks the instance's owner.",
    },
  },
  invitations: {
    decision: "exported",
    section: "invitations",
    columns: ["id", "role", "email", "invited_by", "created_at", "expires_at", "redeemed_at", "redeemed_by", "revoked_at"],
    omit: { venue_id: VENUE_ID, token_hash: "A secret's hash." },
  },
  api_keys: {
    decision: "exported",
    section: "apiKeys",
    columns: ["principal", "role", "created_by"],
    omit: { hash: "The revoke handle. The key goes out as `keyId`, the reference events carry in `actor`." },
  },
  grants: {
    decision: "exported",
    section: "apiKeys",
    columns: ["granted_by"],
    omit: { key_hash: "The key's hash.", venue_id: VENUE_ID },
  },
  webhook_endpoints: {
    decision: "exported",
    section: "webhooks",
    columns: [
      "id", "url", "enabled", "last_event_id", "failures", "last_error", "next_attempt_at", "created_at", "created_by",
      "creator_departed_at",
    ],
    omit: { venue_id: VENUE_ID, secret: "A secret." },
  },
  guests: {
    decision: "exported",
    section: "guests",
    columns: ["id", "email", "phone", "name", "merged_into", "created_at", "last_visit_at"],
    omit: { venue_id: VENUE_ID },
  },
  guest_audit: {
    decision: "exported",
    section: "guestAudit",
    columns: ["guest_id", "action", "principal", "target_guest_id", "prior_state", "reservation_ids", "occurred_at"],
    omit: {
      venue_id: VENUE_ID,
      id: "An instance-wide counter.",
      left_ids: "Ties an erased guest to rows that can be another person's.",
    },
  },
  reservations: {
    decision: "exported",
    section: "reservations",
    columns: [
      "id", "date", "service", "zone", "starts_at", "ends_at", "party_size", "status", "version", "booked_via", "basis",
      "owner_principal", "guest_name", "guest_contact", "contact_key", "guest_id", "consent", "consent_recorded_at", "rating",
      "rating_recorded_at", "reconfirmation", "reconfirmation_recorded_at", "commentary", "late_minutes",
      "late_reported_at", "late_acknowledged_at", "dietary", "erased", "guest_locale", "created_at",
    ],
    omit: { venue_id: VENUE_ID },
  },
  table_allocations: {
    decision: "exported",
    section: "tableAllocations",
    columns: ["reservation_id", "table_id", "starts_at", "ends_at", "active"],
    omit: { venue_id: VENUE_ID },
  },
  waitlist: {
    decision: "exported",
    section: "waitlist",
    columns: [
      "id", "party_size", "zone", "guest_name", "guest_contact", "contact_key", "status", "reservation_id", "created_at", "date",
      "window_start", "window_end", "source", "consent_at",
    ],
    omit: { venue_id: VENUE_ID },
  },
  guest_blocklist: {
    decision: "exported",
    section: "blocklist",
    columns: ["id", "kind", "key_id", "reason", "created_by", "created_at"],
    omit: { venue_id: VENUE_ID, hash: "A keyed hash no one can match without this instance's key (ADR-0047, decision 4)." },
  },
  tombstones: {
    decision: "exported",
    section: "tombstones",
    columns: ["reservation_id", "hash", "created_at"],
    omit: { venue_id: VENUE_ID },
  },
  sent_emails: {
    decision: "exported",
    section: "sentEmails",
    columns: ["id", "reservation_id", "kind", "version", "created_at"],
    omit: { venue_id: VENUE_ID },
  },
  membership_audit: {
    decision: "exported",
    section: "audit",
    columns: [
      "seq", "action", "actor_user_id", "target_user_id", "invitation_id", "role", "blocklist_entry_id",
      "retention_days_from", "retention_days_to", "occurred_at",
    ],
    omit: { venue_id: VENUE_ID, id: "An instance-wide counter. `seq` goes out as `id` (ADR-0044)." },
  },
  events: {
    decision: "exported",
    section: "events",
    columns: ["seq", "type", "reservation_id", "version", "tombstone_hash", "placement", "channel", "actor", "occurred_at"],
    omit: { venue_id: VENUE_ID, id: "An instance-wide counter. `seq` goes out as `id` (ADR-0044)." },
  },
  idempotency_keys: { decision: "excluded", reason: "The engine's replay state, with no meaning outside it." },
  venue_sequences: { decision: "excluded", reason: "Two counters. The numbers they hand out are in `events` and `audit`." },
  email_outbox: { decision: "excluded", reason: "The engine's queue of mails that are due. `sentEmails` holds what left (ADR-0060)." },
  self_service_links: { decision: "excluded", reason: "A secret's hash and the life of that secret." },
  waitlist_links: { decision: "excluded", reason: "A secret's hash and the life of that secret." },
  blocked_data: { decision: "excluded", reason: "Sealed values: only `blocked:export` opens them. `blocked` counts them." },
  blocked_data_access: { decision: "excluded", reason: "The operator's record of opening sealed data (ADR-0045)." },
  demo_sandbox: { decision: "notVenueData", reason: "The demo's record of a visitor account." },
  session: { decision: "notVenueData", reason: "Session tokens." },
  account: { decision: "notVenueData", reason: "Passwords and provider tokens." },
  verification: { decision: "notVenueData", reason: "Sign-in and verification tokens." },
  oauth_client: { decision: "notVenueData", reason: "The instance's OAuth clients and their secrets." },
  oauth_resource: { decision: "notVenueData", reason: "Instance OAuth configuration." },
  oauth_client_resource: { decision: "notVenueData", reason: "Instance OAuth configuration." },
  oauth_refresh_token: { decision: "notVenueData", reason: "Tokens." },
  oauth_access_token: { decision: "notVenueData", reason: "Tokens." },
  oauth_consent: { decision: "notVenueData", reason: "An account's consent to an OAuth client." },
  oauth_client_assertion: { decision: "notVenueData", reason: "Replay protection for client assertions." },
};

/** Every table `db/schema.ts` declares, by SQL name. */
export const SCHEMA_TABLES: ReadonlyMap<string, PgTable> = new Map(
  (Object.values(schema) as unknown[])
    .filter((value): value is PgTable => is(value, PgTable))
    .map((table) => [getTableConfig(table).name, table]),
);

/** A JSON key that is not the column's camelCase name. */
const RENAMED: Readonly<Record<string, string>> = {
  "events.seq": "id",
  "membership_audit.seq": "id",
  "venue_logos.bytes": "data",
};

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
const UTC = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function columnOf(table: string, sqlName: string): { key: string; column: PgColumn } {
  const found = Object.entries(getTableColumns(SCHEMA_TABLES.get(table)!)).find(([, c]) => c.name === sqlName);
  if (!found) throw new Error(`EXPORT_PLAN names ${table}.${sqlName}, which db/schema.ts does not declare`);
  return { key: RENAMED[`${table}.${sqlName}`] ?? found[0], column: found[1] as PgColumn };
}

/** The value as it goes into the file: a timestamp in UTC with milliseconds, bytes in base64, the rest as JSON has it. */
function valueOf(alias: string, column: PgColumn): string {
  const ref = `${alias}.${quote(column.name)}`;
  const type = column.getSQLType();
  if (type.startsWith("timestamp") && type.endsWith("with time zone")) return `to_char(${ref} AT TIME ZONE 'UTC', ${UTC})`;
  if (type.startsWith("timestamp")) return `to_char(${ref}, ${UTC})`;
  if (type === "bytea") return `translate(encode(${ref}, 'base64'), E'\\n', '')`;
  return ref;
}

/** The exported columns of a table as `[key, SQL value]`, in the plan's order. */
function pairsOf(table: string, alias: string): [string, string][] {
  const entry = EXPORT_PLAN[table];
  if (entry?.decision !== "exported") throw new Error(`EXPORT_PLAN does not export ${table}`);
  return entry.columns.map((name) => {
    const { key, column } = columnOf(table, name);
    // The venue's own number goes out as a string `id`, as the feed and the audit read return it (ADR-0044).
    return [key, key === "id" && name === "seq" ? `${alias}.seq::text` : valueOf(alias, column)];
  });
}

/**
 * One JSON object as text. `json_build_object` takes at most 100 arguments, so a long row is built in parts whose
 * braces are dropped and joined. `json`, not `jsonb`, so the keys keep the plan's order.
 */
function objectOf(pairs: [string, string][]): string {
  const parts: string[] = [];
  for (let i = 0; i < pairs.length; i += 40) {
    const args = pairs.slice(i, i + 40).flatMap(([key, value]) => [`'${key}'`, value]);
    parts.push(`json_build_object(${args.join(", ")})::text`);
  }
  if (parts.length === 1) return parts[0]!;
  return `'{' || ${parts.map((part) => `substr(${part}, 2, length(${part}) - 2)`).join(` || ',' || `)} || '}'`;
}

interface SectionQuery {
  name: Section;
  shape: "object" | "array";
  from: string;
  where: string;
  /** The order of the rows and the page cursor: the primary key, or the venue's own number. */
  key: string[];
  row: string;
}

function primaryKeyOf(table: string, alias: string): string[] {
  const config = getTableConfig(SCHEMA_TABLES.get(table)!);
  const names = config.primaryKeys[0]?.columns.map((c) => c.name) ?? config.columns.filter((c) => c.primary).map((c) => c.name);
  return names.filter((name) => name !== "venue_id").map((name) => `${alias}.${quote(name)}`);
}

function single(name: Section, table: string, shape: "object" | "array", opts: { venueColumn?: string; key?: string[] } = {}): SectionQuery {
  return {
    name,
    shape,
    from: `${quote(table)} t`,
    where: `t.${quote(opts.venueColumn ?? "venue_id")} = $1`,
    key: opts.key ?? primaryKeyOf(table, "t"),
    row: objectOf(pairsOf(table, "t")),
  };
}

/** The sections in the order the document holds them: small ones first, the two largest last (ADR-0047). */
function sectionQueries(): SectionQuery[] {
  return [
    single("venue", "venues", "object", { venueColumn: "id" }),
    single("onlineBooking", "venue_online_booking", "object"),
    single("logo", "venue_logos", "object"),
    single("services", "services", "array"),
    single("tables", "tables", "array"),
    single("floorItems", "floor_items", "array"),
    {
      // An account in several venues: its name and email, never its other memberships.
      name: "members",
      shape: "array",
      from: `venue_memberships m JOIN "user" u ON u.id = m.user_id`,
      where: "m.venue_id = $1",
      key: ["m.user_id"],
      row: objectOf([...pairsOf("venue_memberships", "m"), ...pairsOf("user", "u")]),
    },
    single("invitations", "invitations", "array"),
    {
      // Keys granted this venue by name, with only the grant that names it. A key granted only `*` has no such grant.
      name: "apiKeys",
      shape: "array",
      from: "grants g JOIN api_keys k ON k.hash = g.key_hash",
      where: "g.venue_id = $1",
      key: ["k.hash"],
      row: objectOf([["keyId", `'key_' || left(k.hash, 12)`], ...pairsOf("api_keys", "k"), ...pairsOf("grants", "g")]),
    },
    single("webhooks", "webhook_endpoints", "array"),
    single("guests", "guests", "array"),
    single("guestAudit", "guest_audit", "array"),
    single("reservations", "reservations", "array"),
    single("tableAllocations", "table_allocations", "array"),
    single("waitlist", "waitlist", "array"),
    single("blocklist", "guest_blocklist", "array"),
    single("tombstones", "tombstones", "array"),
    single("sentEmails", "sent_emails", "array"),
    single("audit", "membership_audit", "array", { key: ["t.seq"] }),
    single("events", "events", "array", { key: ["t.seq"] }),
  ];
}

const SECTIONS = sectionQueries();
export const ARRAY_SECTIONS: readonly Section[] = SECTIONS.filter((s) => s.shape === "array").map((s) => s.name);

export const EXPORT_FORMAT = "opencovers-venue-export";
export const EXPORT_FORMAT_VERSION = 1;
export const PAGE_ROWS = 1000;

export interface ExportLimits {
  /** How long the snapshot may stay open. */
  snapshotMs: number;
  /** How long the engine waits for the reader to take the next page. */
  idleMs: number;
  /** One page query. */
  statementMs: number;
}

export const EXPORT_LIMITS: ExportLimits = { snapshotMs: 10 * 60_000, idleMs: 60_000, statementMs: 30_000 };
const IDLE_BACKSTOP_MS = 5_000;

export type ExportCause = "timeout" | "client_gone" | "error";
export type ExportOutcome = { complete: true } | { complete: false; cause: ExportCause };

export interface ExportRun {
  venueId: string;
  auditEntryId: string;
  /** When the snapshot was taken, ISO 8601 in UTC. */
  exportedAt: string;
  /** `opencovers-{venueId}-{YYYYMMDD}T{HHMMSS}Z.json`. */
  filename: string;
  /** The document, in pieces. Read it to the end, or call `stop`. */
  chunks: AsyncGenerator<string, void, undefined>;
  /** Aborts when the export is cut, whoever cut it. */
  signal: AbortSignal;
  /** Cuts the export: the reader left, or the caller gave up. */
  stop(cause: ExportCause): void;
  /** Settles once the export ended, complete or cut, and its connection went back to the pool. */
  done: Promise<ExportOutcome>;
}

export interface ExportOptions {
  limits?: Partial<ExportLimits>;
  /** Called once when the export ends, before `done` settles. */
  onEnd?: () => void;
  /** The end-of-export line. No value, name, email or part of the document reaches it (ADR-0047, Logging). */
  log?: (line: string) => void;
}

type DbWithPool = { $client: Pool };

/** Postgres ended the statement or the session for a time limit: `statement_timeout` or `idle_in_transaction_session_timeout`. */
function causeOf(err: unknown): ExportCause {
  const code = (err as { code?: string } | null)?.code;
  return code === "57014" || code === "25P03" ? "timeout" : "error";
}

/**
 * Writes the `venue_exported` audit entry, commits it, and opens the snapshot that holds it. `actorUserId` is the admin
 * who asked, or null for the operator's command. Unknown venue: nothing is written and the answer is `venue_not_found`.
 * The caller must read `chunks` to the end or call `stop`, or the connection stays out of the pool until a time limit.
 */
export async function startVenueExport(
  db: DbWithPool,
  venueId: string,
  actorUserId: string | null,
  options: ExportOptions = {},
): Promise<{ ok: true; run: ExportRun } | { ok: false; code: "venue_not_found" }> {
  const limits = { ...EXPORT_LIMITS, ...options.limits };
  const log = options.log ?? ((line: string) => console.log(line));
  const client: PoolClient = await db.$client.connect();
  let entered = false;
  let handedOver = false;
  try {
    const known = await client.query("SELECT 1 FROM venues WHERE id = $1", [venueId]);
    if (known.rowCount === 0) return { ok: false, code: "venue_not_found" };
    // Committed before the snapshot opens, so the export holds its own entry, and kept when the export is cut.
    const [seq] = await drizzle(client, { schema }).transaction((tx) =>
      recordMembershipAudit(tx, venueId, [{ action: "venue_exported", actorUserId }]),
    );
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    entered = true;
    await client.query(`SET LOCAL statement_timeout = ${Math.max(1, Math.round(limits.statementMs))}`);
    // Behind the engine's own idle timer, in case the process cannot run it.
    await client.query(`SET LOCAL idle_in_transaction_session_timeout = ${Math.max(1, Math.round(limits.idleMs)) + IDLE_BACKSTOP_MS}`);
    const head = await client.query<{ at: string; stamp: string; health: boolean }>(
      `SELECT to_char(now() AT TIME ZONE 'UTC', ${UTC}) AS at, to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD"T"HH24MISS"Z"') AS stamp,
        EXISTS (SELECT 1 FROM reservations WHERE venue_id = $1 AND dietary IS NOT NULL) AS health`,
      [venueId],
    );
    const { at, stamp, health } = head.rows[0]!;
    const run = streamExport(client, {
        venueId,
        auditEntryId: String(seq),
        exportedAt: at,
        filename: `opencovers-${venueId.replace(/[^A-Za-z0-9_-]/g, "_")}-${stamp}.json`,
        header: {
          format: EXPORT_FORMAT,
          formatVersion: EXPORT_FORMAT_VERSION,
          contractVersion: CONTRACT_VERSION,
          venueId,
          exportedAt: at,
          exportedBy: actorUserId,
          auditEntryId: String(seq),
          containsHealthData: health,
        },
        limits,
        log,
        onEnd: options.onEnd,
      });
    handedOver = true;
    return { ok: true, run };
  } catch (err) {
    if (entered) await client.query("ROLLBACK").catch(() => undefined);
    client.release(true);
    handedOver = true;
    throw err;
  } finally {
    if (!handedOver) client.release();
  }
}

function streamExport(
  client: PoolClient,
  setup: {
    venueId: string;
    auditEntryId: string;
    exportedAt: string;
    filename: string;
    header: Record<string, unknown>;
    limits: ExportLimits;
    log: (line: string) => void;
    onEnd?: () => void;
  },
): ExportRun {
  const { venueId, auditEntryId, limits } = setup;
  const started = Date.now();
  const counts: Record<string, number> = Object.fromEntries(ARRAY_SECTIONS.map((name) => [name, 0]));
  const aborter = new AbortController();
  let ended: ExportOutcome | null = null;
  let settle!: (outcome: ExportOutcome) => void;
  const done = new Promise<ExportOutcome>((resolve) => (settle = resolve));

  const onClientError = (err: unknown) => end({ complete: false, cause: causeOf(err) });
  client.on("error", onClientError);
  const snapshotTimer = setTimeout(() => end({ complete: false, cause: "timeout" }), limits.snapshotMs);
  let idleTimer: NodeJS.Timeout | undefined;
  const touch = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => end({ complete: false, cause: "timeout" }), limits.idleMs);
  };

  function end(outcome: ExportOutcome) {
    if (ended) return;
    ended = outcome;
    clearTimeout(snapshotTimer);
    clearTimeout(idleTimer);
    client.off("error", onClientError);
    // A cut export's connection is closed, not returned: that ends its transaction and any query still running. An
    // error the server still sends on it goes to the pool's listener (db/client.ts).
    client.release(outcome.complete ? undefined : true);
    const rows = Object.entries(counts).map(([name, n]) => `${name}=${n}`).join(" ");
    const state = outcome.complete ? "complete" : `cut cause=${outcome.cause}`;
    setup.log(`venue export venue=${venueId} entry=${auditEntryId} ${state} rows ${rows} duration_ms=${Date.now() - started}`);
    setup.onEnd?.();
    if (!outcome.complete) aborter.abort(outcome.cause);
    settle(outcome);
  }

  const query = async (text: string, params: unknown[]) => {
    if (ended) throw new Error("export ended");
    return client.query<Record<string, string>>(text, params);
  };

  async function* chunks(): AsyncGenerator<string, void, undefined> {
    try {
      touch();
      yield JSON.stringify(setup.header).slice(0, -1);
      touch();
      for (const section of SECTIONS) {
        const keys = section.key.map((expr, i) => `${expr} AS k${i}, `).join("");
        const base = `SELECT ${keys}${section.row} AS j FROM ${section.from} WHERE ${section.where}`;
        if (section.shape === "object") {
          const { rows } = await query(`${base} LIMIT 1`, [setup.venueId]);
          yield `,\n${JSON.stringify(section.name)}:${rows[0]?.j ?? "null"}`;
          touch();
          continue;
        }
        let after: string[] | null = null;
        let first = true;
        let opened = `,\n${JSON.stringify(section.name)}:[`;
        for (;;) {
          const cursor = after
            ? ` AND (${section.key.join(", ")}) > (${section.key.map((_, i) => `$${i + 2}`).join(", ")})`
            : "";
          const { rows } = await query(`${base}${cursor} ORDER BY ${section.key.join(", ")} LIMIT ${PAGE_ROWS}`, [setup.venueId, ...(after ?? [])]);
          if (rows.length > 0) {
            counts[section.name] += rows.length;
            yield `${opened}${first ? "\n" : ",\n"}${rows.map((row) => row.j).join(",\n")}`;
            touch();
            opened = "";
            first = false;
          }
          if (rows.length < PAGE_ROWS) break;
          const last = rows[rows.length - 1]!;
          after = section.key.map((_, i) => last[`k${i}`]!);
        }
        yield `${opened}]`;
        touch();
      }
      const blocked = await query(
        `SELECT count(*)::int AS rows, to_char(max(destroy_after) AT TIME ZONE 'UTC', ${UTC}) AS last FROM blocked_data WHERE venue_id = $1`,
        [setup.venueId],
      );
      const { rows, last } = blocked.rows[0] as unknown as { rows: number; last: string | null };
      await query("COMMIT", []);
      yield `,\n"blocked":${JSON.stringify({ rows, lastDestroyAfter: last })},\n"counts":${JSON.stringify(counts)},\n"complete":true}\n`;
      end({ complete: true });
    } catch (err) {
      end({ complete: false, cause: causeOf(err) });
      throw err;
    } finally {
      // The reader stopped asking (a `return()` on the generator) before the last piece.
      end({ complete: false, cause: "client_gone" });
    }
  }

  return {
    venueId,
    auditEntryId,
    exportedAt: setup.exportedAt,
    filename: setup.filename,
    chunks: chunks(),
    signal: aborter.signal,
    stop: (cause) => end({ complete: false, cause }),
    done,
  };
}

/** Exports running in this process: one per venue, and at most `limit` in all (ADR-0047, decision 3). */
export function createExportSlots(limit: number) {
  const running = new Set<string>();
  return {
    /** A release function, or null when the venue already exports or the instance runs `limit` exports. */
    take(venueId: string): (() => void) | null {
      if (running.has(venueId) || running.size >= limit) return null;
      running.add(venueId);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        running.delete(venueId);
      };
    },
    size: () => running.size,
  };
}

/**
 * `EXPORT_CONCURRENCY`, 2 unless set. Each export holds one pool connection for its whole length, so the API refuses to
 * start when the exports and the demo's sandbox builds would leave fewer than 3 of `DATABASE_POOL_MAX` (ADR-0047).
 */
export function exportConcurrencyFromEnv(env: Env = process.env): number {
  const value = env.EXPORT_CONCURRENCY;
  let limit = 2;
  if (value !== undefined && value !== "") {
    if (!/^[1-9][0-9]{0,2}$/.test(value)) throw new Error(`EXPORT_CONCURRENCY must be a positive integer. Got "${value}".`);
    limit = Number(value);
  }
  const pool = poolSettings(env).max;
  const builds = demoMode(env) ? sandboxLimits(env).provisionConcurrency : 0;
  if (pool - limit - builds < 3) {
    throw new Error(
      `EXPORT_CONCURRENCY (${limit})${builds > 0 ? ` and DEMO_PROVISION_CONCURRENCY (${builds})` : ""} must leave at least 3 connections of the pool (DATABASE_POOL_MAX=${pool}) free for everything else.`,
    );
  }
  return limit;
}
