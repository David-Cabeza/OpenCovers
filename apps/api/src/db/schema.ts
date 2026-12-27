import { sql } from "drizzle-orm";
import type {
  BlockedReason,
  BlockedSubjectKind,
  BlocklistReason,
  Consent,
  ContactKey,
  DateRange,
  PlacementChange,
  Rating,
  Reconfirmation,
  StoredDietary,
  TurnTime,
} from "./stored-types";
import {
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const DEFAULT_RETENTION_DAYS = 400;
/** ADR-0045, C133: the years a sealed copy is kept before it is destroyed, for a venue that never set its own. */
export const DEFAULT_BLOCKING_YEARS = 3;

export const venues = pgTable("venues", {
  id: text("id").primaryKey(),
  name: text("name").notNull().default(""),
  timezone: text("timezone").notNull().default("UTC"),
  enabled: boolean("enabled").notNull().default(false),
  noticeAddress: text("notice_address").notNull().default(""),
  // Null is `default` (ADR-0041, C115): `true` is `on`, `false` is `off`. Read the effective value through `lib/guest-email`.
  notificationsEnabled: boolean("notifications_enabled"),
  // The last confirmation of the sender and the identity guest email goes out with (C115). Account id with no FK, as
  // `actorUserId` of the audit log.
  emailConfirmedBy: text("email_confirmed_by"),
  emailConfirmedAt: timestamp("email_confirmed_at", { withTimezone: true }),
  emailConfirmedDigest: text("email_confirmed_digest"),
  emailConfirmedTemplate: text("email_confirmed_template"),
  resendApiKey: text("resend_api_key"),
  fromEmail: text("from_email").notNull().default(""),
  slotIntervalMinutes: integer("slot_interval_minutes").notNull().default(15),
  leadTimeMinutes: integer("lead_time_minutes").notNull().default(0),
  lastSeatingOffsetMinutes: integer("last_seating_offset_minutes").notNull().default(0),
  eventsWatermark: bigint("events_watermark", { mode: "number" }).notNull().default(0),
  retentionDays: integer("retention_days").notNull().default(DEFAULT_RETENTION_DAYS),
  blockingYears: integer("blocking_years").notNull().default(DEFAULT_BLOCKING_YEARS),
  phoneCountry: text("phone_country"),
  turnTimes: jsonb("turn_times").$type<TurnTime[]>().notNull().default([]),
  overbookingCeiling: integer("overbooking_ceiling").notNull().default(0),
  maxAdvanceDays: integer("max_advance_days"),
  maxActivePerGuestPerDay: integer("max_active_per_guest_per_day"),
  blockedDates: jsonb("blocked_dates").$type<DateRange[]>().notNull().default([]),
  // When the venue's day changes, `HH:MM` from 00:00 to 08:00 (ADR-0031, C99).
  dayChangeTime: text("day_change_time").notNull().default("05:00"),
  publicProfileEnabled: boolean("public_profile_enabled").notNull().default(false),
  publicStreet: text("public_street"),
  publicLocality: text("public_locality"),
  publicPostalCode: text("public_postal_code"),
  publicRegion: text("public_region"),
  publicCountry: text("public_country"),
  publicPhone: text("public_phone"),
  publicWebsiteUrl: text("public_website_url"),
  publicBookingUrl: text("public_booking_url"),
  publicCuisine: text("public_cuisine"),
  publicPriceRange: text("public_price_range"),
  publicLatitude: doublePrecision("public_latitude"),
  publicLongitude: doublePrecision("public_longitude"),
}, (t) => [
  check("venues_overbooking_ceiling", sql`${t.overbookingCeiling} >= 0 AND ${t.overbookingCeiling} <= 1000`),
  check("venues_day_change_time", sql`${t.dayChangeTime} ~ '^(0[0-7]:[0-5][0-9]|08:00)$'`),
  // The API takes 5 to 240 (C8). The check also keeps 1 to 4, which the API took before and the engine reads, and
  // refuses 0, a negative step or a step past 240 written by any path.
  check("venues_blocking_years", sql`${t.blockingYears} BETWEEN 1 AND 6`),
  check("venues_slot_interval", sql`${t.slotIntervalMinutes} BETWEEN 1 AND 240`),
  check("venues_max_advance_days", sql`${t.maxAdvanceDays} IS NULL OR (${t.maxAdvanceDays} >= 0 AND ${t.maxAdvanceDays} <= 1000)`),
  check(
    "venues_max_active_per_guest_per_day",
    sql`${t.maxActivePerGuestPerDay} IS NULL OR (${t.maxActivePerGuestPerDay} >= 1 AND ${t.maxActivePerGuestPerDay} <= 100)`,
  ),
  check(
    "venues_public_geo",
    sql`(${t.publicLatitude} IS NULL) = (${t.publicLongitude} IS NULL) AND (${t.publicLatitude} IS NULL OR (${t.publicLatitude} BETWEEN -90 AND 90 AND ${t.publicLongitude} BETWEEN -180 AND 180))`,
  ),
]);

export const services = pgTable(
  "services",
  {
    venueId: text("venue_id")
      .notNull()
      .references(() => venues.id),
    name: text("name").notNull(),
    openStart: text("open_start").notNull(),
    openEnd: text("open_end").notNull(),
    minPartySize: integer("min_party_size"),
    maxPartySize: integer("max_party_size"),
    // ISO weekdays (1 Monday to 7 Sunday) the service opens on. An overnight service
    // belongs to the day it opens. All seven by default.
    days: smallint("days").array().notNull().default(sql`'{1,2,3,4,5,6,7}'::smallint[]`),
  },
  (t) => [
    primaryKey({ columns: [t.venueId, t.name] }),
    // `HH:MM` from 00:00 to 24:00: what toMinutes reads. The API writes 00:00 to 23:59 (C8).
    check("services_open_start", sql`${t.openStart} ~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$'`),
    check("services_open_end", sql`${t.openEnd} ~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$'`),
    check(
      "services_days",
      sql`cardinality(${t.days}) BETWEEN 1 AND 7 AND ${t.days} <@ ARRAY[1,2,3,4,5,6,7]::smallint[]`,
    ),
    check(
      "services_party_size_limits",
      sql`(${t.minPartySize} IS NULL OR ${t.minPartySize} >= 1) AND (${t.maxPartySize} IS NULL OR ${t.maxPartySize} >= 1) AND (${t.minPartySize} IS NULL OR ${t.maxPartySize} IS NULL OR ${t.minPartySize} <= ${t.maxPartySize})`,
    ),
  ],
);

export const tables = pgTable(
  "tables",
  {
    id: text("id").notNull(),
    venueId: text("venue_id")
      .notNull()
      .references(() => venues.id),
    name: text("name").notNull().default(""),
    seats: integer("seats").notNull(),
    zone: text("zone").notNull().default(""),
    shape: text("shape").notNull().default("round"),
    posX: integer("pos_x").notNull().default(0),
    posY: integer("pos_y").notNull().default(0),
    rotation: integer("rotation").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.venueId, t.id] }), check("tables_seats", sql`${t.seats} >= 1`)],
);

