import { and, count, eq, gt, gte, inArray, lt, lte, max, ne, sql } from "drizzle-orm";
import { anyOf } from "./any-of";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import {
  events,
  idempotencyKeys,
  reservations,
  services,
  tableAllocations,
  tables,
  tombstones,
  venues,
} from "../db/schema";
import * as schema from "../db/schema";
import { countBlocklistEntries } from "./blocklist";
import type { FieldProblem } from "./body";
import { blockedRange } from "./booking-policy";
import { seal } from "./blocking";
import { normalizeCommentary } from "./commentary";
import { consentColumns, type Consent } from "./consent";
import { recordDietary, sameDietary, type DietaryValue, type StoredDietary } from "./dietary";
import { contactKeyOf, normalizeContact, storedReading, venueCountry, type ContactKey } from "./contact";
import { clearSeatedEntry, correctGuest, linkGuest, type Correction } from "./guests";
import { enforceSandboxGuestCap, enforceSandboxReservationCaps, lockSandbox } from "../demo/limits";
import { demoMode } from "../demo/settings";
import { appendEvents, changedFields, type Placement } from "./events";
import { claimKey } from "./idempotency";
import { isKeyOrigin, type Origin } from "./origin";
import { ratingColumns, type Rating } from "./rating";
import { arrivalIsPast, NO_LATE_NOTICE } from "./late";
import { reconfirmationColumns, type Reconfirmation } from "./reconfirmation";
import { linkWorks, mintLink, moveLinkExpiry, revokeForCancel, revokeLinks, rotateLink } from "./self-service";
import { linkWasMailed } from "./notifications";
import { overdueMinutes, seatedHold, seating, type VenueDay, type Window } from "./seated-hold";
import { pickInOneZone } from "./table-combination";
import {
  addDays,
  nightOf,
  nightsBounds,
  formatTime,
  gridMinutes,
  isCalendarDate,
  isoWeekday,
  localDateTime,
  normalizeMinute,
  instantOrNow,
  serviceWindow,
  toMinutes,
  toTime,
  toTimestamp,
  rememberingOffsets,
} from "./time";
import { turnMinutes } from "./turn-times";

export type Db = NodePgDatabase<typeof schema>;
type DbTx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface CreateReservationInput {
  date: string;
  time: string;
  durationMinutes?: number;
  partySize: number;
  tableIds?: string[];
  zone?: string;
  initialStatus?: "booked" | "seated";
  guestName?: string;
  guestContact?: string;
  /** The stored reading of `guestContact`, when the row it comes from has one. Read now without it. */
  contactKey?: string | null;
  consent?: Consent;
  rating?: Rating | null;
  commentary?: string;
  /** ADR-0027: the staff create and walk-in only. */
  dietary?: DietaryValue | null;
  reconfirmation?: Reconfirmation;
  bookedVia?: string;
  basis?: string;
  ownerPrincipal?: string;
  /** ADR-0024: set by the public create only. Stored once. */
  guestLocale?: string | null;
  /** The walk-in of now only: the instant it arrives, which `date` and `time` cannot name in a repeated hour. */
  startsAt?: Date;
  /** The walk-in only: the clock as `startsAt` was read, so both speak of one moment. */
  now?: Date;
  channel?: Channel;
  origin?: Origin | null;
}

/** The online limits of ADR-0017 that tighten a venue's own rules for the public channel. */
export interface OnlineRules {
  services: string[] | null;
  weekdays: number[] | null;
  minPartySize: number;
  maxPartySize: number;
  leadTimeMinutes: number;
  maxAdvanceDays: number | null;
  maxOpenBookingsPerContact: number | null;
}

/** A venue as a channel sees it. `refusePast` is set for the public channel: it never takes a start earlier than now. */
export type ChannelVenue = VenueRow & { refusePast?: boolean };

export type Channel = { kind: "staff" } | { kind: "public"; rules: OnlineRules };

const STAFF: Channel = { kind: "staff" };

export interface WalkInInput {
  date?: string;
  time?: string;
  partySize: number;
  tableIds?: string[];
  zone?: string;
  guestName?: string;
  guestContact?: string;
  /** The stored reading of `guestContact`, when the row it comes from has one. Read now without it. */
  contactKey?: string | null;
  consent?: Consent;
  rating?: Rating | null;
  commentary?: string;
  dietary?: DietaryValue | null;
  bookedVia?: string;
  basis?: string;
  ownerPrincipal?: string;
  origin?: Origin | null;
}

export interface ModifyReservationInput {
  partySize?: number;
  tableIds?: string[];
  consent?: Consent;
  rating?: Rating | null;
  commentary?: string;
  reconfirmation?: Reconfirmation;
  /** ADR-0043: minutes after the reserved start. undefined keeps the notice, null removes it. Staff only. */
  lateMinutes?: number | null;
  /** ADR-0027: undefined keeps the value, null clears it, a value replaces it whole. */
  dietary?: DietaryValue | null;
  /** The body held only `dietary: null`. A withdrawal is accepted on every status, the one exception to C4. */
  dietaryWithdrawal?: boolean;
  /** ADR-0028: the slot to move a `booked` reservation to. A value equal to the stored one is not a change. */
  date?: string;
  time?: string;
  /** The zone to place the booking in. `""` removes it. */
  zone?: string;
  /**
   * The version the caller read. Another stored version refuses with `reservation_changed` (C49, C87). A change of
   * date or time requires it.
   */
  version?: number;
  selfService?: SelfServiceWrite & { rules: OnlineRules };
  origin?: Origin | null;
  /** ADR-0065: a correction of who booked. The caller sends no date, time, zone, party size or tables with it. */
  guestName?: string;
  guestContact?: string;
  /** Who writes, for the history of a guest record a correction touches. */
  principal?: string;
  /** A link mail can reach `guestContact` (`canMailLink`): a correction that moves to it replaces the link. */
  mailsLink?: boolean;
}

/** A guest write through a self-service link (ADR-0017). The checks run inside the write transaction. */
export interface SelfServiceWrite {
  linkId: string;
  cutoffMinutes: number;
}

export interface Reservation {
  id: string;
  date: string;
  time: string;
  /** The night of the start (C100). Worked out on every read, never stored. */
  serviceDate: string;
  service: string;
  zone: string;
  partySize: number;
  status: string;
  version: number;
  bookedVia: string;
  basis: string;
  ownerPrincipal: string;
  guestName: string;
  guestContact: string;
  guestId: string | null;
  consent: Consent;
  consentRecordedAt: string | null;
  rating: Rating | null;
  ratingRecordedAt: string | null;
  commentary: string;
  reconfirmation: Reconfirmation;
  reconfirmationRecordedAt: string | null;
  /** ADR-0043. Null for a booking with no notice. Staff answers only. */
  lateMinutes: number | null;
  lateReportedAt: string | null;
  lateAcknowledgedAt: string | null;
  /** C159. Worked out on every read, never stored. Staff answers only. */
  overdueMinutes: number | null;
  /** C158. What undoing its last status change gives back, or null when there is none to undo. Staff answers only. */
  undoTo: "booked" | "seated" | null;
  guestLocale: string | null;
  tableIds: string[];
  /** As stored. Only the answers that `dietaryViews` builds show it (ADR-0027, decision 7). */
  dietary: StoredDietary | null;
}

export interface Event {
  id: number;
  type: string;
  reservationId: string;
  version: number;
  tombstoneHash?: string;
  changed?: string[];
  occurredAt: string;
}

export interface AvailabilitySlot {
  /** The date a create or modify takes with `time`: for a time after midnight, the day after the date asked. */
  date: string;
  time: string;
  available: boolean;
  type: string;
}

export type Reason =
  | {
      code: "outside_hours";
      message: string;
      details: { rule: "hours"; services: { name: string; openStart: string; openEnd: string }[] };
    }
  | {
      code: "outside_hours";
      message: string;
      details: {
        rule: "weekday";
        date: string;
        weekday: number;
        services: { name: string; openStart: string; openEnd: string; days: number[] }[];
      };
    }
  | {
      code: "outside_hours";
      message: string;
      details: {
        rule: "slot_grid";
        service: string;
        openStart: string;
        openEnd: string;
        slotIntervalMinutes: number;
        previous: string;
        next: string | null;
      };
    }
  | {
      code: "outside_hours";
      message: string;
      details: {
        rule: "last_seating";
        service: string;
        openEnd: string;
        lastSeatingOffsetMinutes: number;
        lastSeating: string;
      };
    }
  | {
      code: "lead_time_violation";
      message: string;
      details: { leadTimeMinutes: number; earliest: { date: string; time: string } };
    }
  | {
      code: "beyond_booking_horizon";
      message: string;
      details: { maxAdvanceDays: number; latest: string };
    }
  | {
      code: "date_blocked";
      message: string;
      details: { from: string; to: string };
    }
  | {
      code: "party_size_too_small";
      message: string;
      details: { rule: "service_limit"; service: string; partySize: number; minPartySize: number };
    }
  | {
      code: "party_size_too_large";
      message: string;
      details: { rule: "service_limit"; service: string; partySize: number; maxPartySize: number };
    }
  | {
      code: "guest_booking_limit";
      message: string;
      details: { maxActivePerGuestPerDay: number };
    }
  | {
      code: "venue_not_accepting";
      message: string;
      details: Record<string, never>;
    }
  | {
      code: "party_size_too_large";
      message: string;
      details: { partySize: number; largestParty: number; zone?: string };
    }
  | {
      code: "no_suitable_table";
      message: string;
      details: {
        partySize: number;
        tablesFree: number;
        tablesTotal: number;
        seatsFree: number;
        largestFreeTable: number;
        zone?: string;
      };
    };

export interface Explanation {
  date: string;
  time: string;
  partySize: number;
  zone?: string;
  available: boolean;
  reasons: Reason[];
  nearest: string[];
}

export type StatusTransition = "seated" | "attended" | "no_show";

export type WriteErrorCode =
  | "slot_taken"
  | "invalid_transition"
  | "reservation_not_found"
  | "already_cancelled"
  | "invalid_request"
  | "party_size_too_large"
  | "party_size_too_small"
  | "no_suitable_table"
  | "table_required"
  | "table_occupied"
  | "not_today"
  | "outside_hours"
  | "lead_time_violation"
  | "beyond_booking_horizon"
  | "date_blocked"
  | "guest_booking_limit"
  | "online_booking_limit"
  | "booking_declined"
  | "venue_not_found"
  | "venue_not_accepting"
  | "self_service_link_invalid"
  | "self_service_closed"
  | "reservation_changed"
  | "venue_busy";

/**
 * `selfServiceToken` is a new link: of a public create (null on a repeat for a booking no longer `booked`), or of the
 * modify that corrected an address the new link can be mailed to.
 * `replayed` is set only by a create whose key had already created the booking, as the transaction saw it.
 * `slotOrPartyChanged` is set only by a modify that changed the date, the time or the party size (C90): a repeat of a
 * key never sets it.
 */
export type WriteResult =
  | { ok: true; id: string; version: number; selfServiceToken?: string | null; slotOrPartyChanged?: boolean; replayed?: boolean }
  | { ok: false; code: WriteErrorCode; fields?: FieldProblem[] };

export type CancelResult =
  | { ok: true; hash: string }
  | {
      ok: false;
      code:
        | "reservation_not_found"
        | "already_cancelled"
        | "invalid_transition"
        | "invalid_request"
        | "venue_not_found"
        | "self_service_link_invalid"
        | "self_service_closed"
        | "venue_busy";
    };

const ACTIVE_STATUSES = ["booked", "seated"];
const MODIFIABLE_STATUSES = [...ACTIVE_STATUSES, "attended"];
/** The only status that leads to each one, and so the one that undoing it gives back (C158). */
const CAME_FROM: Record<StatusTransition, "booked" | "seated"> = {
  seated: "booked",
  attended: "seated",
  no_show: "booked",
};

/**
 * The allocations whose window overlaps `from` to `to`, asked as the exclusion constraint's index holds them. Written
 * as two comparisons, `starts_at < to` and `ends_at > from`, the same question reads every booking still active.
 */
const holdsDuring = (from: Date, to: Date) =>
  sql`tstzrange(${tableAllocations.startsAt}, ${tableAllocations.endsAt}, '[)') && tstzrange(${from.toISOString()}::timestamptz, ${to.toISOString()}::timestamptz, '[)')`;

/** The table an allocation names, when the venue still has it. A table id is unique inside its venue only. */
const heldTable = and(eq(tables.venueId, tableAllocations.venueId), eq(tables.id, tableAllocations.tableId));

class ReservationError extends Error {
  constructor(
    readonly code: WriteErrorCode,
    readonly fields?: FieldProblem[],
  ) {
    super(code);
  }
}

function isExclusionViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as { code?: string; constraint?: string; cause?: unknown };
  if (e.code === "23P01" || e.constraint === "table_allocations_no_overlap") {
    return true;
  }
  return isExclusionViolation(e.cause);
}

/**
 * Serializes the writes that claim tables, per venue, until the transaction ends. Every write that gives a reservation
 * a table takes it, before it frees a table of its own and before it inserts one. Two claims in flight at once can
 * wait for each other, in the exclusion check or on a table the other just freed, and PostgreSQL then aborts one with
 * 40P01 (#451, #452). It also lets a planner read what the previous plan inserted. It only orders the writers: the
 * exclusion constraint is what keeps a table from being held twice. A write that only frees tables does not take it.
 *
 * Lock order: take it after the rows the write already needs (its reservation, waitlist entry or guest), so a write
 * stuck on one of those does not hold up the venue, and before the overbooking lock. While holding it, never wait for
 * a row held by a write that may itself be waiting for this lock (ADR-0030).
 */
async function lockPlanner(tx: DbTx, venueId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`planner:${venueId}`}, 0))`);
}

/**
 * Serializes, per venue and until the transaction ends, the writes that count the covers held without a table and the
 * config write that changes the overbooking ceiling (C24). Lock order: after the idempotency key, guest, planner and
 * reservation row, before events. The config write asks for it while it holds the venue row `for no key update`,
 * which still lets a holder's foreign key checks on that row through.
 */
export async function lockOverbooking(tx: DbTx, venueId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`overbooking:${venueId}`}, 0))`);
}

const acceptingLock = (venueId: string) => sql`hashtextextended(${`accepting:${venueId}`}, 0)`;

/**
 * For the config write that turns `venues.enabled` off (C108). It waits for the bookings that already read the switch
 * as on, so none of them commits after the save answers. Held until the transaction ends.
 * Lock order: after the venue row, before the overbooking lock.
 */