export const guests = pgTable(
  "guests",
  {
    id: text("id").primaryKey(),
    venueId: text("venue_id")
      .notNull()
      .references(() => venues.id),
    email: text("email"),
    phone: text("phone"),
    name: text("name").notNull().default(""),
    mergedInto: text("merged_into"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastVisitAt: timestamp("last_visit_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("uq_guests_venue_email").on(t.venueId, t.email),
    uniqueIndex("uq_guests_venue_phone").on(t.venueId, t.phone),
    index("idx_guests_venue_last_visit").on(t.venueId, t.lastVisitAt),
    index("idx_guests_venue_merged_into").on(t.venueId, t.mergedInto).where(sql`${t.mergedInto} IS NOT NULL`),
  ],
);

export interface GuestSnapshot {
  email: string | null;
  phone: string | null;
  name: string;
  lastVisitAt: string;
}

export const guestAudit = pgTable(
  "guest_audit",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    venueId: text("venue_id")
      .notNull()
      .references(() => venues.id),
    guestId: text("guest_id").notNull(),
    action: text("action")
      .$type<"created" | "corrected" | "erased" | "expired" | "merged" | "unmerged">()
      .notNull(),
    principal: text("principal").notNull().default(""),
    targetGuestId: text("target_guest_id"),
    priorState: jsonb("prior_state").$type<GuestSnapshot>(),
    reservationIds: jsonb("reservation_ids").$type<string[]>(),
    // The rows and guest records an erasure left because they can be the erased guest's. Each goes when its own contact
    // does (lib/guests.ts, forgetLeft).
    leftIds: text("left_ids").array(),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("idx_guest_audit_left").on(t.venueId).where(sql`${t.leftIds} IS NOT NULL`),
    index("idx_guest_audit_venue_guest").on(t.venueId, t.guestId),
    index("idx_guest_audit_venue_target").on(t.venueId, t.targetGuestId),
  ],
);

export const reservations = pgTable(
  "reservations",
  {
    id: text("id").primaryKey(),
    venueId: text("venue_id")
      .notNull()
      .references(() => venues.id),
    date: date("date").notNull(),
    service: text("service").notNull().default(""),
    zone: text("zone").notNull().default(""),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    partySize: integer("party_size").notNull(),
    status: text("status").notNull(),
    version: integer("version").notNull().default(1),
    bookedVia: text("booked_via").notNull().default(""),
    basis: text("basis").notNull().default(""),
    ownerPrincipal: text("owner_principal").notNull().default(""),
    guestName: text("guest_name").notNull().default(""),
    guestContact: text("guest_contact").notNull().default(""),
    // `guestContact` normalized when the row was written, with the country the venue had then (ADR-0003). Empty when it
    // could not be read. Null with no contact, and in a row older than the column that the migration could not settle.
    contactKey: text("contact_key"),
    guestId: text("guest_id").references(() => guests.id),
    consent: text("consent").$type<Consent>().notNull().default("unknown"),
    consentRecordedAt: timestamp("consent_recorded_at", { withTimezone: true }),
    rating: integer("rating").$type<Rating>(),
    ratingRecordedAt: timestamp("rating_recorded_at", { withTimezone: true }),
    reconfirmation: text("reconfirmation").$type<Reconfirmation>().notNull().default("none"),
    reconfirmationRecordedAt: timestamp("reconfirmation_recorded_at", { withTimezone: true }),
    commentary: text("commentary").notNull().default(""),
    // A guest's late notice (ADR-0043). All three are null until a notice exists and again when the reservation leaves `booked`.
    lateMinutes: integer("late_minutes"),
    lateReportedAt: timestamp("late_reported_at", { withTimezone: true }),
    lateAcknowledgedAt: timestamp("late_acknowledged_at", { withTimezone: true }),
    // Allergies and diets (ADR-0027). Health data. Null means nothing declared.
    dietary: jsonb("dietary").$type<StoredDietary>(),
    erased: boolean("erased").notNull().default(false),
    guestLocale: text("guest_locale"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // ADR-0048: state that only code enforced before, now refused by the database (added NOT VALID, migration 0068).
    check("reservations_status", sql`${t.status} IN ('booked', 'seated', 'attended', 'no_show', 'cancelled')`),
    check("reservations_party_size", sql`${t.partySize} >= 1`),
    check("reservations_window", sql`${t.startsAt} < ${t.endsAt}`),
    check("reservations_late_only_booked", sql`${t.lateMinutes} IS NULL OR ${t.status} = 'booked'`),
    check(
      "reservations_guest_locale",
      sql`${t.guestLocale} IS NULL OR ${t.guestLocale} IN ('es', 'en', 'ca', 'fr', 'de', 'it', 'pt')`,
    ),
    check("reservations_late_minutes_range", sql`${t.lateMinutes} IS NULL OR ${t.lateMinutes} BETWEEN 1 AND 30`),
    check(
      "reservations_late_coherent",
      sql`(${t.lateMinutes} IS NULL) = (${t.lateReportedAt} IS NULL) AND (${t.lateAcknowledgedAt} IS NULL OR ${t.lateMinutes} IS NOT NULL)`,
    ),
    check("reservations_commentary_length", sql`char_length(${t.commentary}) <= 500`),
    check("reservations_dietary_object", sql`${t.dietary} IS NULL OR jsonb_typeof(${t.dietary}) = 'object'`),
    index("idx_reservations_venue_date").on(t.venueId, t.date),
    index("idx_reservations_venue_starts_at").on(t.venueId, t.startsAt),
    index("idx_reservations_venue_guest").on(t.venueId, t.guestId),
    index("idx_reservations_venue_owner").on(t.venueId, t.ownerPrincipal, t.startsAt),
    // For the bookings without tables, which have no exclusion index. `ends_at > from` skips the history without
    // assuming how long a booking lasts. Not partial on `status`: that would cost every status change its HOT update.
    index("idx_reservations_venue_ends_at").on(t.venueId, t.endsAt),
    index("idx_reservations_unlinked_retention")
      .on(t.venueId, t.endsAt, t.id)
      .where(sql`${t.guestId} is null and ${t.erased} = false and (${t.guestName} <> '' or ${t.guestContact} <> '' or ${t.commentary} <> '' or ${t.dietary} is not null)`),
  ],
);

export const tableAllocations = pgTable(
  "table_allocations",
  {
    reservationId: text("reservation_id")
      .notNull()
      .references(() => reservations.id),
    venueId: text("venue_id").notNull(),
    tableId: text("table_id").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    active: boolean("active").notNull().default(true),
  },
  (t) => [
    primaryKey({ columns: [t.reservationId, t.tableId] }),
    index("idx_allocations_venue_table").on(t.venueId, t.tableId),
  ],
);

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    key: text("key").notNull(),
    venueId: text("venue_id").notNull(),
    reservationId: text("reservation_id").notNull(),
    kind: text("kind").notNull(),
    version: integer("version").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.venueId, t.key] }),
    index("idx_idempotency_venue_reservation").on(t.venueId, t.reservationId),
  ],
);

export const events = pgTable(
  "events",
  {
    // The primary key only, never returned (ADR-0044): `seq` is the event's public id.
    id: bigserial("id", { mode: "number" }).primaryKey(),
    venueId: text("venue_id").notNull(),
    // The venue's own number for the event, handed out by `appendEvents` from `venue_sequences` (ADR-0044).
    seq: bigint("seq", { mode: "number" }).notNull(),
    type: text("type").notNull(),
    reservationId: text("reservation_id").notNull(),
    version: integer("version").notNull(),
    tombstoneHash: text("tombstone_hash"),
    // Where the booking was before and after a `modified` write (C91). Null on other types and on older rows.
    placement: jsonb("placement").$type<PlacementChange>(),
    // Who made the change (lib/origin.ts). Null on rows written before ADR-0023 and on system sweeps: unknown.
    channel: text("channel"),
    actor: text("actor"),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("idx_events_venue_occurred").on(t.venueId, t.occurredAt),
    index("idx_events_venue_reservation").on(t.venueId, t.reservationId),
    uniqueIndex("uq_events_venue_seq").on(t.venueId, t.seq),
    check("events_channel", sql`${t.channel} IS NULL OR ${t.channel} IN ('widget', 'staff', 'api', 'mcp')`),
  ],
);

/**
 * The last number a venue handed out in each of its series (ADR-0044). Only `appendEvents` writes the `events` row.
 * Never pruned, so a venue never reuses a number after retention deletes its events. The demo purge deletes it with
 * the sandbox's events (demo/purge.ts).
 */
export const venueSequences = pgTable(
  "venue_sequences",
  {
    // No foreign key, as on `events.venue_id`: the counter lives exactly as long as the venue's events. A row that
    // went while events remained would restart the numbers at 1 and collide with them.
    venueId: text("venue_id").notNull(),
    name: text("name").notNull(),
    lastValue: bigint("last_value", { mode: "number" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.venueId, t.name] }),
    check("venue_sequences_name", sql`${t.name} IN ('events', 'audit')`),
  ],
);

export const webhookEndpoints = pgTable(
  "webhook_endpoints",
  {
    id: text("id").primaryKey(),
    venueId: text("venue_id")
      .notNull()
      .references(() => venues.id),
    url: text("url").notNull(),
    secret: text("secret").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    lastEventId: bigint("last_event_id", { mode: "number" }).notNull(),
    failures: integer("failures").notNull().default(0),
    lastError: text("last_error"),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Set only for endpoints created by a staff session after ADR-0011.
    // Older rows and endpoints created with a key stay null (unknown).
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    // Set when the creator is removed from the venue. The endpoint keeps working.
    creatorDepartedAt: timestamp("creator_departed_at", { withTimezone: true }),
  },
  (t) => [
    index("idx_webhook_endpoints_venue").on(t.venueId),
    index("idx_webhook_endpoints_due").on(t.nextAttemptAt),
  ],
);