export async function lockAcceptingOff(tx: DbTx, venueId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(${acceptingLock(venueId)})`);
}

/**
 * Reads `venues.enabled` under a shared lock held to commit, so the booking this transaction writes and the answer
 * cannot disagree. Bookings share the lock and do not wait for each other.
 * Lock order: after the idempotency key and a waitlist entry's row, before guest-day, the planner and overbooking.
 */
async function acceptsNewBookings(tx: DbTx, venueId: string): Promise<boolean> {
  await tx.execute(sql`select pg_advisory_xact_lock_shared(${acceptingLock(venueId)})`);
  const [venue] = await tx.select({ enabled: venues.enabled }).from(venues).where(eq(venues.id, venueId));
  return venue?.enabled === true;
}

/**
 * What a new booking answers when the venue does not accept bookings (C108), or null for a writer the switch does not
 * bind: a staff session, and the engine's own seeds. A guest reads what an unknown booking key reads.
 */
function notAcceptingCode(channel: Channel, origin: Origin | null | undefined) {
  if (channel.kind === "public") return "venue_not_found";
  return isKeyOrigin(origin) ? "venue_not_accepting" : null;
}

/**
 * Caps how long this transaction waits for any one lock, so a stuck writer cannot hold back the rest of its venue
 * for good. The write that gives up answers `venue_busy`.
 */
export async function boundLockWaits(tx: DbTx) {
  await tx.execute(sql`set local lock_timeout = '5s'`);
}

/**
 * A lock wait that ran out (55P03) or a deadlock (40P01). PostgreSQL rolled the write back, so nothing was written
 * and the same request, with the same idempotency key, may succeed.
 */
export function isLockFailure(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as { code?: string; cause?: unknown };
  return e.code === "55P03" || e.code === "40P01" || isLockFailure(e.cause);
}

async function venueOf(db: Db, venueId: string) {
  return (
    await db.select().from(venues).where(eq(venues.id, venueId)).limit(1)
  )[0];
}

type VenueRow = typeof venues.$inferSelect;
type ServiceRow = typeof services.$inferSelect;

const stricterHorizon = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.min(a, b));

/** The public horizon when neither the venue nor its online settings set one (ADR-0017, amendment of 2026-11-17). */
export const PUBLIC_DEFAULT_MAX_ADVANCE_DAYS = 365;

/**
 * The venue and services as the channel sees them. The public channel narrows
 * them with the online limits and turns the overbooking ceiling off, so every
 * reason function below applies the online rules without knowing about them.
 */
export function applyChannel(
  venue: VenueRow,
  serviceRows: ServiceRow[],
  channel: Channel,
): { venue: ChannelVenue; serviceRows: ServiceRow[] } {
  if (channel.kind === "staff") return { venue, serviceRows };
  const { rules } = channel;
  return {
    venue: {
      ...venue,
      overbookingCeiling: 0,
      refusePast: true,
      leadTimeMinutes: Math.max(venue.leadTimeMinutes, rules.leadTimeMinutes),
      maxAdvanceDays: stricterHorizon(venue.maxAdvanceDays, rules.maxAdvanceDays) ?? PUBLIC_DEFAULT_MAX_ADVANCE_DAYS,
    },
    serviceRows: serviceRows
      .filter((s) => rules.services === null || rules.services.includes(s.name))
      .map((s) => ({
        ...s,
        days: rules.weekdays === null ? s.days : s.days.filter((d) => rules.weekdays!.includes(d)),
        minPartySize: Math.max(s.minPartySize ?? 1, rules.minPartySize),
        maxPartySize: Math.min(s.maxPartySize ?? rules.maxPartySize, rules.maxPartySize),
      })),
  };
}

interface SlotRequest {
  /** The start, when it is known as an instant and not only as `date` and `time`. */
  startsAt?: Date;
  now?: Date;
  date: string;
  time: string;
  partySize: number;
  zone: string;
  walkIn: boolean;
  durationMinutes?: number;
  /** The tables the caller named. None, or an empty list, leaves the choice to the engine. */
  tableIds?: string[];
  /** A reservation to leave out of the table search and the ceiling, so it never counts against itself. */
  exceptId?: string;
  /** Tables the reservation holds. The search keeps them while they are free, seat the party and lie in the zone. */
  heldTableIds?: string[];
  /**
   * Which tables need not lie in the zone, when date, time and zone are the booking's own (ADR-0028, section 4): the
   * ones it holds, or, on a change of tables alone, any. Left out, the zone applies to every table.
   */
  outOfZone?: "held" | "any";
  /**
   * The booking keeps its date and time: its start stands, and its end too unless left out, in which case the turn
   * time of the party sets it. No time or service rule runs (ADR-0028, section 1).
   */
  keeps?: { startsAt: Date; endsAt?: Date };
}

function bookingWindow(venue: VenueRow, request: SlotRequest) {
  const minutes = request.durationMinutes ?? turnMinutes(venue.turnTimes, request.partySize);
  const startsAt = request.keeps?.startsAt ?? request.startsAt ?? toTimestamp(request.date, request.time, venue.timezone);
  return { startsAt, endsAt: request.keeps?.endsAt ?? new Date(startsAt.getTime() + minutes * 60000) };
}

// The service that covers a local date and time. A service belongs to the weekday it
// opens on, so the part of an overnight service after midnight counts against the
// previous date's weekday. `ignoreDays` finds a service by time alone.
// Services may overlap. The first that covers the time wins: earliest opening, then name. Rows arrive unordered.
function serviceAt(
  serviceRows: ServiceRow[],
  date: string,
  time: string,
  ignoreDays = false,
): ServiceRow | null {
  const minute = toMinutes(time);
  const ordered = [...serviceRows].sort(
    (a, b) => a.openStart.localeCompare(b.openStart) || a.name.localeCompare(b.name),
  );
  for (const service of ordered) {
    const { start, end } = serviceWindow(service.openStart, service.openEnd);
    const m = normalizeMinute(minute, start);
    if (m < start || m >= end) continue;
    if (ignoreDays) return service;
    const openedOn = m === minute ? date : addDays(date, -1);
    if (service.days.includes(isoWeekday(openedOn))) return service;
  }
  return null;
}

function servesDate(service: ServiceRow, date: string): boolean {
  return service.days.includes(isoWeekday(date));
}

function timeReasons(
  venue: ChannelVenue,
  serviceRows: ServiceRow[],
  request: SlotRequest,
  startsAt: Date,
  now: number,
): { service: ServiceRow | null; reasons: Reason[] } {
  const reasons: Reason[] = [];
  const service = serviceAt(serviceRows, request.date, request.time);
  const closedDay = service ? null : serviceAt(serviceRows, request.date, request.time, true);
  if (!service && closedDay) {
    reasons.push({
      code: "outside_hours",
      message: "The venue does not serve that weekday.",
      details: {
        rule: "weekday",
        date: request.date,
        weekday: isoWeekday(request.date),
        services: [...serviceRows]
          .filter((s) => serviceAt([s], request.date, request.time, true))
          .sort((a, b) => a.openStart.localeCompare(b.openStart))
          .map((s) => ({
            name: s.name,
            openStart: s.openStart,
            openEnd: s.openEnd,
            days: [...s.days].sort((a, b) => a - b),
          })),
      },
    });
  } else if (!service) {
    reasons.push({
      code: "outside_hours",
      message: "The time is outside every service.",
      details: {
        rule: "hours",
        services: [...serviceRows]
          .sort((a, b) => a.openStart.localeCompare(b.openStart))
          .map((s) => ({ name: s.name, openStart: s.openStart, openEnd: s.openEnd })),
      },
    });
  } else {
    const { start, end } = serviceWindow(service.openStart, service.openEnd);
    const minute = normalizeMinute(toMinutes(request.time), start);
    const interval = venue.slotIntervalMinutes;
    const lastSeating = end - venue.lastSeatingOffsetMinutes;
    if (!request.walkIn && (minute - start) % interval !== 0) {
      // A stored interval that is not a positive integer gives no grid: no time is on it, and none is next.
      const grid = Number.isInteger(interval) && interval > 0;
      const previous = grid ? minute - ((minute - start) % interval) : start;
      const next = grid ? previous + interval : end;
      reasons.push({
        code: "outside_hours",
        message: "The time is not on the slot grid.",
        details: {
          rule: "slot_grid",
          service: service.name,
          openStart: service.openStart,
          openEnd: service.openEnd,
          slotIntervalMinutes: interval,
          previous: toTime(previous % (24 * 60)),
          next: next < end && next <= lastSeating ? toTime(next % (24 * 60)) : null,
        },
      });
    }
    if (minute > lastSeating) {
      reasons.push({
        code: "outside_hours",
        message: "The time is after the last seating.",
        details: {
          rule: "last_seating",
          service: service.name,
          openEnd: service.openEnd,
          lastSeatingOffsetMinutes: venue.lastSeatingOffsetMinutes,
          lastSeating: toTime(lastSeating % (24 * 60)),
        },
      });
    }
  }
  const leadMs = venue.leadTimeMinutes * 60000;
  if (!request.walkIn && (venue.leadTimeMinutes > 0 || venue.refusePast) && startsAt.getTime() - now < leadMs) {
    const earliest = new Date(Math.ceil((now + leadMs) / 60000) * 60000);
    reasons.push({
      code: "lead_time_violation",
      message: "The time is within the lead time.",
      details: {
        leadTimeMinutes: venue.leadTimeMinutes,
        earliest: localDateTime(earliest, venue.timezone),
      },
    });
  }
  // The horizon and the blocked dates judge the night of the start, not its calendar date (C103).
  const night = nightOf(startsAt, venue.dayChangeTime, venue.timezone);
  if (!request.walkIn && venue.maxAdvanceDays !== null) {
    const latest = addDays(nightOf(new Date(now), venue.dayChangeTime, venue.timezone), venue.maxAdvanceDays);
    if (night > latest) {
      reasons.push({
        code: "beyond_booking_horizon",
        message: "The date is further ahead than the venue takes bookings.",
        details: { maxAdvanceDays: venue.maxAdvanceDays, latest },
      });
    }
  }
  const blocked = request.walkIn ? undefined : blockedRange(venue.blockedDates, night);
  if (blocked) {
    reasons.push({
      code: "date_blocked",
      message: "The venue takes no bookings on that date.",
      details: { from: blocked.from, to: blocked.to },
    });
  }
  return { service, reasons };
}

function serviceReasons(service: ServiceRow | null, request: SlotRequest): Reason[] {
  if (!service || request.walkIn) return [];
  const { partySize } = request;
  if (service.minPartySize !== null && partySize < service.minPartySize) {
    return [
      {
        code: "party_size_too_small",
        message: "The party is smaller than the service minimum.",
        details: { rule: "service_limit", service: service.name, partySize, minPartySize: service.minPartySize },
      },
    ];
  }
  if (service.maxPartySize !== null && partySize > service.maxPartySize) {
    return [
      {
        code: "party_size_too_large",
        message: "The party is larger than the service maximum.",
        details: { rule: "service_limit", service: service.name, partySize, maxPartySize: service.maxPartySize },
      },
    ];
  }
  return [];
}

/**
 * What an availability read takes from the database once and evaluates every start against, so its queries do not
 * grow with the starts. Only reads have one: a write reads inside its own transaction (ADR-0026).
 */
interface Snapshot {
  tables: { id: string; seats: number; zone: string }[];
  /** The active allocations that overlap any start of the read, the moving reservation's left out. */
  allocations: { tableId: string; startsAt: Date; endsAt: Date }[];
  /** The bookings without tables, likewise. Left empty when the ceiling cannot take the party. */
  unseated: { partySize: number; startsAt: Date; endsAt: Date }[];
  /** `seatedDuring` the whole read. */
  seated: SeatedParty[];
  /** `guestNightCount` of the moving reservation's guest, by night. */
  guestNights: Map<string, number>;
  /** What turns each start into an instant. It dies with the read. */
  offsets: ReturnType<typeof rememberingOffsets>;
}

// Numbers, because a comparison of two dates converts both on every row of every start.
const overlapping = <T extends { startsAt: Date; endsAt: Date }>(rows: T[], startsAt: Date, endsAt: Date) => {
  const from = startsAt.getTime();
  const to = endsAt.getTime();
  return rows.filter((r) => r.startsAt.getTime() < to && r.endsAt.getTime() > from);
};

/** The window a booking asks for and, when the write seats the party, what the party holds from now on (C159). */
type Slot = Window & { seated?: Window };

type SeatedParty = Window & { tableId: string };

/**
 * The tables of the parties seated tonight that hold them at any moment of `during`, each for as long as `seatedHold`
 * says. The allocations have every other hold, and are all there is to read when `during` is not near tonight.
 */
async function seatedDuring(
  exec: Db | DbTx,
  venue: VenueDay & { id: string },
  during: Window,
  exceptId?: string,
): Promise<SeatedParty[]> {
  const now = new Date();
  const tonight = nightOf(now, venue.dayChangeTime, venue.timezone);
  const { from, to } = nightsBounds(tonight, addDays(tonight, 1), venue.dayChangeTime, venue.timezone);
  if (during.startsAt >= to || during.endsAt <= from) return [];
  const rows = await exec
    .select({ tableId: tableAllocations.tableId, startsAt: tableAllocations.startsAt, endsAt: tableAllocations.endsAt })
    .from(tableAllocations)
    .innerJoin(reservations, eq(reservations.id, tableAllocations.reservationId))
    .where(
      and(
        eq(tableAllocations.venueId, venue.id),
        eq(tableAllocations.active, true),
        holdsDuring(from, to),
        eq(reservations.status, "seated"),
        exceptId ? ne(tableAllocations.reservationId, exceptId) : undefined,
      ),
    );
  const parties = rows.map(({ tableId, ...planned }) => ({ tableId, ...seatedHold(planned, venue, now) }));
  return overlapping(parties, during.startsAt, during.endsAt);
}

/**
 * Refuses tables where another party sits. The exclusion constraint compares planned windows, so it lets two parties
 * sit at one table when theirs do not overlap. The caller holds the planner lock, which every write that seats a party
 * or claims a table takes, so what this reads stands until the commit.
 */
async function refuseSeatedAt(
  tx: DbTx,
  venue: VenueRow,
  tableIds: string[],
  during: Window,
  code: "slot_taken" | "table_occupied",
  exceptId?: string,
) {
  if (tableIds.length === 0) return;
  const parties = await seatedDuring(tx, venue, during, exceptId);
  if (parties.some((p) => tableIds.includes(p.tableId))) throw new ReservationError(code);
}

async function tableReasons(
  exec: Db | DbTx,
  venue: VenueRow,
  slot: Slot,
  partySize: number,
  zone: string,
  exceptId?: string,
  snapshot?: Snapshot,
): Promise<{ ok: true; tableIds: string[] } | { ok: false; reason: Reason }> {
  const { id: venueId } = venue;
  const { startsAt, endsAt } = slot;
  const allTables = snapshot
    ? snapshot.tables.filter((t) => !zone || t.zone === zone)
    : await exec
        .select({ id: tables.id, seats: tables.seats, zone: tables.zone })
        .from(tables)
        .where(zone ? and(eq(tables.venueId, venueId), eq(tables.zone, zone)) : eq(tables.venueId, venueId));
  const zoneDetail = zone ? { zone } : {};
  const totalCapacity = allTables.reduce((sum, t) => sum + t.seats, 0);
  if (partySize > totalCapacity) {
    return {
      ok: false,
      reason: {
        code: "party_size_too_large",
        message: "The party is larger than the bookable capacity.",
        details: { partySize, largestParty: totalCapacity, ...zoneDetail },
      },
    };
  }
  const busy = snapshot
    ? overlapping(snapshot.allocations, startsAt, endsAt)
    : await exec
        .selectDistinct({ tableId: tableAllocations.tableId })
        .from(tableAllocations)
        .where(
          and(
            eq(tableAllocations.venueId, venueId),
            eq(tableAllocations.active, true),
            holdsDuring(startsAt, endsAt),
            exceptId ? ne(tableAllocations.reservationId, exceptId) : undefined,
          ),
        );
  const during = slot.seated ?? slot;
  const seated = snapshot
    ? overlapping(snapshot.seated, during.startsAt, during.endsAt)
    : await seatedDuring(exec, venue, during, exceptId);
  const busyIds = new Set([...busy, ...seated].map((b) => b.tableId));
  const free = allTables.filter((t) => !busyIds.has(t.id));
  const picked = pickInOneZone(free, partySize);
  if (picked !== null) return { ok: true, tableIds: picked };
  return {
    ok: false,
    reason: {
      code: "no_suitable_table",
      message: "No free combination of tables of one zone fits the party.",
      details: {
        partySize,
        tablesFree: free.length,
        tablesTotal: allTables.length,
        seatsFree: free.reduce((sum, t) => sum + t.seats, 0),
        largestFreeTable: free.reduce((max, t) => Math.max(max, t.seats), 0),
        ...zoneDetail,
      },
    },
  };
}

/**
 * Whether a reservation can stay on the tables it holds: all in the zone when one is given, seating it and free. With
 * `keepsStart` a party still at one of them does not count: the booking had the table for that hour already, and it is
 * not moved because others are late to leave.
 */
async function stillFit(
  exec: Db | DbTx,
  venue: VenueRow,
  { startsAt, endsAt }: Slot,
  partySize: number,
  zone: string,
  tableIds: string[],
  keepsStart: boolean,
  exceptId?: string,
  snapshot?: Snapshot,
) {
  if (tableIds.length === 0) return false;
  const { id: venueId } = venue;
  const rows = snapshot
    ? snapshot.tables.filter((t) => tableIds.includes(t.id) && (!zone || t.zone === zone))
    : await exec
        .select({ seats: tables.seats })
        .from(tables)
        .where(and(eq(tables.venueId, venueId), inArray(tables.id, tableIds), zone ? eq(tables.zone, zone) : undefined));
  if (rows.length !== tableIds.length || rows.reduce((sum, t) => sum + t.seats, 0) < partySize) return false;
  const busy = snapshot
    ? overlapping(snapshot.allocations, startsAt, endsAt).filter((a) => tableIds.includes(a.tableId))
    : await exec
        .select({ tableId: tableAllocations.tableId })
        .from(tableAllocations)
        .where(
          and(
            eq(tableAllocations.venueId, venueId),
            inArray(tableAllocations.tableId, tableIds),
            eq(tableAllocations.active, true),
            holdsDuring(startsAt, endsAt),
            exceptId ? ne(tableAllocations.reservationId, exceptId) : undefined,
          ),
        )
        .limit(1);
  if (busy.length > 0 || keepsStart) return busy.length === 0;
  const seated = snapshot
    ? overlapping(snapshot.seated, startsAt, endsAt)
    : await seatedDuring(exec, venue, { startsAt, endsAt }, exceptId);
  return !seated.some((p) => tableIds.includes(p.tableId));
}

/** Whether the overbooking ceiling takes the party. A read only looks; a write takes the lock first (C24). */
type OverbookRoom = (startsAt: Date, endsAt: Date, covers: number, exceptId?: string) => Promise<boolean>;

/**
 * Places a reservation: its service, window and tables (ADR-0028, section 1). Create, a modify of a `booked`
 * reservation and the availability reads all place through here. It reads and never writes. `venue` and `serviceRows` are the channel's view (`applyChannel`).
 *
 * `reasons` are the time and service rules the slot breaks, in order. A request that `keeps` its slot has none,
 * and no `service` either: the booking keeps the one it has. `refusal` is the first code that
 * refuses it before any table is searched: those rules, then the named tables. The search is `findTables`, apart, so that a write
 * can check its guest caps and take the planner lock first. It answers no tables when the ceiling takes the party.
 */
async function placeSlot(db: Db | DbTx, venue: ChannelVenue, serviceRows: ServiceRow[], request: SlotRequest) {
  const { partySize, zone, tableIds, exceptId } = request;
  const { startsAt, endsAt } = bookingWindow(venue, request);
  const now = request.now ?? new Date();
  const slot: Slot = {
    startsAt,
    endsAt,
    ...(request.walkIn ? { seated: seatedHold({ startsAt, endsAt }, venue, now) } : {}),
  };
  const { service, reasons } = request.keeps
    ? { service: null, reasons: [] }
    : timeReasons(venue, serviceRows, request, startsAt, now.getTime());
  reasons.push(...serviceReasons(service, request));
  let refusal: WriteErrorCode | null = reasons[0]?.code ?? (service || request.keeps ? null : "outside_hours");
  if (request.walkIn && seating(startsAt, venue, now) !== "here") refusal = "not_today";
  if (!refusal && tableIds?.length) {
    if (!(await knownDistinctTables(db, venue.id, tableIds))) {
      refusal = "invalid_request";
    } else if (partySize > (await totalSeats(db, venue.id, tableIds))) {
      refusal = "party_size_too_large";
    } else if (zone !== "" && request.outOfZone !== "any") {
      const exempt = request.outOfZone === "held" ? (request.heldTableIds ?? []) : [];
      const bound = tableIds.filter((id) => !exempt.includes(id));
      const inZone = await db
        .select({ id: tables.id })
        .from(tables)
        .where(and(eq(tables.venueId, venue.id), inArray(tables.id, bound), eq(tables.zone, zone)));
      if (inZone.length !== bound.length) refusal = "invalid_request";
    }
  }
  const findTables = async (
    exec: Db | DbTx,
    overbookRoom: OverbookRoom,
    snapshot?: Snapshot,
  ): Promise<{ ok: true; tableIds: string[] } | { ok: false; reason: Reason }> => {
    const held = request.heldTableIds ?? [];
    const heldZone = request.outOfZone ? "" : zone;
    if (await stillFit(exec, venue, slot, partySize, heldZone, held, Boolean(request.keeps), exceptId, snapshot)) {
      return { ok: true, tableIds: held };
    }
    const fit = await tableReasons(exec, venue, slot, partySize, zone, exceptId, snapshot);
    const overbooks =
      !fit.ok &&
      fit.reason.code === "no_suitable_table" &&
      !request.walkIn &&
      (await overbookRoom(startsAt, endsAt, partySize, exceptId));
    return overbooks ? { ok: true, tableIds: [] } : fit;
  };
  return { service, slot, reasons, refusal, findTables };
}

/** What the availability reads ask about. */
type SlotQuery = Pick<SlotRequest, "date" | "time" | "partySize" | "zone">;

/**
 * Why the slot cannot be booked, in order. With `moving`, why a modify of that reservation to it would fail (C92):
 * it is placed as the modify places it, or not at all when the modify would change nothing.
 */
async function evaluateSlot(
  db: Db,
  venue: ChannelVenue,
  serviceRows: ServiceRow[],
  query: SlotQuery,
  moving?: Moving,
  snapshot?: Snapshot,
): Promise<Reason[]> {
  // With a snapshot a grid waits on no query, so each start gives the other requests a turn.
  if (snapshot) await new Promise((resolve) => setImmediate(resolve));
  if (
    moving &&
    query.date === moving.current.date &&
    query.time === moving.time &&
    query.partySize === moving.current.partySize &&
    query.zone === moving.current.zone
  ) {
    return [];
  }
  const request: SlotRequest = moving
    ? moveRequest(moving.current, moving.time, query, moving.tableIds)
    : { ...query, walkIn: false };
  if (snapshot) request.startsAt = toTimestamp(query.date, query.time, venue.timezone, snapshot.offsets);
  const { slot, reasons, findTables } = await placeSlot(db, venue, serviceRows, request);
  const cap = moving && moveCap(venue, moving.current, slot.startsAt);
  let held = cap && snapshot?.guestNights.get(cap.night);
  if (cap && held === undefined) {
    held = await guestNightCount(db, venue, cap.guestId, cap.night, moving.current.id);
    snapshot?.guestNights.set(cap.night, held);
  }
  if (cap && held! >= cap.max) {
    reasons.push({
      code: "guest_booking_limit",
      message: "The guest already holds the most bookings the venue allows on that date.",
      details: { maxActivePerGuestPerDay: cap.max },
    });
  }
  const found = await findTables(
    db,
    (from, to, covers, exceptId) =>
      hasOverbookRoom(db, venue.id, venue.overbookingCeiling, from, to, covers, exceptId, snapshot),
    snapshot,
  );
  return found.ok ? reasons : [...reasons, found.reason];
}

// Explicit table ids must be distinct tables of this venue (venue isolation: another venue's id is unknown).
async function knownDistinctTables(db: Db | DbTx, venueId: string, tableIds: string[]) {
  if (new Set(tableIds).size !== tableIds.length) return false;
  if (tableIds.length === 0) return true;
  const rows = await db
    .select({ id: tables.id })
    .from(tables)
    .where(and(eq(tables.venueId, venueId), inArray(tables.id, tableIds)));
  return rows.length === tableIds.length;
}

async function totalSeats(db: Db | DbTx, venueId: string, tableIds: string[]) {
  if (tableIds.length === 0) return 0;
  const rows = await db
    .select({ seats: tables.seats })
    .from(tables)
    .where(and(eq(tables.venueId, venueId), inArray(tables.id, tableIds)));
  return rows.reduce((sum, r) => sum + r.seats, 0);
}

/** Whether `covers` more fit under `ceiling` beside the bookings without tables that overlap the window. */
async function hasOverbookRoom(
  exec: Db | DbTx,
  venueId: string,
  ceiling: number,
  startsAt: Date,
  endsAt: Date,
  covers: number,
  exceptId?: string,
  snapshot?: Snapshot,
): Promise<boolean> {
  if (covers > ceiling) return false;
  const unseated = snapshot
    ? overlapping(snapshot.unseated, startsAt, endsAt)
    : await unseatedBookings(exec, venueId, startsAt, endsAt, exceptId);
  const used = unseated.reduce((sum, r) => sum + r.partySize, 0);
  return used + covers <= ceiling;
}

/** The active bookings that hold no table of the venue and overlap the window. One it deleted is not one (C145). */
function unseatedBookings(exec: Db | DbTx, venueId: string, startsAt: Date, endsAt: Date, exceptId?: string) {
  return exec
    .select({ partySize: reservations.partySize, startsAt: reservations.startsAt, endsAt: reservations.endsAt })
    .from(reservations)
    .where(
      and(
        eq(reservations.venueId, venueId),
        inArray(reservations.status, ACTIVE_STATUSES),
        lt(reservations.startsAt, endsAt),
        gt(reservations.endsAt, startsAt),
        // Counted, not asked with `not exists`: PostgreSQL turns that into a join that reads every allocation there is.
        sql`(${exec
          .select({ held: count() })
          .from(tableAllocations)
          .innerJoin(tables, heldTable)
          .where(eq(tableAllocations.reservationId, reservations.id))}) = 0`,
        exceptId ? ne(reservations.id, exceptId) : undefined,
      ),
    );
}

/**
 * The check of a write. It takes no ceiling: it reads it under the overbooking lock, held to commit, so the value is
 * the one in force when the write commits (C24). A venue row read before the lock may be out of date. This ignores the
 * channel, so a public write must never ask it.
 */
async function claimOverbookRoom(
  tx: DbTx,
  venueId: string,
  startsAt: Date,
  endsAt: Date,
  covers: number,
  exceptId?: string,
): Promise<boolean> {
  await lockOverbooking(tx, venueId);
  const [{ ceiling }] = await tx
    .select({ ceiling: venues.overbookingCeiling })
    .from(venues)
    .where(eq(venues.id, venueId));
  return hasOverbookRoom(tx, venueId, ceiling, startsAt, endsAt, covers, exceptId);
}

function toReservation(
  row: typeof reservations.$inferSelect,
  venue: VenueDay,
  tableIds: string[],
): Omit<Reservation, "undoTo"> {
  return {
    id: row.id,
    date: row.date,
    time: formatTime(row.startsAt, venue.timezone),
    serviceDate: nightOf(row.startsAt, venue.dayChangeTime, venue.timezone),
    service: row.service,
    zone: row.zone,
    partySize: row.partySize,
    status: row.status,
    version: row.version,
    bookedVia: row.bookedVia,
    basis: row.basis,
    ownerPrincipal: row.ownerPrincipal,
    guestName: row.guestName,
    guestContact: row.guestContact,
    guestId: row.guestId,
    consent: row.consent,
    consentRecordedAt: row.consentRecordedAt ? row.consentRecordedAt.toISOString() : null,
    rating: row.rating,
    ratingRecordedAt: row.ratingRecordedAt ? row.ratingRecordedAt.toISOString() : null,
    commentary: row.commentary,
    reconfirmation: row.reconfirmation,
    reconfirmationRecordedAt: row.reconfirmationRecordedAt ? row.reconfirmationRecordedAt.toISOString() : null,
    lateMinutes: row.lateMinutes,
    lateReportedAt: row.lateReportedAt ? row.lateReportedAt.toISOString() : null,
    lateAcknowledgedAt: row.lateAcknowledgedAt ? row.lateAcknowledgedAt.toISOString() : null,
    overdueMinutes: overdueMinutes(row, venue, new Date()),
    guestLocale: row.guestLocale,
    tableIds,
    dietary: row.dietary,
  };
}

/**
 * The ids of the tables each reservation holds, sorted (C145). A table the venue has deleted is left out while the
 * reservation is `booked` or `seated`, though its allocation stays. A finished visit keeps it.
 */
async function tablesHeld(exec: Db | DbTx, venueId: string, rows: Pick<ReservationRow, "id" | "status">[]) {
  const held = new Map<string, string[]>(rows.map((r) => [r.id, []]));
  if (rows.length === 0) return held;
  const allocations = await exec
    .select({ reservationId: tableAllocations.reservationId, tableId: tableAllocations.tableId, existing: tables.id })
    .from(tableAllocations)
    // By the venue's id, not the allocation's, so the read stays on the allocations' primary key.
    .leftJoin(tables, and(eq(tables.venueId, venueId), eq(tables.id, tableAllocations.tableId)))
    .where(anyOf(tableAllocations.reservationId, rows.map((r) => r.id)));
  const active = new Set(rows.filter((r) => ACTIVE_STATUSES.includes(r.status)).map((r) => r.id));
  for (const a of allocations) {
    if (a.existing !== null || !active.has(a.reservationId)) held.get(a.reservationId)!.push(a.tableId);
  }
  for (const ids of held.values()) ids.sort();
  return held;
}

/**
 * Which of the `seated` rows were a booking first (C158): their history has the move to `seated`. A guest without a
 * booking has none, and neither has a party whose history retention has deleted.
 */
async function seatedFromBooking(exec: Db | DbTx, venueId: string, rows: Pick<ReservationRow, "id" | "status">[]) {
  const seated = rows.filter((r) => r.status === "seated").map((r) => r.id);
  if (seated.length === 0) return new Set<string>();
  const moves = await exec
    .select({ id: events.reservationId })
    .from(events)
    .where(and(eq(events.venueId, venueId), anyOf(events.reservationId, seated), eq(events.type, "seated")));
  return new Set(moves.map((m) => m.id));
}

/** What undoing the last status change of a reservation gives back, or null when there is nothing to undo (C158). */
function undoTo(row: ReservationRow, fromBooking: ReadonlySet<string>): Reservation["undoTo"] {
  if (row.erased || (row.status === "seated" && !fromBooking.has(row.id))) return null;
  return CAME_FROM[row.status as StatusTransition] ?? null;
}

async function withTables(
  db: Db,
  rows: (typeof reservations.$inferSelect)[],
  venue: VenueRow,
): Promise<Reservation[]> {
  const held = await tablesHeld(db, venue.id, rows);
  const fromBooking = await seatedFromBooking(db, venue.id, rows);
  return rows.map((r) => ({ ...toReservation(r, venue, held.get(r.id)!), undoTo: undoTo(r, fromBooking) }));
}

// An erased booking answers a public replay like a malformed body: nothing of it comes back (C53).
async function isErased(tx: DbTx, venueId: string, id: string): Promise<boolean> {
  const [row] = await tx
    .select({ erased: reservations.erased })
    .from(reservations)
    .where(and(eq(reservations.id, id), eq(reservations.venueId, venueId)));
  return row?.erased ?? true;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Serializes count-then-write of one contact's bookings on one night, until the transaction ends. */
async function lockGuestNight(tx: DbTx, venueId: string, contact: ContactKey, night: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`guest-night:${venueId}:${contact.kind}:${contact.value}:${night}`}, 0))`,
  );
}