export const tombstones = pgTable("tombstones", {
  reservationId: text("reservation_id").primaryKey(),
  venueId: text("venue_id").notNull(),
  hash: text("hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const waitlist = pgTable(
  "waitlist",
  {
    id: text("id").primaryKey(),
    venueId: text("venue_id")
      .notNull()
      .references(() => venues.id),
    partySize: integer("party_size").notNull(),
    zone: text("zone").notNull().default(""),
    guestName: text("guest_name").notNull().default(""),
    guestContact: text("guest_contact").notNull().default(""),
    // As in `reservations`.
    contactKey: text("contact_key"),
    status: text("status").notNull().default("waiting"),
    reservationId: text("reservation_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // ADR-0021, section 3. A null date is the same-day queue staff add to; the public join sets a date, an optional
    // window of local times and `source` `widget` (C69). `consent_at` is set only when the join sent
    // `emailConsent: true`, so a widget entry may have none (C70, ADR-0040).
    date: date("date", { mode: "string" }),
    windowStart: text("window_start"),
    windowEnd: text("window_end"),
    source: text("source").notNull().default("staff"),
    consentAt: timestamp("consent_at", { withTimezone: true }),
  },
  (t) => [
    index("idx_waitlist_venue_created").on(t.venueId, t.createdAt),
    index("idx_waitlist_venue_date").on(t.venueId, t.date),
    check("waitlist_status", sql`${t.status} IN ('waiting', 'seated', 'cancelled')`),
    check("waitlist_party_size", sql`${t.partySize} >= 1`),
    check("waitlist_seated_reservation", sql`${t.status} <> 'seated' OR ${t.reservationId} IS NOT NULL`),
    check("waitlist_source", sql`${t.source} IN ('staff', 'widget')`),
    check(
      "waitlist_window",
      sql`(${t.windowStart} IS NULL AND ${t.windowEnd} IS NULL) OR (${t.windowStart} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ${t.windowEnd} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ${t.windowStart} < ${t.windowEnd})`,
    ),
    check("waitlist_widget_entry", sql`${t.source} = 'staff' OR ${t.date} IS NOT NULL`),
  ],
);

export const sentEmails = pgTable(
  "sent_emails",
  {
    id: text("id").primaryKey(),
    venueId: text("venue_id")
      .notNull()
      .references(() => venues.id),
    reservationId: text("reservation_id").notNull(),
    kind: text("kind").notNull(),
    version: integer("version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("idx_sent_emails_venue_reservation").on(t.venueId, t.reservationId),
    uniqueIndex("uq_sent_emails_once").on(
      t.venueId,
      t.reservationId,
      t.kind,
      t.version,
    ),
  ],
);

/**
 * ADR-0060: a mail that is due and has not left, at most one per reservation and recipient. It holds no name, address,
 * text, link or Resend key: each attempt reads those from the reservation and the venue.
 */
export const emailOutbox = pgTable(
  "email_outbox",
  {
    reservationId: text("reservation_id")
      .notNull()
      .references(() => reservations.id, { onDelete: "cascade" }),
    recipient: text("recipient").$type<"guest" | "venue">().notNull(),
    venueId: text("venue_id")
      .notNull()
      .references(() => venues.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"confirmation" | "cancellation" | "notice" | "cancellation_notice">().notNull(),
    /** The reservation's version in the write that asked for the mail. */
    version: integer("version").notNull(),
    /** The guest has had no confirmation of this booking yet. */
    first: boolean("first").notNull().default(false),
    state: text("state").$type<"pending" | "failed" | "uncertain">().notNull().default("pending"),
    /** The `Idempotency-Key` of the next request. Random, so it names no one and no restore repeats it. */
    mailKey: uuid("mail_key").notNull(),
    /** A request with this key may have left. */
    inDoubt: boolean("in_doubt").notNull().default(false),
    /** New each time a worker takes the row. Null until one does. */
    claim: uuid("claim"),
    attempts: integer("attempts").notNull().default(0),
    /** `no_answer`, `on_hold`, `restored`, or the HTTP status and error name. Never Resend's message: it can quote the mail. */
    lastError: text("last_error"),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.reservationId, t.recipient] }),
    index("idx_email_outbox_due").on(t.nextAttemptAt).where(sql`${t.state} = 'pending'`),
    index("idx_email_outbox_finished").on(t.finishedAt).where(sql`${t.state} <> 'pending'`),
    check("email_outbox_recipient", sql`${t.recipient} IN ('guest', 'venue')`),
    check(
      "email_outbox_kind",
      sql`(${t.recipient} = 'guest' AND ${t.kind} IN ('confirmation', 'cancellation')) OR (${t.recipient} = 'venue' AND ${t.kind} IN ('notice', 'cancellation_notice'))`,
    ),
    check("email_outbox_state", sql`${t.state} IN ('pending', 'failed', 'uncertain')`),
    check("email_outbox_finished", sql`(${t.finishedAt} IS NULL) = (${t.state} = 'pending')`),
    // Resend forgets an idempotency key after 24 hours, so no code may keep a mail waiting longer than this.
    check("email_outbox_expires", sql`${t.expiresAt} - ${t.createdAt} <= interval '20 hours'`),
  ],
);

export const floorItems = pgTable(
  "floor_items",
  {
    id: text("id").primaryKey(),
    venueId: text("venue_id")
      .notNull()
      .references(() => venues.id),
    type: text("type").notNull(),
    label: text("label").notNull().default(""),
    posX: integer("pos_x").notNull().default(0),
    posY: integer("pos_y").notNull().default(0),
    width: integer("width").notNull().default(80),
    height: integer("height").notNull().default(40),
    rotation: integer("rotation").notNull().default(0),
  },
  (t) => [index("idx_floor_items_venue").on(t.venueId)],
);

export const apiKeys = pgTable(
  "api_keys",
  {
    hash: text("hash").primaryKey(),
    principal: text("principal").notNull(),
    role: text("role").notNull().default("read"),
    // The staff member who minted the key. Null for keys made before ADR-0011
    // and for keys made through the global admin-key route.
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  },
  (t) => [check("api_keys_role", sql`${t.role} IN ('read', 'write', 'admin')`)],
);

export const grants = pgTable(
  "grants",
  {
    keyHash: text("key_hash")
      .notNull()
      .references(() => apiKeys.hash),
    venueId: text("venue_id").notNull(),
    // The staff member who gave the key this venue's grant (ADR-0011, amendment of 2026-12-08). Null for a grant
    // given with a key or through the instance key route, and when the account is deleted.
    grantedBy: text("granted_by").references(() => user.id, { onDelete: "set null" }),
  },
  (t) => [primaryKey({ columns: [t.keyHash, t.venueId] })],
);

export const user = pgTable(
  "user",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").notNull(),
    image: text("image"),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
    firstSignup: boolean("first_signup").notNull().default(false),
  },
  (t) => [
    uniqueIndex("uq_user_first_signup")
      .on(t.firstSignup)
      .where(sql`${t.firstSignup}`),
  ],
);

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at").notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at"),
  updatedAt: timestamp("updated_at"),
});