/** The guest's active bookings on a night, `exceptId` left out. */
async function guestNightCount(tx: Db | DbTx, venue: VenueRow, guestId: string, night: string, exceptId?: string) {
  const { from, to } = nightsBounds(night, addDays(night, 1), venue.dayChangeTime, venue.timezone);
  const rows = await tx
    .select({ startsAt: reservations.startsAt })
    .from(reservations)
    .where(
      and(
        eq(reservations.venueId, venue.id),
        eq(reservations.guestId, guestId),
        gte(reservations.startsAt, from),
        lt(reservations.startsAt, to),
        inArray(reservations.status, ACTIVE_STATUSES),
        exceptId ? ne(reservations.id, exceptId) : undefined,
      ),
    );
  return rows.filter((r) => nightOf(r.startsAt, venue.dayChangeTime, venue.timezone) === night).length;
}

export async function createReservation(
  db: Db,
  venueId: string,
  input: CreateReservationInput,
  key: string,
): Promise<WriteResult> {
  const storedVenue = await venueOf(db, venueId);
  if (!storedVenue) return { ok: false, code: "venue_not_found" };
  if (!isCalendarDate(input.date) || !TIME.test(input.time)) return { ok: false, code: "invalid_request" };
  const channel = input.channel ?? STAFF;
  const { venue, serviceRows } = applyChannel(
    storedVenue,
    await db.select().from(services).where(eq(services.venueId, venueId)),
    channel,
  );
  const openCap = channel.kind === "public" ? channel.rules.maxOpenBookingsPerContact : null;
  const zone = input.zone ?? "";
  const request: SlotRequest = {
    date: input.date,
    time: input.time,
    partySize: input.partySize,
    zone,
    walkIn: input.initialStatus === "seated",
    durationMinutes: input.durationMinutes,
    tableIds: input.tableIds,
    startsAt: input.startsAt,
    now: input.now,
  };
  // A refusal binds a first attempt only. The key is looked up first, so a replay of a create that succeeded
  // returns the stored answer whatever the rules or the clock say now (C2, C58).
  const { service, slot, refusal, findTables } = await placeSlot(db, venue, serviceRows, request);
  const { startsAt, endsAt } = slot;
  const autoAssign = !input.tableIds || input.tableIds.length === 0;
  const id = crypto.randomUUID();
  const contactKey =
    input.contactKey == null
      ? normalizeContact(input.guestContact ?? "", venueCountry(venue))
      : input.contactKey === "" ? null : contactKeyOf(input.contactKey);
  try {
    const result = await db.transaction(async (tx) => {
      await boundLockWaits(tx);
      const existing = await claimKey(tx, venueId, key);
      if (existing) {
        if (existing.kind !== "create") throw new ReservationError("invalid_request");
        if (channel.kind === "public" && (await isErased(tx, venueId, existing.reservationId))) {
          throw new ReservationError("invalid_request");
        }
        // Only a hash of the token is stored, so a public repeat cannot return the first token. It rotates.
        const link = channel.kind === "public" ? await rotateLink(tx, venueId, existing.reservationId) : undefined;
        return { id: existing.reservationId, version: existing.version, selfServiceToken: link && link.token, replayed: true };
      }
      // After the replay, so a key whose create succeeded answers it still. Before the slot's rules, so a venue that
      // does not accept bookings says only that.
      const closed = notAcceptingCode(channel, input.origin);
      if (closed && !(await acceptsNewBookings(tx, venueId))) throw new ReservationError(closed);
      if (refusal || !service) throw new ReservationError(refusal ?? "outside_hours");
      // A demo sandbox has lower caps (ADR-0022), counted here under a per-venue lock so concurrent bookings cannot
      // pass the last free place. A replayed key replayed above. Skipped, with no query, unless DEMO_MODE=1: the API
      // does not start with the flag off over a database that holds sandboxes (demo/guard.ts).
      const sandbox = demoMode();
      if (sandbox) await enforceSandboxReservationCaps(tx as unknown as Db, venueId, ACTIVE_STATUSES);
      const cap = request.walkIn ? null : venue.maxActivePerGuestPerDay;
      const night = nightOf(startsAt, venue.dayChangeTime, venue.timezone);
      // linkGuest also row-locks the guest, but only as a side effect. This lock keeps count-then-insert serial on its own.
      if (cap !== null && contactKey) await lockGuestNight(tx, venueId, contactKey, night);
      if (openCap !== null && contactKey) {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`online-open:${venueId}:${contactKey.kind}:${contactKey.value}`}, 0))`,
        );
      }
      const guest = contactKey
        ? await linkGuest(tx, venueId, contactKey, input.guestName ?? "", startsAt, input.ownerPrincipal ?? "")
        : null;
      if (sandbox && guest) await enforceSandboxGuestCap(tx as unknown as Db, venueId);
      if (cap !== null && guest && (await guestNightCount(tx, venue, guest.id, night)) >= cap) {
        throw new ReservationError("guest_booking_limit");
      }
      if (openCap !== null && guest) {
        const [{ held }] = await tx
          .select({ held: count() })
          .from(reservations)
          .where(
            and(
              eq(reservations.venueId, venueId),
              eq(reservations.guestId, guest.id),
              eq(reservations.bookedVia, "widget"),
              eq(reservations.status, "booked"),
              gt(reservations.startsAt, sql`now()`),
            ),
          );
        if (held >= openCap) throw new ReservationError("online_booking_limit");
      }
      let tableIds = input.tableIds ?? [];
      if (autoAssign) {
        await lockPlanner(tx, venueId);
        const found = await findTables(tx, async (...slot) =>
          channel.kind === "public" ? false : claimOverbookRoom(tx, venueId, ...slot),
        );
        if (found.ok) {
          tableIds = found.tableIds;
        } else if (
          channel.kind === "public" &&
          (found.reason.code === "no_suitable_table" || (zone !== "" && found.reason.code === "party_size_too_large"))
        ) {
          // In a zone the party may exceed the zone's seats: that is also a taken slot, and never carries a count (C66).
          throw new ReservationError("slot_taken");
        } else {
          throw new ReservationError(found.reason.code);
        }
      }
      await tx.insert(reservations).values({
        id,
        venueId,
        date: input.date,
        service: service.name,
        zone,
        startsAt,
        endsAt,
        partySize: input.partySize,
        status: input.initialStatus ?? "booked",
        version: 1,
        bookedVia: input.bookedVia ?? "",
        basis: input.basis ?? "",
        ownerPrincipal: input.ownerPrincipal ?? "",
        guestLocale: input.guestLocale ?? null,
        guestName: input.guestName ?? "",
        guestContact: input.guestContact ?? "",
        contactKey: storedReading(input.guestContact ?? "", contactKey),
        guestId: guest?.id ?? null,
        ...consentColumns(input.consent ?? "unknown"),
        ...ratingColumns(input.rating ?? null),
        commentary: normalizeCommentary(input.commentary ?? ""),
        dietary: recordDietary(input.dietary ?? null, input.origin),
        ...reconfirmationColumns(input.reconfirmation ?? "none"),
      });
      // An assigned table was planned under the lock already. Named tables take it here, as late as it can be.
      if (!autoAssign) {
        await lockPlanner(tx, venueId);
        await refuseSeatedAt(tx, venue, tableIds, slot.seated ?? slot, "slot_taken");
      }
      for (const tableId of tableIds) {
        await tx.insert(tableAllocations).values({
          reservationId: id,
          venueId,
          tableId,
          startsAt,
          endsAt,
        });
      }
      // ADR-0018: last, after the allocations, so a closed, full or taken time fails as it would for anyone.
      if (!request.walkIn && contactKey && (await countBlocklistEntries(tx, venueId, [contactKey])) > 0) {
        throw new ReservationError("booking_declined");
      }
      const link = channel.kind === "public" ? await mintLink(tx, venueId, id, endsAt) : undefined;
      await tx.insert(idempotencyKeys).values({
        key,
        venueId,
        reservationId: id,
        kind: "create",
        version: 1,
      });
      await appendEvents(tx, venueId, [{ type: "created", reservationId: id, version: 1, origin: input.origin }]);
      return { id, version: 1, selfServiceToken: link?.token };
    });
    return { ok: true, ...result };
  } catch (error) {
    if (isExclusionViolation(error)) return { ok: false, code: "slot_taken" };
    if (isLockFailure(error)) return { ok: false, code: "venue_busy" };
    if (error instanceof ReservationError) return { ok: false, code: error.code };
    throw error;
  }
}

export async function walkIn(
  db: Db,
  venueId: string,
  input: WalkInInput,
  key: string,
): Promise<WriteResult> {
  const venue = await venueOf(db, venueId);
  if (!venue) return { ok: false, code: "venue_not_found" };
  // One reading of the clock, so a guest who sits as the day changes is not of the night that has just ended.
  const now = new Date();
  const { date, time, at } = instantOrNow(input.date, input.time, venue.timezone, now);
  return createReservation(
    db,
    venueId,
    {
      date,
      time,
      startsAt: at,
      now,
      partySize: input.partySize,
      tableIds: input.tableIds,
      zone: input.zone,
      initialStatus: "seated",
      guestName: input.guestName,
      guestContact: input.guestContact,
      contactKey: input.contactKey,
      consent: input.consent,
      rating: input.rating,
      commentary: input.commentary,
      dietary: input.dietary,
      bookedVia: input.bookedVia,
      basis: input.basis,
      ownerPrincipal: input.ownerPrincipal,
      origin: input.origin,
    },
    key,
  );
}

type ReservationRow = typeof reservations.$inferSelect;

function placementOf(row: ReservationRow, venue: VenueRow, tableIds: string[]): Placement {
  const { date, time, service, partySize, zone, tableIds: tables } = toReservation(row, venue, [...tableIds].sort());
  return { date, time, service, partySize, zone, tables };
}

/** The key of a modify that carried `dietary` and changed nothing. The trace reads keys by kind and never this one. */
const UNCHANGED_MODIFY = "modify_unchanged";

async function lockForGuest(tx: DbTx, venueId: string, id: string, linkId: string, cancelKey?: string) {
  await tx
    .select({ id: reservations.id })
    .from(reservations)
    .where(and(eq(reservations.id, id), eq(reservations.venueId, venueId)))
    .for("update");
  if (!(await linkWorks(tx, linkId, cancelKey))) throw new ReservationError("self_service_link_invalid");
}

function assertChangeable(current: ReservationRow, guest: SelfServiceWrite) {
  const changeableUntil = current.startsAt.getTime() - guest.cutoffMinutes * 60_000;
  if (current.status !== "booked" || Date.now() >= changeableUntil) throw new ReservationError("self_service_closed");
}

/**
 * The tables a guest's new party size needs: undefined when the tables held still seat it, otherwise a free
 * combination at the same time. The online party limits apply and the overbooking ceiling never does.
 */
async function guestTables(tx: DbTx, venueId: string, current: ReservationRow, partySize: number, rules: OnlineRules) {
  const venue = (await tx.select().from(venues).where(eq(venues.id, venueId)).limit(1))[0];
  const own = await tx
    .select()
    .from(services)
    .where(and(eq(services.venueId, venueId), eq(services.name, current.service)));
  const [service] = applyChannel(venue, own, { kind: "public", rules: { ...rules, services: null, weekdays: null } }).serviceRows;
  const min = service?.minPartySize ?? rules.minPartySize;
  const max = service?.maxPartySize ?? rules.maxPartySize;
  if (partySize < min) throw new ReservationError("party_size_too_small");
  if (partySize > max) throw new ReservationError("party_size_too_large");
  const held = await tx
    .select({ seats: tables.seats })
    .from(tableAllocations)
    .innerJoin(tables, heldTable)
    .where(eq(tableAllocations.reservationId, current.id));
  if (held.length > 0 && held.reduce((sum, t) => sum + t.seats, 0) >= partySize) return undefined;
  await lockPlanner(tx, venueId);
  const fit = await tableReasons(tx, venue, current, partySize, current.zone, current.id);
  if (!fit.ok) throw new ReservationError("no_suitable_table");
  return fit.tableIds;
}

/**
 * What a staff modify of a `booked` reservation to `next`, without `tables`, asks of `placeSlot`, and what one with
 * them starts from (ADR-0028, sections 3 and 4). The modify and the availability reads both build it here.
 */
function moveRequest(
  current: ReservationRow,
  storedTime: string,
  next: SlotQuery,
  heldTableIds: string[],
  namedTableIds?: string[],
): SlotRequest {
  const slotChanged = next.date !== current.date || next.time !== storedTime;
  const resized = next.partySize !== current.partySize;
  return {
    date: next.date,
    time: next.time,
    partySize: next.partySize,
    zone: next.zone,
    walkIn: false,
    tableIds: namedTableIds,
    exceptId: current.id,
    heldTableIds,
    outOfZone: slotChanged || next.zone !== current.zone ? undefined : resized ? "held" : "any",
    keeps: slotChanged ? undefined : { startsAt: current.startsAt, endsAt: resized ? undefined : current.endsAt },
  };
}

/** The cap a move to `startsAt` is held to, or null when none applies: only another night counts (C103). */
function moveCap(venue: VenueRow, current: ReservationRow, startsAt: Date) {
  const max = venue.maxActivePerGuestPerDay;
  const night = nightOf(startsAt, venue.dayChangeTime, venue.timezone);
  const moved = night !== nightOf(current.startsAt, venue.dayChangeTime, venue.timezone);
  return moved && max !== null && current.guestId ? { max, guestId: current.guestId, night } : null;
}

/** What a staff create asks of a contact, in its order: the guest's limit for the night, then the blocklist (ADR-0018). */
async function assertContactMayBook(tx: DbTx, venue: VenueRow, booking: ReservationRow, guestId: string, contact: ContactKey) {
  const cap = venue.maxActivePerGuestPerDay;
  const night = nightOf(booking.startsAt, venue.dayChangeTime, venue.timezone);
  if (cap !== null && (await guestNightCount(tx, venue, guestId, night, booking.id)) >= cap) {
    throw new ReservationError("guest_booking_limit");
  }
  if ((await countBlocklistEntries(tx, venue.id, [contact])) > 0) throw new ReservationError("booking_declined");
}

/**
 * Where a staff modify puts a `booked` reservation (ADR-0028, sections 3 and 4): the first refusal, thrown, or its
 * service, window and tables. The time rules and the service limits run only when the date or the time
 * changes, and the daily cap only when the night does. It takes the guest-night lock, the planner lock and, for a booking
 * left without tables, the overbooking lock, in that order. The caller holds the reservation's row lock and writes the result. A create takes the guest-night lock
 * while it holds no existing reservation's row, so taking it after the row closes no cycle.
 */
async function placeAgain(
  tx: DbTx,
  venue: VenueRow,
  current: ReservationRow,
  storedTime: string,
  next: SlotQuery,
  namedTableIds: string[] | undefined,
  heldTableIds: string[],
) {
  const { partySize, zone } = next;
  const serviceRows = await tx.select().from(services).where(eq(services.venueId, venue.id));
  const request = moveRequest(current, storedTime, next, heldTableIds, namedTableIds);
  const { outOfZone } = request;
  const { service, slot, reasons, refusal, findTables } = await placeSlot(tx, venue, serviceRows, request);
  const { startsAt, endsAt } = slot;
  if (reasons.length > 0 || (!request.keeps && !service)) throw new ReservationError(reasons[0]?.code ?? "outside_hours");
  const cap = moveCap(venue, current, startsAt);
  if (cap) {
    const contact = normalizeContact(current.guestContact, venueCountry(venue));
    if (contact) await lockGuestNight(tx, venue.id, contact, cap.night);
    if ((await guestNightCount(tx, venue, cap.guestId, cap.night, current.id)) >= cap.max) {
      throw new ReservationError("guest_booking_limit");
    }
  }
  if (refusal) throw new ReservationError(refusal);
  await lockPlanner(tx, venue.id);
  const placed = { service: service?.name ?? current.service, startsAt, endsAt };
  const overbookRoom: OverbookRoom = (...slot) => claimOverbookRoom(tx, venue.id, ...slot);
  if (namedTableIds === undefined) {
    const found = await findTables(tx, overbookRoom);
    if (!found.ok) throw new ReservationError(found.reason.code);
    return { ...placed, tableIds: found.tableIds };
  }
  if (namedTableIds.length === 0) {
    // The ceiling never takes more than the zone or the venue seats (C24), nor a zone without tables. A change of
    // tables alone asks nothing of the zone, so only the venue's seats bind it.
    const bound = outOfZone === "any" ? "" : zone;
    const fit = await tableReasons(tx, venue, slot, partySize, bound, current.id);
    if (!fit.ok && fit.reason.code === "party_size_too_large") throw new ReservationError(fit.reason.code);
    if (!(await overbookRoom(startsAt, endsAt, partySize, current.id))) throw new ReservationError("no_suitable_table");
  }
  // A table it holds for this hour already stays its own, whoever is still there.
  const claimed = request.keeps ? namedTableIds.filter((id) => !heldTableIds.includes(id)) : namedTableIds;
  await refuseSeatedAt(tx, venue, claimed, slot, "slot_taken", current.id);
  return { ...placed, tableIds: namedTableIds };
}

export async function modifyReservation(
  db: Db,
  venueId: string,
  id: string,
  input: ModifyReservationInput,
  key: string,
): Promise<WriteResult> {
  const guest = input.selfService;
  let slotOrPartyChanged = false;
  let selfServiceToken: string | undefined;
  try {
    const version = await db.transaction(async (tx) => {
      await boundLockWaits(tx);
      const existing = await claimKey(tx, venueId, key);
      if (guest) await lockForGuest(tx, venueId, id, guest.linkId);
      if (existing) {
        if (!["modify", UNCHANGED_MODIFY].includes(existing.kind) || existing.reservationId !== id) {
          throw new ReservationError("invalid_request");
        }
        return existing.version;
      }
      const current = (
        await tx
          .select()
          .from(reservations)
          .where(and(eq(reservations.id, id), eq(reservations.venueId, venueId)))
          .for("update")
          .limit(1)
      )[0];
      if (!current) throw new ReservationError("reservation_not_found");
      if (guest) assertChangeable(current, guest);
      const venue = (await tx.select().from(venues).where(eq(venues.id, venueId)).limit(1))[0];
      const storedTime = formatTime(current.startsAt, venue.timezone);
      const date = input.date ?? current.date;
      const time = input.time ?? storedTime;
      const zone = input.zone ?? current.zone;
      const slotChanged = date !== current.date || time !== storedTime;
      const zoneChanged = zone !== current.zone;
      const nameChanged = input.guestName !== undefined && input.guestName !== current.guestName;
      const contactChanged = input.guestContact !== undefined && input.guestContact !== current.guestContact;
      const corrected = nameChanged || contactChanged;
      if ((slotChanged || corrected) && input.version === undefined) {
        throw new ReservationError("invalid_request", [{ path: "version", problem: "missing" }]);
      }
      if (input.version !== undefined && current.version !== input.version) {
        throw new ReservationError("reservation_changed");
      }
      if (!input.dietaryWithdrawal && !MODIFIABLE_STATUSES.includes(current.status)) {
        throw new ReservationError("invalid_transition");
      }

      if ((slotChanged || zoneChanged) && current.status !== "booked") {
        throw new ReservationError("invalid_transition");
      }

      const partyChanged =
        input.partySize !== undefined && input.partySize !== current.partySize;
      const tableIds =
        guest && partyChanged ? await guestTables(tx, venueId, current, input.partySize!, guest.rules) : input.tableIds;
      const currentIds = (await tablesHeld(tx, venueId, [current])).get(id)!;
      const differs = (ids: string[]) => {
        const sorted = [...ids].sort();
        return currentIds.length !== sorted.length || currentIds.some((v, i) => v !== sorted[i]);
      };
      let tablesChanged = tableIds !== undefined && differs(tableIds);
      // ADR-0028: a staff change of where or how many places a `booked` reservation again. A `seated` one and a
      // guest's own party change keep their window and the rules of C4, C26 and C49.
      const places =
        !guest && current.status === "booked" && (slotChanged || zoneChanged || partyChanged || tablesChanged);
      // A placement checks the named tables itself, after the rules of the slot (C84).
      if (!places && tableIds !== undefined && !(await knownDistinctTables(tx, venueId, tableIds))) {
        throw new ReservationError("invalid_request");
      }

      if (
        (partyChanged || tablesChanged) &&
        !ACTIVE_STATUSES.includes(current.status)
      ) {
        throw new ReservationError("invalid_transition");
      }

      const grows = partyChanged && input.partySize! > current.partySize;
      if (tablesChanged && current.status === "seated" && tableIds!.length === 0) {
        throw new ReservationError("table_required");
      }

      if (!places && (tablesChanged || grows)) {
        const held = tableIds !== undefined ? tableIds.length : currentIds.length;
        const covers = input.partySize ?? current.partySize;
        if (held === 0 && !(await claimOverbookRoom(tx, venueId, current.startsAt, current.endsAt, covers, id))) {
          throw new ReservationError("no_suitable_table");
        }
      }

      const consentChanged =
        input.consent !== undefined && input.consent !== current.consent;
      const ratingChanged =
        input.rating !== undefined && input.rating !== current.rating;
      const commentary = input.commentary === undefined ? undefined : normalizeCommentary(input.commentary);
      const commentaryChanged = commentary !== undefined && commentary !== current.commentary;
      const reconfirmationChanged =
        input.reconfirmation !== undefined && input.reconfirmation !== current.reconfirmation;
      const dietaryChanged = input.dietary !== undefined && !sameDietary(current.dietary, input.dietary);
      if (
        (corrected || consentChanged || ratingChanged || commentaryChanged || reconfirmationChanged || dietaryChanged) &&
        current.erased
      ) {
        throw new ReservationError("invalid_request");
      }
      if (reconfirmationChanged && current.status !== "booked") {
        throw new ReservationError("invalid_transition");
      }
      // ADR-0043: a notice is judged against the start the booking will have once this write is applied.
      const lateSent = input.lateMinutes !== undefined;
      if (lateSent && current.status !== "booked") throw new ReservationError("invalid_transition");
      if (lateSent && current.erased) throw new ReservationError("invalid_request");
      const lateChanged = lateSent && input.lateMinutes !== current.lateMinutes;

      if (
        !slotChanged &&
        !zoneChanged &&
        !partyChanged &&
        !tablesChanged &&
        !corrected &&
        !consentChanged &&
        !ratingChanged &&
        !commentaryChanged &&
        !reconfirmationChanged &&
        !lateChanged &&
        !dietaryChanged
      ) {
        // C2, C58, C82: the key is stored, so a replay answers as this call did. Without it a retry sent after
        // another write would fail on `version` (`reservation_changed`) or, with `dietary`, would apply it after all
        // and so restore a withdrawn value or clear a newer one.
        await tx
          .insert(idempotencyKeys)
          .values({ key, venueId, reservationId: id, kind: UNCHANGED_MODIFY, version: current.version });
        return current.version;
      }

      const placed = places
        ? await placeAgain(
            tx,
            venue,
            current,
            storedTime,
            { date, time, zone, partySize: input.partySize ?? current.partySize },
            input.tableIds,
            currentIds,
          )
        : undefined;
      const nextTableIds = placed?.tableIds ?? tableIds;
      if (placed) tablesChanged = differs(placed.tableIds);
      const window = placed ?? current;
      const startMoved = window.startsAt.getTime() !== current.startsAt.getTime();
      const endMoved = window.endsAt.getTime() !== current.endsAt.getTime();
      // Before the delete below: two modifies that had each freed a table would wait on each other's.
      if (tablesChanged && nextTableIds!.length > 0) await lockPlanner(tx, venueId);
      if (tablesChanged && current.status === "seated") {
        const joined = nextTableIds!.filter((tableId) => !currentIds.includes(tableId));
        await refuseSeatedAt(tx, venue, joined, seatedHold(current, venue, new Date()), "slot_taken", id);
      }

      if (lateChanged && input.lateMinutes !== null && arrivalIsPast(window.startsAt, input.lateMinutes!, Date.now())) {
        throw new ReservationError("invalid_request", [{ path: "lateMinutes", problem: "invalid" }]);
      }
      let correction: Correction | undefined;
      if (corrected) {
        await clearSeatedEntry(tx, venueId, id);
        // Before any guest row, the lock a sandbox's cap is counted under.
        const sandbox = contactChanged && demoMode();
        if (sandbox) await lockSandbox(tx as unknown as Db, venueId);
        // ADR-0065: a booking to come holds its new contact to what a create does. A party already here is a walk-in's case.
        const asked =
          contactChanged && current.status === "booked"
            ? normalizeContact(input.guestContact!, venueCountry(venue))
            : null;
        if (asked && venue.maxActivePerGuestPerDay !== null) {
          await lockGuestNight(tx, venueId, asked, nightOf(current.startsAt, venue.dayChangeTime, venue.timezone));
        }
        correction = await correctGuest(
          tx,
          venue,
          current,
          { name: input.guestName, contact: input.guestContact },
          input.principal ?? "",
        );
        if (sandbox && correction.guestId) await enforceSandboxGuestCap(tx as unknown as Db, venueId);
        if (correction.moved) {
          if (asked) await assertContactMayBook(tx, venue, current, correction.guestId!, asked);
          // A rotation only when its mail can leave. Else the old link ends only if a mail carried it away.
          if (input.mailsLink) selfServiceToken = (await rotateLink(tx, venueId, id))?.token;
          if (!selfServiceToken && current.guestContact.includes("@") && (await linkWasMailed(tx, current))) {
            await revokeLinks(tx, venueId, id);
          }
        }
      }

      // ADR-0045, C131: what this modify replaces or clears is sealed first, from the row read under the lock above,
      // and one row holds only the fields that changed. A first value over none seals nothing, and a failure to seal
      // throws, so the modify rolls back.
      const replaced = {
        ...(nameChanged && current.guestName !== "" ? { guestName: current.guestName } : {}),
        ...(contactChanged && current.guestContact !== "" ? { guestContact: current.guestContact } : {}),
        ...(commentaryChanged && current.commentary !== "" ? { commentary: current.commentary } : {}),
        ...(dietaryChanged && current.dietary !== null ? { dietary: current.dietary } : {}),
      };
      if (Object.keys(replaced).length > 0) {
        await seal(tx, { venueId, subjectKind: "reservation", reason: "rectification" }, [{ subjectId: id, values: replaced }]);
      }
      const nextVersion = current.version + 1;
      const [updated] = await tx
        .update(reservations)
        .set({
          version: nextVersion,
          ...(placed
            ? { date, zone, service: placed.service, startsAt: placed.startsAt, endsAt: placed.endsAt }
            : {}),
          ...(partyChanged ? { partySize: input.partySize! } : {}),
          ...(correction
            ? {
                guestName: correction.guestName,
                guestContact: correction.guestContact,
                contactKey: correction.contactKey,
                guestId: correction.guestId,
              }
            : {}),
          ...(consentChanged ? consentColumns(input.consent!) : {}),
          ...(ratingChanged ? ratingColumns(input.rating!) : {}),
          ...(commentaryChanged ? { commentary } : {}),
          ...(dietaryChanged ? { dietary: recordDietary(input.dietary!, input.origin) } : {}),
          // A reconfirmation was of the old slot. It stays only when the same body sets it.
          ...(slotChanged && input.reconfirmation === undefined ? reconfirmationColumns("none") : {}),
          ...(reconfirmationChanged ? reconfirmationColumns(input.reconfirmation!) : {}),
          // A notice was of the old slot. It stays only when the same body sends one (judged above at the new start).
          ...(slotChanged && !lateSent ? NO_LATE_NOTICE : {}),
          ...(lateChanged
            ? input.lateMinutes === null
              ? NO_LATE_NOTICE
              : { lateMinutes: input.lateMinutes, lateReportedAt: new Date(), lateAcknowledgedAt: null }
            : {}),
        })
        .where(eq(reservations.id, id))
        .returning();
      if (tablesChanged || startMoved || endMoved) {
        await tx.delete(tableAllocations).where(eq(tableAllocations.reservationId, id));
        for (const tableId of nextTableIds ?? currentIds) {
          await tx.insert(tableAllocations).values({
            reservationId: id, venueId, tableId,
            startsAt: window.startsAt, endsAt: window.endsAt,
          });
        }
      }
      if (endMoved) await moveLinkExpiry(tx, venueId, id, window.endsAt);
      await tx.insert(idempotencyKeys).values({ key, venueId, reservationId: id, kind: "modify", version: nextVersion });
      const placement = {
        from: placementOf(current, venue, currentIds),
        to: placementOf(updated, venue, nextTableIds ?? currentIds),
      };
      await appendEvents(tx, venueId, [
        { type: "modified", reservationId: id, version: nextVersion, placement, origin: input.origin },
      ]);
      slotOrPartyChanged = slotChanged || partyChanged;
      return nextVersion;
    });
    return { ok: true, id, version, ...(slotOrPartyChanged ? { slotOrPartyChanged } : {}), selfServiceToken };
  } catch (error) {
    // A guest's party never uses the ceiling, so a table taken by a concurrent write leaves no fitting table.
    if (isExclusionViolation(error)) return { ok: false, code: guest ? "no_suitable_table" : "slot_taken" };
    if (isLockFailure(error)) return { ok: false, code: "venue_busy" };
    if (error instanceof ReservationError) return { ok: false, code: error.code, fields: error.fields };
    throw error;
  }
}

/**
 * ADR-0043, C124: a staff session saw the guest's late notice. Judged in the order of the modify (C87): the key, the
 * reservation, `version`, the status, the notice. An acknowledged notice changes nothing and makes no version.
 */
export async function acknowledgeLate(
  db: Db,
  venueId: string,
  id: string,
  version: number,
  key: string,
  origin: Origin | null,
): Promise<WriteResult> {
  try {
    const next = await db.transaction(async (tx) => {
      await boundLockWaits(tx);
      const existing = await claimKey(tx, venueId, key);
      if (existing) {
        if (!["modify", UNCHANGED_MODIFY].includes(existing.kind) || existing.reservationId !== id) {
          throw new ReservationError("invalid_request");
        }
        return existing.version;
      }
      const current = (
        await tx
          .select()
          .from(reservations)
          .where(and(eq(reservations.id, id), eq(reservations.venueId, venueId)))
          .for("update")
          .limit(1)
      )[0];
      if (!current) throw new ReservationError("reservation_not_found");
      if (current.version !== version) throw new ReservationError("reservation_changed");
      if (current.status !== "booked" || current.lateMinutes === null) throw new ReservationError("invalid_transition");
      if (current.lateAcknowledgedAt !== null) {
        await tx
          .insert(idempotencyKeys)
          .values({ key, venueId, reservationId: id, kind: UNCHANGED_MODIFY, version: current.version });
        return current.version;
      }
      const nextVersion = current.version + 1;
      const [updated] = await tx
        .update(reservations)
        .set({ version: nextVersion, lateAcknowledgedAt: new Date() })
        .where(eq(reservations.id, id))
        .returning();
      await tx.insert(idempotencyKeys).values({ key, venueId, reservationId: id, kind: "modify", version: nextVersion });
      const venue = (await tx.select().from(venues).where(eq(venues.id, venueId)).limit(1))[0];
      const place = placementOf(updated, venue, (await tablesHeld(tx, venueId, [updated])).get(id)!);
      await appendEvents(tx, venueId, [
        { type: "modified", reservationId: id, version: nextVersion, placement: { from: place, to: place }, origin },
      ]);
      return nextVersion;
    });
    return { ok: true, id, version: next };
  } catch (error) {
    if (isLockFailure(error)) return { ok: false, code: "venue_busy" };
    if (error instanceof ReservationError) return { ok: false, code: error.code, fields: error.fields };
    throw error;
  }
}

/**
 * A guest cancel (`guest`) also revokes the link in the same transaction and mints none (ADR-0017, Q3). Every cancel
 * seals and clears `dietary`: no visit is left to use it for (ADR-0067).
 */
export async function cancelReservation(
  db: Db,
  venueId: string,
  id: string,
  key: string,
  origin: Origin | null,
  guest?: SelfServiceWrite,
): Promise<CancelResult> {
  const hash = await sha256Hex(id);
  try {
    await db.transaction(async (tx) => {
      await boundLockWaits(tx);
      const existing = await claimKey(tx, venueId, key);
      if (guest) await lockForGuest(tx, venueId, id, guest.linkId, key);
      if (existing) {
        if (existing.kind !== "cancel" || existing.reservationId !== id) {
          throw new ReservationError("invalid_request");
        }
        return;
      }
      const current = (
        await tx
          .select()
          .from(reservations)
          .where(and(eq(reservations.id, id), eq(reservations.venueId, venueId)))
          .for("update")
          .limit(1)
      )[0];
      if (!current) throw new ReservationError("reservation_not_found");
      if (guest) assertChangeable(current, guest);
      if (current.status === "cancelled") throw new ReservationError("already_cancelled");
      if (!ACTIVE_STATUSES.includes(current.status)) throw new ReservationError("invalid_transition");
      const nextVersion = current.version + 1;
      if (current.dietary !== null) {
        await seal(tx, { venueId, subjectKind: "reservation", reason: "retention" }, [
          { subjectId: id, values: { dietary: current.dietary } },
        ]);
      }
      await tx
        .update(reservations)
        .set({ status: "cancelled", version: nextVersion, dietary: null, ...NO_LATE_NOTICE })
        .where(eq(reservations.id, id));
      await tx.delete(tableAllocations).where(eq(tableAllocations.reservationId, id));
      // Erasure already wrote this reservation's tombstone, with the same hash.
      await tx.insert(tombstones).values({ reservationId: id, venueId, hash }).onConflictDoNothing();
      await tx.insert(idempotencyKeys).values({ key, venueId, reservationId: id, kind: "cancel", version: nextVersion });
      if (guest && !(await revokeForCancel(tx, guest.linkId, key))) {
        throw new ReservationError("self_service_link_invalid");
      }
      await appendEvents(tx, venueId, [{ type: "cancelled", reservationId: id, version: nextVersion, origin }]);
    });
    return { ok: true, hash };
  } catch (error) {
    if (error instanceof ReservationError) {
      return { ok: false, code: error.code as Extract<CancelResult, { ok: false }>["code"] };
    }
    if (isLockFailure(error)) return { ok: false, code: "venue_busy" };
    throw error;
  }
}

export async function setStatus(
  db: Db,
  venueId: string,
  id: string,
  status: StatusTransition,
  key: string,
  origin: Origin | null,
): Promise<WriteResult> {
  try {
    const version = await db.transaction(async (tx) => {
      await boundLockWaits(tx);
      const existing = await claimKey(tx, venueId, key);
      if (existing) {
        if (existing.kind !== "status" || existing.reservationId !== id) {
          throw new ReservationError("invalid_request");
        }
        return existing.version;
      }
      const current = (
        await tx
          .select()
          .from(reservations)
          .where(and(eq(reservations.id, id), eq(reservations.venueId, venueId)))
          .for("update")
          .limit(1)
      )[0];
      if (!current) throw new ReservationError("reservation_not_found");
      if (current.status !== CAME_FROM[status]) throw new ReservationError("invalid_transition");
      if (status === "no_show" && current.startsAt > new Date()) throw new ReservationError("invalid_transition");
      if (status === "seated") {
        const [venue] = await tx.select().from(venues).where(eq(venues.id, venueId));
        if (seating(current.startsAt, venue, new Date()) === "ahead") throw new ReservationError("not_today");
        const held = await tx
          .select({ tableId: tableAllocations.tableId })
          .from(tableAllocations)
          .innerJoin(tables, heldTable)
          .where(and(eq(tableAllocations.reservationId, id), eq(tableAllocations.active, true)));
        if (held.length === 0) throw new ReservationError("table_required");
        await lockPlanner(tx, venueId);
        const hold = seatedHold(current, venue, new Date());
        await refuseSeatedAt(tx, venue, held.map((t) => t.tableId), hold, "table_occupied", id);
      }
      const nextVersion = current.version + 1;
      await tx.update(reservations).set({ status, version: nextVersion, ...NO_LATE_NOTICE }).where(eq(reservations.id, id));
      if (!ACTIVE_STATUSES.includes(status)) {
        await tx.update(tableAllocations).set({ active: false }).where(eq(tableAllocations.reservationId, id));
      }
      await tx.insert(idempotencyKeys).values({ key, venueId, reservationId: id, kind: "status", version: nextVersion });
      await appendEvents(tx, venueId, [{ type: status, reservationId: id, version: nextVersion, origin }]);
      return nextVersion;
    });
    return { ok: true, id, version };
  } catch (error) {
    if (error instanceof ReservationError) return { ok: false, code: error.code };
    if (isLockFailure(error)) return { ok: false, code: "venue_busy" };
    throw error;
  }
}

/**
 * Gives a visit that is over its tables back, all of them or a refusal (C158). The planner lock comes first, as in every
 * write that claims a table. The caller then writes the status, and the exclusion constraint refuses a table that
 * another booking took meanwhile.
 */
async function holdAgain(tx: DbTx, venue: VenueRow, current: ReservationRow, to: "booked" | "seated") {
  if (demoMode()) await enforceSandboxReservationCaps(tx as unknown as Db, venue.id, ACTIVE_STATUSES);
  await lockPlanner(tx, venue.id);
  const held = await tx
    .select({ tableId: tableAllocations.tableId })
    .from(tableAllocations)
    .innerJoin(tables, heldTable)
    .where(eq(tableAllocations.reservationId, current.id));
  if (to === "seated") {
    if (held.length === 0) throw new ReservationError("table_required");
    const hold = seatedHold(current, venue, new Date());
    await refuseSeatedAt(tx, venue, held.map((t) => t.tableId), hold, "table_occupied", current.id);
  } else if (
    held.length === 0 &&
    !(await claimOverbookRoom(tx, venue.id, current.startsAt, current.endsAt, current.partySize, current.id))
  ) {
    throw new ReservationError("no_suitable_table");
  }
  await tx.update(tableAllocations).set({ active: true }).where(eq(tableAllocations.reservationId, current.id));
}

/**
 * C158: undoes the last status change of the `version` the person saw. It corrects a mistake and is not a new booking,
 * so it asks nothing of hours, notice, the blocklist or the guest's cap. A late notice is gone for good: it was deleted
 * when the booking stopped being `booked` (ADR-0043).
 */
export async function undoStatus(
  db: Db,
  venueId: string,
  id: string,
  version: number,
  key: string,
  origin: Origin | null,
): Promise<WriteResult> {
  try {
    const next = await db.transaction(async (tx) => {
      await boundLockWaits(tx);
      const existing = await claimKey(tx, venueId, key);
      if (existing) {
        if (existing.kind !== "modify" || existing.reservationId !== id) throw new ReservationError("invalid_request");
        return existing.version;
      }
      const current = (
        await tx
          .select()
          .from(reservations)
          .where(and(eq(reservations.id, id), eq(reservations.venueId, venueId)))
          .for("update")
          .limit(1)
      )[0];
      if (!current) throw new ReservationError("reservation_not_found");
      if (current.version !== version) throw new ReservationError("reservation_changed");
      const to = undoTo(current, await seatedFromBooking(tx, venueId, [current]));
      if (to === null) throw new ReservationError("invalid_transition");
      const [venue] = await tx.select().from(venues).where(eq(venues.id, venueId));
      const place = async (row: ReservationRow) => ({
        ...placementOf(row, venue, (await tablesHeld(tx, venueId, [row])).get(id)!),
        status: row.status,
      });
      const from = await place(current);
      if (!ACTIVE_STATUSES.includes(current.status)) await holdAgain(tx, venue, current, to);
      const nextVersion = current.version + 1;
      const [updated] = await tx
        .update(reservations)
        .set({ status: to, version: nextVersion })
        .where(eq(reservations.id, id))
        .returning();
      await tx.insert(idempotencyKeys).values({ key, venueId, reservationId: id, kind: "modify", version: nextVersion });
      const placement = { from, to: await place(updated) };
      await appendEvents(tx, venueId, [{ type: "modified", reservationId: id, version: nextVersion, placement, origin }]);
      return nextVersion;
    });
    return { ok: true, id, version: next };
  } catch (error) {
    if (isExclusionViolation(error)) return { ok: false, code: "slot_taken" };
    if (isLockFailure(error)) return { ok: false, code: "venue_busy" };
    if (error instanceof ReservationError) return { ok: false, code: error.code };
    throw error;
  }
}

export async function getReservation(db: Db, venueId: string, id: string): Promise<Reservation | null> {
  const venue = await venueOf(db, venueId);
  if (!venue) return null;
  const row = (
    await db.select().from(reservations).where(and(eq(reservations.id, id), eq(reservations.venueId, venueId))).limit(1)
  )[0];
  if (!row) return null;
  return (await withTables(db, [row], venue))[0];
}

export async function listByDate(db: Db, venueId: string, date: string): Promise<Reservation[]> {
  const venue = await venueOf(db, venueId);
  if (!venue) return [];
  const rows = await db
    .select()
    .from(reservations)
    .where(and(eq(reservations.venueId, venueId), eq(reservations.date, date)))
    .orderBy(reservations.startsAt);
  return withTables(db, rows, venue);
}

/** The most reservations one range search or principal list answers (C101). A range that holds more fails; a list is cut. */
export const MAX_RESERVATIONS_PER_READ = 10_000;
/** The longest range, in days, one search covers (C101). */
export const MAX_SEARCH_DAYS = 93;

export async function listByPrincipal(
  db: Db,
  venueId: string,
  principal: string,
): Promise<Reservation[]> {
  const venue = await venueOf(db, venueId);
  if (!venue) return [];
  const rows = await db
    .select()
    .from(reservations)
    .where(
      and(eq(reservations.venueId, venueId), eq(reservations.ownerPrincipal, principal)),
    )
    .orderBy(reservations.startsAt)
    .limit(MAX_RESERVATIONS_PER_READ);
  return withTables(db, rows, venue);
}

export async function searchReservations(
  db: Db,
  venueId: string,
  dateStart: string,
  dateEnd: string,
  statuses?: string[],
  limit?: number,
): Promise<Reservation[]> {
  const venue = await venueOf(db, venueId);
  if (!venue) return [];
  const conditions = [
    eq(reservations.venueId, venueId),
    gte(reservations.date, dateStart),
    lt(reservations.date, dateEnd),
  ];
  if (statuses && statuses.length > 0) {
    conditions.push(inArray(reservations.status, statuses));
  }
  const query = db.select().from(reservations).where(and(...conditions)).orderBy(reservations.startsAt);
  const rows = await (limit === undefined ? query : query.limit(limit));
  return withTables(db, rows, venue);
}

/** The reservations whose `serviceDate` is from `nightStart`, included, to `nightEnd`, excluded (C101). */
export async function listByNights(
  db: Db,
  venueId: string,
  nightStart: string,
  nightEnd: string,
  statuses?: string[],
  limit?: number,
): Promise<Reservation[]> {
  const venue = await venueOf(db, venueId);
  if (!venue) return [];
  const { from, to } = nightsBounds(nightStart, nightEnd, venue.dayChangeTime, venue.timezone);
  const conditions = [eq(reservations.venueId, venueId), gte(reservations.startsAt, from), lt(reservations.startsAt, to)];
  if (statuses && statuses.length > 0) {
    conditions.push(inArray(reservations.status, statuses));
  }
  const query = db.select().from(reservations).where(and(...conditions)).orderBy(reservations.startsAt);
  const rows = await (limit === undefined ? query : query.limit(limit));
  const inRange = rows.filter((row) => {
    const night = nightOf(row.startsAt, venue.dayChangeTime, venue.timezone);
    return night >= nightStart && night < nightEnd;
  });
  return withTables(db, inRange, venue);
}

/** A venue's events after `afterSeq`. `id` is the venue's own number, `seq`; `events.id` is never shown (ADR-0044). */
export async function getEvents(db: Db, venueId: string, afterSeq: number, limit: number) {
  const rows = await db
    .select()
    .from(events)
    .where(and(eq(events.venueId, venueId), gt(events.seq, afterSeq)))
    .orderBy(events.seq)
    .limit(limit);
  return rows.map((r) => ({
    id: r.seq,
    type: r.type,
    reservationId: r.reservationId,
    version: r.version,
    tombstoneHash: r.tombstoneHash ?? undefined,
    changed: r.placement ? changedFields(r.placement) : undefined,
    occurredAt: r.occurredAt.toISOString(),
  }));
}

export async function getEventsWatermark(db: Db, venueId: string): Promise<number> {
  const venue = await venueOf(db, venueId);
  return venue?.eventsWatermark ?? 0;
}

export async function pruneEvents(db: Pick<Db, "select" | "delete" | "update">, venueId: string, cutoff: Date): Promise<void> {
  const old = and(eq(events.venueId, venueId), lt(events.occurredAt, cutoff));
  // The number is aggregated here: a shortened retention period can make one prune larger than a spread into Math.max.
  const [{ maxSeq }] = await db.select({ maxSeq: max(events.seq) }).from(events).where(old);
  if (maxSeq === null) return;
  await db.delete(events).where(old);
  await db
    .update(venues)
    .set({ eventsWatermark: maxSeq })
    .where(eq(venues.id, venueId));
}

export interface FloorTable {
  id: string;
  name: string;
  seats: number;
  zone: string;
  shape: string;
  posX: number;
  posY: number;
  rotation: number;
  occupied: boolean;
  reservationId?: string;
  partySize?: number;
  guestName?: string;
  /** C159. On an occupied table only. */
  overdueMinutes?: number | null;
}

/** How far ahead of the engine's clock a tablet's may be and still be asking about now. */
const CLOCK_SLACK_MS = 5 * 60_000;

export async function getFloorPlan(
  db: Db,
  venueId: string,
  date?: string,
  time?: string,
  night?: string,
): Promise<FloorTable[]> {
  const venue = await venueOf(db, venueId);
  if (!venue) return [];
  const now = new Date();
  // With `night`, a time before the day change is on the next calendar date, the current time of day included (C101).
  const on = night
    ? addDays(night, (time ?? localDateTime(now, venue.timezone).time) < venue.dayChangeTime ? 1 : 0)
    : date;
  const { at: point } = instantOrNow(on, time, venue.timezone, now);
  const allTables = await db
    .select()
    .from(tables)
    .where(eq(tables.venueId, venueId))
    .orderBy(tables.name);
  // Asked a little ahead of now, a party whose end lies in between has reached it: the tablet that asks is showing now.
  const ahead = point.getTime() - now.getTime();
  const clock = ahead > 0 && ahead <= CLOCK_SLACK_MS ? point : now;
  const tonight = nightOf(clock, venue.dayChangeTime, venue.timezone);
  const { from, to } = nightsBounds(tonight, addDays(tonight, 1), venue.dayChangeTime, venue.timezone);
  const nextInstant = new Date(point.getTime() + 1);
  // One read for the whole room, however many tables it has. Around tonight it reads the nights a seated party can hold
  // on from (C159), and any other moment alone. The moment is asked as its index holds the bookings, a range: two
  // comparisons would read all the venue has active.
  const read = point >= from && point < to ? holdsDuring(from, to) : holdsDuring(point, nextInstant);
  const rows = await db
    .select({
      tableId: tableAllocations.tableId,
      reservationId: tableAllocations.reservationId,
      startsAt: tableAllocations.startsAt,
      endsAt: tableAllocations.endsAt,
      status: reservations.status,
      partySize: reservations.partySize,
      guestName: reservations.guestName,
    })
    .from(tableAllocations)
    .innerJoin(reservations, eq(tableAllocations.reservationId, reservations.id))
    .where(and(eq(tableAllocations.venueId, venueId), eq(tableAllocations.active, true), read))
    .orderBy(tableAllocations.startsAt);
  const held = rows
    .map((row) => ({
      ...row,
      overdueMinutes: overdueMinutes(row, venue, clock, point),
      ...(row.status === "seated" ? seatedHold(row, venue, clock) : {}),
    }))
    .filter((row) => row.startsAt <= point && row.endsAt > point);
  // The people at the table come before a booking that waits for it.
  const holding = new Map([
    ...held.filter((row) => row.status !== "seated").map((row) => [row.tableId, row] as const),
    ...held.filter((row) => row.status === "seated").map((row) => [row.tableId, row] as const),
  ]);
  const result: FloorTable[] = [];
  for (const t of allTables) {
    const alloc = holding.get(t.id);
    result.push({
      id: t.id,
      name: t.name,
      seats: t.seats,
      zone: t.zone,
      shape: t.shape,
      posX: t.posX,
      posY: t.posY,
      rotation: t.rotation,
      occupied: alloc !== undefined,
      reservationId: alloc?.reservationId,
      partySize: alloc?.partySize,
      guestName: alloc?.guestName,
      overdueMinutes: alloc?.overdueMinutes,
    });
  }
  return result;
}

export interface PacingSlot {
  time: string;
  capacity: number;
  covers: number;
}

export interface PacingService {
  service: string;
  slots: PacingSlot[];
}

/** When each `attended` reservation was marked so. One whose event retention has deleted is left out. */
async function attendedTimes(db: Db, venueId: string, attended: { id: string; createdAt: Date }[]) {
  if (attended.length === 0) return new Map<string, Date>();
  const marks = await db
    .select({ id: events.reservationId, at: events.occurredAt })
    .from(events)
    .where(
      and(
        eq(events.venueId, venueId),
        // Bounds the read by date too. No event is older than its booking, so this drops nothing.
        gte(events.occurredAt, new Date(Math.min(...attended.map((r) => r.createdAt.getTime())))),
        eq(events.type, "attended"),
        inArray(events.reservationId, attended.map((r) => r.id)),
      ),
    )
    // One marked, undone and marked again has two. The last one stands.
    .orderBy(events.seq);
  return new Map(marks.map((m) => [m.id, m.at]));
}

export async function getPacing(
  db: Db,
  venueId: string,
  date: string,
): Promise<PacingService[]> {
  const venue = await venueOf(db, venueId);
  if (!venue) return [];
  const servicesRows = await db
    .select()
    .from(services)
    .where(eq(services.venueId, venueId));
  const tablesRows = await db
    .select()
    .from(tables)
    .where(eq(tables.venueId, venueId));
  const capacity = tablesRows.reduce((sum, t) => sum + t.seats, 0);
  const grids = servicesRows
    .filter((service) => servesDate(service, date))
    .map((service) => {
      const { start, end } = serviceWindow(service.openStart, service.openEnd);
      const slots: { time: string; at: Date }[] = [];
      for (const m of gridMinutes(start, end, venue.slotIntervalMinutes)) {
        slots.push({ time: toTime(m % (24 * 60)), at: slotTimestamp(date, m, venue.timezone) });
      }
      return { service: service.name, slots };
    });
  const instants = grids.flatMap((grid) => grid.slots.map((slot) => slot.at.getTime()));
  if (instants.length === 0) return [];
  // No filter by date or night: a slot counts whoever holds a booking at that instant (C102). The lower bound on the
  // start only keeps the index range short: a turn time is 8 hours at most, so nothing a day older still holds.
  const rows = await db
    .select({
      id: reservations.id,
      status: reservations.status,
      partySize: reservations.partySize,
      startsAt: reservations.startsAt,
      endsAt: reservations.endsAt,
      createdAt: reservations.createdAt,
    })
    .from(reservations)
    .where(
      and(
        eq(reservations.venueId, venueId),
        inArray(reservations.status, [...ACTIVE_STATUSES, "attended"]),
        gt(reservations.startsAt, new Date(Math.min(...instants) - 24 * 60 * 60_000)),
        lte(reservations.startsAt, new Date(Math.max(...instants))),
        gt(reservations.endsAt, new Date(Math.min(...instants))),
      ),
    );
  const left = await attendedTimes(db, venueId, rows.filter((r) => r.status === "attended"));
  const held = rows.map((r) => {
    const leftAt = left.get(r.id);
    return leftAt && leftAt < r.endsAt ? { ...r, endsAt: leftAt } : r;
  });
  return grids.map((grid) => ({
    service: grid.service,
    slots: grid.slots.map(({ time, at }) => ({
      time,
      capacity,
      covers: held.filter((r) => r.startsAt <= at && r.endsAt > at).reduce((sum, r) => sum + r.partySize, 0),
    })),
  }));
}

interface GridSlot {
  date: string;
  time: string;
  available: boolean;
  /** The codes of the reasons that rule the slot out. Internal: no answer carries them. */
  codes: string[];
}

/**
 * The most starts one availability read evaluates for a date, across all services (C8). A venue may hold many long
 * services on a short interval, so an unbounded grid lets one read take the process's time. An ordinary venue is far
 * below it (a 24-hour service every 5 minutes is 288).
 */
export const MAX_GRID_STARTS_PER_DATE = 480;

/** How many dates of one public read run at once, so one read never holds the whole pool. */
const DAYS_IN_FLIGHT = 3;

/**
 * The snapshot for the grids of `dates`, which are in order. One query at a time, so a read holds one connection. Its
 * window only has to hold every start's: a start is on its date or the next, in a zone less than a day from UTC.
 */
async function readSnapshot(
  db: Db,
  venue: ChannelVenue,
  dates: string[],
  partySize: number,
  moving?: Moving,
): Promise<Snapshot> {
  const midnight = (date: string, days: number) => Date.parse(`${addDays(date, days)}T00:00:00Z`);
  const held = moving ? [moving.current.startsAt.getTime(), moving.current.endsAt.getTime()] : [];
  const length = turnMinutes(venue.turnTimes, partySize) * 60000;
  const from = new Date(Math.min(midnight(dates[0]!, -1), ...held));
  const to = new Date(Math.max(midnight(dates.at(-1)!, 3) + length, ...held));
  const exceptId = moving?.current.id;
  const venueTables = await db
    .select({ id: tables.id, seats: tables.seats, zone: tables.zone })
    .from(tables)
    .where(eq(tables.venueId, venue.id));
  const allocations = await db
    .select({ tableId: tableAllocations.tableId, startsAt: tableAllocations.startsAt, endsAt: tableAllocations.endsAt })
    .from(tableAllocations)
    .where(
      and(
        eq(tableAllocations.venueId, venue.id),
        eq(tableAllocations.active, true),
        holdsDuring(from, to),
        exceptId ? ne(tableAllocations.reservationId, exceptId) : undefined,
      ),
    );
  const unseated =
    partySize <= venue.overbookingCeiling ? await unseatedBookings(db, venue.id, from, to, exceptId) : [];
  const seated = await seatedDuring(db, venue, { startsAt: from, endsAt: to }, exceptId);
  return { tables: venueTables, allocations, unseated, seated, guestNights: new Map(), offsets: rememberingOffsets() };
}

async function gridAvailability(
  db: Db,
  venue: ChannelVenue,
  serviceRows: ServiceRow[],
  date: string,
  partySize: number,
  zone: string,
  moving?: Moving,
  snapshot?: Snapshot,
): Promise<Record<string, GridSlot[]>> {
  const read = snapshot ?? (await readSnapshot(db, venue, [date], partySize, moving));
  const result: Record<string, GridSlot[]> = {};
  const grids = new Map<ServiceRow, number[]>();
  for (const service of serviceRows) {
    if (!servesDate(service, date)) continue;
    const { start, end } = serviceWindow(service.openStart, service.openEnd);
    grids.set(service, gridMinutes(start, end, venue.slotIntervalMinutes));
  }
  // Past the bound the later services (by opening time, then name) lose their later starts, whatever the row order.
  const allowance = new Map<ServiceRow, number>();
  let left = MAX_GRID_STARTS_PER_DATE;
  const byOpening = [...grids.keys()].sort(
    (a, b) => a.openStart.localeCompare(b.openStart) || a.name.localeCompare(b.name),
  );
  for (const service of byOpening) {
    const take = Math.min(left, grids.get(service)!.length);
    allowance.set(service, take);
    left -= take;
  }
  for (const [service, minutes] of grids) {
    const slots: GridSlot[] = [];
    for (const m of minutes.slice(0, allowance.get(service))) {
      const query: SlotQuery = {
        date: addDays(date, Math.floor(m / (24 * 60))),
        time: toTime(m % (24 * 60)),
        partySize,
        zone,
      };
      const reasons = await evaluateSlot(db, venue, serviceRows, query, moving, read);
      if (reasons.some((r) => r.code === "outside_hours")) continue;
      slots.push({
        date: query.date,
        time: query.time,
        available: reasons.length === 0,
        codes: reasons.map((r) => r.code),
      });
    }
    result[service.name] = slots;
  }
  return result;
}

/** The reservation an availability read leaves out, as it is stored (C92). */
interface Moving {
  current: ReservationRow;
  time: string;
  tableIds: string[];
}

export type MovingError = "reservation_not_found" | "invalid_transition";

/** Only a `booked` reservation of this venue can be asked about, as only one can move (C86). */
async function movingReservation(db: Db, venue: VenueRow, id: string): Promise<Moving | MovingError> {
  const [current] = await db
    .select()
    .from(reservations)
    .where(and(eq(reservations.id, id), eq(reservations.venueId, venue.id)))
    .limit(1);
  if (!current) return "reservation_not_found";
  if (current.status !== "booked") return "invalid_transition";
  const held = await tablesHeld(db, venue.id, [current]);
  return { current, time: formatTime(current.startsAt, venue.timezone), tableIds: held.get(id)! };
}

/** The zone a read asks about: left out it is the reservation's own, and an empty one is none, as on a modify. */
function moveZone(moving: Moving, requested: string | undefined): string {
  return requested ?? moving.current.zone;
}

/**
 * Whether a key's availability read must offer nothing, as its create would book nothing (C108). A read about moving a
 * booking the venue holds answers as ever, because the modify does.
 */
const takesNoNewBooking = (venue: VenueRow, byKey: boolean, moving: Moving | undefined) =>
  byKey && !venue.enabled && !moving;

const NOT_ACCEPTING: Reason = {
  code: "venue_not_accepting",
  message: "The venue is not accepting bookings.",
  details: {},
};

export async function getAvailability(
  db: Db,
  venueId: string,
  date: string,
  partySize: number,
  reservationId?: string,
  requestedZone?: string,
  byKey = false,
): Promise<Record<string, AvailabilitySlot[]> | MovingError> {
  const venue = await venueOf(db, venueId);
  if (!venue) return {};
  const moving = reservationId === undefined ? undefined : await movingReservation(db, venue, reservationId);
  if (typeof moving === "string") return moving;
  const serviceRows = await db.select().from(services).where(eq(services.venueId, venueId));
  const zone = moving ? moveZone(moving, requestedZone) : "";
  const grid = await gridAvailability(db, venue, serviceRows, date, partySize, zone, moving);
  const closed = takesNoNewBooking(venue, byKey, moving);
  const result: Record<string, AvailabilitySlot[]> = {};
  for (const [name, slots] of Object.entries(grid)) {
    result[name] = slots.map((s) => ({ date: s.date, time: s.time, available: !closed && s.available, type: "free" }));
  }
  return result;
}

export type PublicEmptyReason = "past_date" | "beyond_horizon";

type PublicChannelView = { venue: ChannelVenue; serviceRows: ServiceRow[] };

const freeTimes = (slots: GridSlot[]) => [...new Set(slots.filter((s) => s.available).map((s) => s.time))].sort();

// The one availability computation of the public channel, shared by `publicTimes` and `publicDays`. `slots` start on
// `date`. `late` are the starts after midnight of the services that open on it, which are dated the next day (C98).
// Every one is judged by the create's rules, so a past start drops out whatever date was asked.
async function publicDayGrid(
  db: Db,
  view: PublicChannelView,
  date: string,
  partySize: number,
  snapshot: Snapshot,
): Promise<{ times: string[]; reason: PublicEmptyReason | null; slots: GridSlot[]; late: GridSlot[] }> {
  const { venue, serviceRows } = view;
  const byService = await gridAvailability(db, venue, serviceRows, date, partySize, "", undefined, snapshot);
  const grid = Object.values(byService).flat();
  const slots = grid.filter((s) => s.date === date);
  const times = freeTimes(slots);
  const late = grid.filter((s) => s.date !== date);
  const tonight = nightOf(new Date(), venue.dayChangeTime, venue.timezone);
  let reason: PublicEmptyReason | null = null;
  if (times.length === 0 && date < tonight) reason = "past_date";
  else if (times.length === 0 && venue.maxAdvanceDays !== null && date > addDays(tonight, venue.maxAdvanceDays)) {
    reason = "beyond_horizon";
  }
  return { times, reason, slots, late };
}

async function publicView(db: Db, venueId: string, rules: OnlineRules): Promise<PublicChannelView | null> {
  const stored = await venueOf(db, venueId);
  if (!stored) return null;
  return applyChannel(stored, await db.select().from(services).where(eq(services.venueId, venueId)), {
    kind: "public",
    rules,
  });
}

/**
 * The local times a public create would accept now for this date and party, ascending, each once. When there are
 * none, `reason` says so for a date already gone or past the horizon; any other empty answer has `reason: null`.
 */
export async function publicTimes(
  db: Db,
  venueId: string,
  date: string,
  partySize: number,
  rules: OnlineRules,
  extras?: PublicSlotOptions,
): Promise<{ times: string[]; reason: PublicEmptyReason | null; slots?: PublicSlot[]; afterMidnight?: PublicAfterMidnight }> {
  const view = await publicView(db, venueId, rules);
  if (!view) return { times: [], reason: null, ...(extras ? { slots: [] } : {}) };
  const snapshot = await readSnapshot(db, view.venue, [date], partySize);
  const { reason, slots, late } = await publicDayGrid(db, view, date, partySize, snapshot);
  const listed = async (on: string, grid: GridSlot[]): Promise<{ times: string[]; slots?: PublicSlot[] }> => {
    if (!extras) return { times: freeTimes(grid) };
    const detailed = await publicSlots(db, view, on, partySize, grid, extras, snapshot);
    return { times: detailed.map((s) => s.time), slots: detailed };
  };
  const own = await listed(date, slots);
  const next = addDays(date, 1);
  const after = await listed(next, late);
  return { ...own, reason, ...(after.times.length > 0 ? { afterMidnight: { date: next, ...after } } : {}) };
}

export interface PublicAfterMidnight {
  /** The calendar date of `times`, the one a create sends with them. */
  date: string;
  times: string[];
  slots?: PublicSlot[];
}

export interface PublicSlotOptions {
  /** The effective public zones (C66), in order. Empty when the slots carry no zones. */
  zones: string[];
  /** Keeps only the slots whose `zones` hold it. Must be one of `zones`. */
  zone?: string;
  showServiceNames: boolean;
}

export interface PublicSlot {
  time: string;
  zones?: string[];
  service?: string;
}

/**
 * The slots of C66 for the times `publicDayGrid` found free. A zone holds a time when the same rules, run with that
 * zone, accept it (`evaluateSlot`, as a create in the zone does). The zones run together; a time free for no table
 * at all is never evaluated again, since a table of a zone is a table.
 */
async function publicSlots(
  db: Db,
  view: PublicChannelView,
  date: string,
  partySize: number,
  grid: GridSlot[],
  { zones, zone, showServiceNames }: PublicSlotOptions,
  snapshot: Snapshot,
): Promise<PublicSlot[]> {
  const times = freeTimes(grid);
  const freeIn = new Map<string, Set<string>>();
  await Promise.all(
    zones.map(async (z) => {
      const free = new Set<string>();
      for (const time of times) {
        const query = { date, time, partySize, zone: z };
        const reasons = await evaluateSlot(db, view.venue, view.serviceRows, query, undefined, snapshot);
        if (reasons.length === 0) free.add(time);
      }
      freeIn.set(z, free);
    }),
  );
  const slots: PublicSlot[] = [];
  for (const time of times) {
    const slot: PublicSlot = { time };
    if (zones.length > 0) slot.zones = zones.filter((z) => freeIn.get(z)!.has(time));
    if (showServiceNames) slot.service = serviceAt(view.serviceRows, date, time)?.name ?? "";
    if (zone !== undefined && !slot.zones?.includes(zone)) continue;
    slots.push(slot);
  }
  return slots;
}

export type PublicDayStatus = "available" | "full" | "closed" | "outside_window";

export interface PublicDay {
  date: string;
  status: PublicDayStatus;
  firstTime: string | null;
  /** The first start after midnight of this date's services, on the next date. It never changes `status` (C98). */
  afterMidnight?: { date: string; firstTime: string };
}

// A start that no table decides: the date is blocked, or the start is past or inside the lead time.
const DATE_OR_CLOCK_CODES = new Set(["date_blocked", "lead_time_violation"]);

/**
 * The status of each date for a party (ADR-0021, C63): the first of available, outside_window, closed and full.
 * It runs the same grid as `publicTimes` per date and maps its result. A served date is `closed` when it has no
 * slot, or when every slot is ruled out by the date being blocked or by the clock (past or inside the lead
 * time); it is `full` when some start is left to the clock and the tables, limits or capacity refuse them all.
 */
export async function publicDays(
  db: Db,
  venueId: string,
  dates: string[],
  partySize: number,
  rules: OnlineRules,
): Promise<PublicDay[]> {
  const view = await publicView(db, venueId, rules);
  const snapshot = view && (await readSnapshot(db, view.venue, dates, partySize));
  // C8: at most DAYS_IN_FLIGHT dates run at once.
  const days: PublicDay[] = new Array(dates.length);
  let next = 0;
  const lane = async () => {
    while (next < dates.length) {
      const i = next++;
      days[i] = await publicDay(db, view, dates[i]!, partySize, snapshot);
    }
  };
  await Promise.all(Array.from({ length: Math.min(DAYS_IN_FLIGHT, dates.length) }, lane));
  return days;
}

async function publicDay(
  db: Db,
  view: PublicChannelView | null,
  date: string,
  partySize: number,
  snapshot: Snapshot | null,
): Promise<PublicDay> {
  if (!view) return { date, status: "closed", firstTime: null };
  const { times, reason, slots, late } = await publicDayGrid(db, view, date, partySize, snapshot!);
  const lateFirst = freeTimes(late)[0];
  const after = lateFirst ? { afterMidnight: { date: addDays(date, 1), firstTime: lateFirst } } : {};
  if (times.length > 0) return { date, status: "available", firstTime: times[0]!, ...after };
  if (reason !== null) return { date, status: "outside_window", firstTime: null, ...after };
  if (slots.every((s) => s.codes.some((code) => DATE_OR_CLOCK_CODES.has(code)))) {
    return { date, status: "closed", firstTime: null, ...after };
  }
  return { date, status: "full", firstTime: null, ...after };
}

export async function explainSlot(
  db: Db,
  venueId: string,
  query: { date: string; time: string; partySize: number; zone?: string; reservationId?: string },
  byKey = false,
): Promise<Explanation | MovingError | null> {
  const venue = await venueOf(db, venueId);
  if (!venue) return null;
  const { reservationId } = query;
  const moving = reservationId === undefined ? undefined : await movingReservation(db, venue, reservationId);
  if (typeof moving === "string") return moving;
  const serviceRows = await db.select().from(services).where(eq(services.venueId, venueId));
  const zone = moving ? moveZone(moving, query.zone) : (query.zone ?? "");
  const ruled = await evaluateSlot(
    db,
    venue,
    serviceRows,
    { date: query.date, time: query.time, partySize: query.partySize, zone },
    moving,
  );
  const closed = takesNoNewBooking(venue, byKey, moving);
  const reasons = closed ? [NOT_ACCEPTING, ...ruled] : ruled;
  const nearest: string[] = [];
  if (reasons.length > 0 && !closed) {
    const grid = await gridAvailability(db, venue, serviceRows, query.date, query.partySize, zone, moving);
    const asked = toMinutes(query.time);
    const times = new Set(
      Object.values(grid)
        .flat()
        .filter((s) => s.available && s.date === query.date)
        .map((s) => s.time),
    );
    const byDistance = [...times].sort(
      (a, b) => Math.abs(toMinutes(a) - asked) - Math.abs(toMinutes(b) - asked) || a.localeCompare(b),
    );
    nearest.push(...byDistance.slice(0, 3));
  }
  return {
    date: query.date,
    time: query.time,
    partySize: query.partySize,
    ...(query.zone ? { zone: query.zone } : {}),
    available: reasons.length === 0,
    reasons,
    nearest,
  };
}

// `minutes` counts from the midnight of `date`, past 24h for a service that runs into the next day.
function slotTimestamp(date: string, minutes: number, timezone: string): Date {
  const day = Math.floor(minutes / (24 * 60));
  return toTimestamp(addDays(date, day), toTime(minutes % (24 * 60)), timezone);
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