export const venueMemberships = pgTable(
  "venue_memberships",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    venueId: text("venue_id")
      .notNull()
      .references(() => venues.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("read"),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.venueId] }),
    check("venue_memberships_role", sql`${t.role} IN ('read', 'write', 'admin')`),
  ],
);

export const invitations = pgTable(
  "invitations",
  {
    id: text("id").primaryKey(),
    venueId: text("venue_id")
      .notNull()
      .references(() => venues.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    email: text("email"),
    tokenHash: text("token_hash").notNull(),
    invitedBy: text("invited_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    redeemedAt: timestamp("redeemed_at", { withTimezone: true }),
    redeemedBy: text("redeemed_by").references(() => user.id, { onDelete: "set null" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    index("idx_invitations_venue").on(t.venueId, t.createdAt),
    index("idx_invitations_expires").on(t.expiresAt),
    check("invitations_role", sql`${t.role} IN ('read', 'write', 'admin')`),
    check("invitations_not_both", sql`${t.redeemedAt} IS NULL OR ${t.revokedAt} IS NULL`),
  ],
);

export const membershipAudit = pgTable(
  "membership_audit",
  {
    // The primary key only, never returned (ADR-0044): `seq` is the entry's public id.
    id: bigserial("id", { mode: "number" }).primaryKey(),
    venueId: text("venue_id")
      .notNull()
      .references(() => venues.id, { onDelete: "cascade" }),
    // The venue's own number for the entry, from its `audit` row in `venue_sequences` (ADR-0044).
    seq: bigint("seq", { mode: "number" }).notNull(),
    action: text("action")
      .$type<
        | "invited"
        | "invite_revoked"
        | "redeemed"
        | "member_removed"
        | "role_changed"
        | "creator_transferred"
        | "guest_blocked"
        | "guest_unblocked"
        | "retention_changed"
        | "email_identity_confirmed"
        | "venue_exported"
        | "password_reset"
      >()
      .notNull(),
    actorUserId: text("actor_user_id"),
    targetUserId: text("target_user_id"),
    invitationId: text("invitation_id"),
    role: text("role"),
    blocklistEntryId: text("blocklist_entry_id"),
    retentionDaysFrom: integer("retention_days_from"),
    retentionDaysTo: integer("retention_days_to"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_membership_audit_venue").on(t.venueId, t.occurredAt),
    uniqueIndex("uq_membership_audit_venue_seq").on(t.venueId, t.seq),
    check(
      "membership_audit_action",
      sql`${t.action} IN ('invited', 'invite_revoked', 'redeemed', 'member_removed', 'role_changed', 'creator_transferred', 'guest_blocked', 'guest_unblocked', 'retention_changed', 'email_identity_confirmed', 'venue_exported', 'password_reset')`,
    ),
  ],
);

export const guestBlocklist = pgTable(
  "guest_blocklist",
  {
    id: text("id").primaryKey(),
    venueId: text("venue_id")
      .notNull()
      .references(() => venues.id, { onDelete: "cascade" }),
    kind: text("kind").$type<ContactKey["kind"]>().notNull(),
    keyId: text("key_id").notNull(),
    hash: text("hash").notNull(),
    reason: text("reason").$type<BlocklistReason>(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("uq_guest_blocklist_venue_key_hash").on(t.venueId, t.keyId, t.hash),
    index("idx_guest_blocklist_venue_created").on(t.venueId, t.createdAt),
    check("guest_blocklist_kind", sql`${t.kind} IN ('email', 'phone')`),
    check(
      "guest_blocklist_reason",
      sql`${t.reason} IS NULL OR ${t.reason} IN ('no_show', 'late_cancellation', 'conduct', 'other')`,
    ),
    check("guest_blocklist_key_id", sql`${t.keyId} ~ '^[0-9a-f]{16}$'`),
    check("guest_blocklist_hash", sql`${t.hash} ~ '^[0-9a-f]{64}$'`),
  ],
);

export const venueOnlineBooking = pgTable(
  "venue_online_booking",
  {
    venueId: text("venue_id")
      .primaryKey()
      .references(() => venues.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(false),
    bookingKey: text("booking_key"),
    allowedOrigins: jsonb("allowed_origins").$type<string[]>().notNull().default([]),
    services: jsonb("services").$type<string[]>(),
    weekdays: smallint("weekdays").array(),
    minPartySize: integer("min_party_size").notNull().default(1),
    maxPartySize: integer("max_party_size").notNull().default(8),
    leadTimeMinutes: integer("lead_time_minutes").notNull().default(0),
    maxAdvanceDays: integer("max_advance_days"),
    selfServiceCutoffMinutes: integer("self_service_cutoff_minutes").notNull().default(120),
    maxOpenBookingsPerContact: integer("max_open_bookings_per_contact").default(2),
    confirmationMode: text("confirmation_mode").notNull().default("auto"),
    askConsent: boolean("ask_consent").notNull().default(false),
    locale: text("locale").notNull().default("es"),
    theme: jsonb("theme").$type<Record<string, unknown>>().notNull().default({}),
    privacyNoticeUrl: text("privacy_notice_url"),
    // C110: the controller of the guest's data, when the venue's name is not it, and how to reach them.
    controllerName: text("controller_name"),
    controllerContact: text("controller_contact"),
    // ADR-0021, section 2: the table zones the widget lets a guest pick, and whether it names the service of a time.
    publicZones: jsonb("public_zones").$type<string[]>().notNull().default([]),
    showServiceNames: boolean("show_service_names").notNull().default(false),
    // ADR-0021, section 3: whether guests may join the waitlist for a date. Set true only while email is on (C68).
    waitlistEnabled: boolean("waitlist_enabled").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("uq_venue_online_booking_key").on(t.bookingKey),
    check("venue_online_booking_key", sql`${t.bookingKey} IS NULL OR ${t.bookingKey} ~ '^pk_[A-Za-z0-9_-]{22}$'`),
    check(
      "venue_online_booking_party",
      sql`${t.minPartySize} BETWEEN 1 AND 100 AND ${t.maxPartySize} BETWEEN 1 AND 100 AND ${t.minPartySize} <= ${t.maxPartySize}`,
    ),
    check("venue_online_booking_lead", sql`${t.leadTimeMinutes} BETWEEN 0 AND 10080`),
    check("venue_online_booking_horizon", sql`${t.maxAdvanceDays} IS NULL OR ${t.maxAdvanceDays} BETWEEN 0 AND 1000`),
    check("venue_online_booking_cutoff", sql`${t.selfServiceCutoffMinutes} BETWEEN 0 AND 10080`),
    check(
      "venue_online_booking_open_cap",
      sql`${t.maxOpenBookingsPerContact} IS NULL OR ${t.maxOpenBookingsPerContact} BETWEEN 1 AND 20`,
    ),
    check("venue_online_booking_mode", sql`${t.confirmationMode} = 'auto'`),
    check("venue_online_booking_locale", sql`${t.locale} IN ('es', 'en', 'ca', 'fr', 'de', 'it', 'pt')`),
    check(
      "venue_online_booking_weekdays",
      sql`${t.weekdays} IS NULL OR (cardinality(${t.weekdays}) BETWEEN 1 AND 7 AND ${t.weekdays} <@ ARRAY[1,2,3,4,5,6,7]::smallint[])`,
    ),
    check("venue_online_booking_services", sql`${t.services} IS NULL OR jsonb_array_length(${t.services}) >= 1`),
    check(
      "venue_online_booking_public_zones",
      sql`jsonb_array_length(${t.publicZones}) = 0 OR jsonb_array_length(${t.publicZones}) BETWEEN 2 AND 10`,
    ),
    check("venue_online_booking_origins", sql`jsonb_array_length(${t.allowedOrigins}) <= 10`),
    check(
      "venue_online_booking_controller_name",
      sql`${t.controllerName} IS NULL OR char_length(${t.controllerName}) BETWEEN 1 AND 200`,
    ),
    check(
      "venue_online_booking_controller_contact",
      sql`${t.controllerContact} IS NULL OR char_length(${t.controllerContact}) BETWEEN 1 AND 300`,
    ),
    check(
      "venue_online_booking_privacy_url",
      sql`${t.privacyNoticeUrl} IS NULL OR (${t.privacyNoticeUrl} ~* '^https://[^/?#@[:space:][:cntrl:]]' AND ${t.privacyNoticeUrl} !~ '[[:space:][:cntrl:]]' AND char_length(${t.privacyNoticeUrl}) <= 2048)`,
    ),
  ],
);

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

// ADR-0042: a venue's uploaded logo, one row per venue. A removal empties the image columns and keeps the row, so
// `version` never goes back to 1. The bytes are the stored file after the metadata was stripped (C118).
export const venueLogos = pgTable(
  "venue_logos",
  {
    venueId: text("venue_id")
      .primaryKey()
      .references(() => venues.id, { onDelete: "cascade" }),
    publicId: text("public_id").notNull(),
    bytes: bytea("bytes"),
    contentType: text("content_type"),
    sha256: text("sha256"),
    width: integer("width"),
    height: integer("height"),
    byteSize: integer("byte_size"),
    version: integer("version").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("uq_venue_logos_public_id").on(t.publicId),
    check("venue_logos_public_id", sql`${t.publicId} ~ '^[A-Za-z0-9_-]{22}$'`),
    check("venue_logos_version", sql`${t.version} >= 1`),
    // All six image columns are set, or none is (a removed logo). Each check below passes on null.
    check(
      "venue_logos_image",
      sql`num_nulls(${t.bytes}, ${t.contentType}, ${t.sha256}, ${t.width}, ${t.height}, ${t.byteSize}) IN (0, 6)`,
    ),
    check("venue_logos_content_type", sql`${t.contentType} IN ('image/png', 'image/jpeg')`),
    check("venue_logos_sha256", sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    check("venue_logos_pixels", sql`${t.width} BETWEEN 64 AND 1024 AND ${t.height} BETWEEN 64 AND 1024`),
    check("venue_logos_byte_size", sql`${t.byteSize} BETWEEN 1 AND 204800 AND ${t.byteSize} = octet_length(${t.bytes})`),
  ],
);

// ADR-0045: guest values sealed before erasure, retention or a change clears them (LOPDGDD art. 32). No column holds a
// value in clear: only the private key, which the server never holds, opens `sealed`. RESTRICT keeps a venue with
// sealed rows from being deleted, so a removal has to deliver and destroy them first (decision 14).
export const blockedData = pgTable(
  "blocked_data",
  {
    id: text("id").primaryKey(),
    venueId: text("venue_id")
      .notNull()
      .references(() => venues.id, { onDelete: "restrict" }),
    subjectKind: text("subject_kind").$type<BlockedSubjectKind>().notNull(),
    subjectId: text("subject_id").notNull(),
    reason: text("reason").$type<BlockedReason>().notNull(),
    blockedAt: timestamp("blocked_at", { withTimezone: true }).notNull(),
    destroyAfter: timestamp("destroy_after", { withTimezone: true }).notNull(),
    keyId: text("key_id").notNull(),
    sealed: bytea("sealed").notNull(),
  },
  (t) => [
    index("idx_blocked_data_venue_destroy").on(t.venueId, t.destroyAfter),
    check(
      "blocked_data_subject_kind",
      sql`${t.subjectKind} IN ('reservation', 'guest', 'waitlist', 'blocklist', 'merge_state')`,
    ),
    check("blocked_data_reason", sql`${t.reason} IN ('erasure', 'retention', 'rectification', 'withdrawal')`),
    check("blocked_data_dates", sql`${t.destroyAfter} > ${t.blockedAt}`),
    check("blocked_data_key_id", sql`${t.keyId} ~ '^[0-9a-f]{16}$'`),
  ],
);

// ADR-0045: one row for each run of the operator's export that opened sealed rows (C135). It holds no value.
export const blockedDataAccess = pgTable(
  "blocked_data_access",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    venueId: text("venue_id")
      .notNull()
      .references(() => venues.id, { onDelete: "restrict" }),
    // The reference of the request the export answers.
    reason: text("reason").notNull(),
    // The `--subject` filter, null when the export opened every row of the venue.
    subjectId: text("subject_id"),
    rowsOpened: integer("rows_opened").notNull(),
    accessedAt: timestamp("accessed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_blocked_data_access_venue").on(t.venueId, t.accessedAt),
    check("blocked_data_access_reason", sql`char_length(btrim(${t.reason})) BETWEEN 1 AND 500`),
    check("blocked_data_access_rows", sql`${t.rowsOpened} >= 1`),
  ],
);

// ADR-0017: the capability links of a reservation. Only the SHA-256 of the secret is stored. A create, a replay and a
// staff reissue leave one live link; a lost-link resend adds one without revoking the guest's (C51).
export const selfServiceLinks = pgTable(
  "self_service_links",
  {
    id: text("id").primaryKey(),
    venueId: text("venue_id")
      .notNull()
      .references(() => venues.id, { onDelete: "cascade" }),
    reservationId: text("reservation_id")
      .notNull()
      .references(() => reservations.id, { onDelete: "cascade" }),
    secretHash: text("secret_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    // The public key of the guest cancel that revoked the link, so a repeat of that cancel can replay.
    cancelKey: text("cancel_key"),
  },
  (t) => [
    index("idx_self_service_links_live").on(t.reservationId).where(sql`${t.revokedAt} IS NULL`),
    index("idx_self_service_links_expires").on(t.expiresAt),
    check("self_service_links_hash", sql`${t.secretHash} ~ '^[0-9a-f]{64}$'`),
    check("self_service_links_cancel_revoked", sql`${t.cancelKey} IS NULL OR ${t.revokedAt} IS NOT NULL`),
  ],
);

// ADR-0021, section 3: the leave link of one public waitlist entry, in a table of its own so that a booking token
// never names an entry and a waitlist token never names a booking (C74). Only the SHA-256 of the secret is stored.
// The row goes with its entry, so erasure and retention end the link with the entry (C78).
export const waitlistLinks = pgTable(
  "waitlist_links",
  {
    id: text("id").primaryKey(),
    venueId: text("venue_id")
      .notNull()
      .references(() => venues.id, { onDelete: "cascade" }),
    entryId: text("entry_id")
      .notNull()
      .references(() => waitlist.id, { onDelete: "cascade" }),
    secretHash: text("secret_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    // The public key of the guest leave that revoked the link, so a repeat of that leave can replay (C75).
    leaveKey: text("leave_key"),
  },
  (t) => [
    uniqueIndex("uq_waitlist_links_entry").on(t.entryId),
    check("waitlist_links_hash", sql`${t.secretHash} ~ '^[0-9a-f]{64}$'`),
    check("waitlist_links_leave_revoked", sql`${t.leaveKey} IS NULL OR ${t.revokedAt} IS NOT NULL`),
  ],
);

// Hosted demo (ADR-0022). One sandbox venue per account. The rows vanish with the account or the venue.
export const demoSandboxes = pgTable("demo_sandbox", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  venueId: text("venue_id")
    .notNull()
    .unique()
    .references(() => venues.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // The last use, which starts the 14-day expiry: a sign-in, or a later request authenticated by the owner's session or
  // by a key of the venue (demo/activity.ts). The column keeps its first name, from when only a sign-in counted.
  lastUsedAt: timestamp("last_sign_in_at", { withTimezone: true }).notNull().defaultNow(),
  // The visitor's address with Gmail dots and +tags removed (demo/normalize.ts). One sandbox per value (audit F4).
  normalizedEmail: text("normalized_email").notNull().unique(),
  // When the owner reset the demo in the last 24 hours, carried from each sandbox to the next (demo/reset.ts).
  resetAt: timestamp("reset_at", { withTimezone: true }).array().notNull().default(sql`'{}'::timestamptz[]`),
});

// Tables of @better-auth/oauth-provider (ADR-0014). The plugin owns their shape;
// keep them in step with its schema when Better Auth is upgraded.
export const oauthClient = pgTable(
  "oauth_client",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull().unique(),
    clientSecret: text("client_secret"),
    clientDiscoveryId: text("client_discovery_id"),
    disabled: boolean("disabled").default(false),
    skipConsent: boolean("skip_consent"),
    enableEndSession: boolean("enable_end_session"),
    subjectType: text("subject_type"),
    scopes: text("scopes").array(),
    clientCredentialsScopes: text("client_credentials_scopes").array().default(sql`'{}'::text[]`),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at"),
    updatedAt: timestamp("updated_at"),
    name: text("name"),
    uri: text("uri"),
    icon: text("icon"),
    contacts: text("contacts").array(),
    tos: text("tos"),
    policy: text("policy"),
    softwareId: text("software_id"),
    softwareVersion: text("software_version"),
    softwareStatement: text("software_statement"),
    redirectUris: text("redirect_uris").array().notNull(),
    postLogoutRedirectUris: text("post_logout_redirect_uris").array(),
    backchannelLogoutUri: text("backchannel_logout_uri"),
    backchannelLogoutSessionRequired: boolean("backchannel_logout_session_required"),
    tokenEndpointAuthMethod: text("token_endpoint_auth_method"),
    applicationType: text("application_type"),
    jwks: text("jwks"),
    jwksUri: text("jwks_uri"),
    grantTypes: text("grant_types").array(),
    responseTypes: text("response_types").array(),
    requirePKCE: boolean("require_pkce"),
    dpopBoundAccessTokens: boolean("dpop_bound_access_tokens").default(false),
    referenceId: text("reference_id"),
    metadata: jsonb("metadata"),
  },
  (t) => [
    index("idx_oauth_client_user").on(t.userId),
    // ADR-0014: PKCE is required and consent is never skipped, whatever code writes the row.
    check("oauth_client_require_pkce", sql`${t.requirePKCE} IS NOT FALSE`),
    check("oauth_client_no_skip_consent", sql`${t.skipConsent} IS NOT TRUE`),
  ],
);

export const oauthResource = pgTable("oauth_resource", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull().unique(),
  name: text("name").notNull(),
  accessTokenTtl: integer("access_token_ttl"),
  refreshTokenTtl: integer("refresh_token_ttl"),
  signingAlgorithm: text("signing_algorithm"),
  signingKeyId: text("signing_key_id"),
  allowedScopes: text("allowed_scopes").array(),
  customClaims: jsonb("custom_claims"),
  dpopBoundAccessTokensRequired: boolean("dpop_bound_access_tokens_required").default(false),
  disabled: boolean("disabled").default(false),
  createdAt: timestamp("created_at"),
  updatedAt: timestamp("updated_at"),
  policyVersion: integer("policy_version").default(1),
  metadata: jsonb("metadata"),
});

export const oauthClientResource = pgTable(
  "oauth_client_resource",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    resourceId: text("resource_id")
      .notNull()
      .references(() => oauthResource.identifier, { onDelete: "cascade" }),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at"),
  },
  (t) => [
    index("idx_oauth_client_resource_client").on(t.clientId),
    index("idx_oauth_client_resource_resource").on(t.resourceId),
    uniqueIndex("uq_oauth_client_resource").on(t.clientId, t.resourceId),
  ],
);

export const oauthRefreshToken = pgTable(
  "oauth_refresh_token",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId),
    sessionId: text("session_id").references(() => session.id, { onDelete: "set null" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    expiresAt: timestamp("expires_at"),
    createdAt: timestamp("created_at"),
    revoked: timestamp("revoked"),
    rotatedAt: timestamp("rotated_at"),
    rotationReplayResponse: text("rotation_replay_response"),
    rotationReplayExpiresAt: timestamp("rotation_replay_expires_at"),
    authTime: timestamp("auth_time"),
    confirmation: jsonb("confirmation"),
    scopes: text("scopes").array().notNull(),
  },
  (t) => [
    index("idx_oauth_refresh_token_client").on(t.clientId),
    index("idx_oauth_refresh_token_session").on(t.sessionId),
    index("idx_oauth_refresh_token_user").on(t.userId),
    index("idx_oauth_refresh_token_code").on(t.authorizationCodeId),
  ],
);

export const oauthAccessToken = pgTable(
  "oauth_access_token",
  {
    id: text("id").primaryKey(),
    token: text("token").unique(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId),
    sessionId: text("session_id").references(() => session.id, { onDelete: "set null" }),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    refreshId: text("refresh_id").references(() => oauthRefreshToken.id),
    expiresAt: timestamp("expires_at"),
    createdAt: timestamp("created_at"),
    revoked: timestamp("revoked"),
    confirmation: jsonb("confirmation"),
    scopes: text("scopes").array().notNull(),
  },
  (t) => [
    index("idx_oauth_access_token_client").on(t.clientId),
    index("idx_oauth_access_token_session").on(t.sessionId),
    index("idx_oauth_access_token_user").on(t.userId),
    index("idx_oauth_access_token_code").on(t.authorizationCodeId),
    index("idx_oauth_access_token_refresh").on(t.refreshId),
  ],
);

export const oauthConsent = pgTable(
  "oauth_consent",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    scopes: text("scopes").array().notNull(),
    createdAt: timestamp("created_at"),
    updatedAt: timestamp("updated_at"),
  },
  (t) => [
    index("idx_oauth_consent_client").on(t.clientId),
    index("idx_oauth_consent_user").on(t.userId),
  ],
);

export const oauthClientAssertion = pgTable("oauth_client_assertion", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at").notNull(),
});

export const betterAuthSchema = {
  user,
  session,
  account,
  verification,
  oauthClient,
  oauthResource,
  oauthClientResource,
  oauthRefreshToken,
  oauthAccessToken,
  oauthConsent,
  oauthClientAssertion,
};
