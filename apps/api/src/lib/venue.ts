import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, ne, or } from "drizzle-orm";
import { anyOf } from "./any-of";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import {
  emailOutbox,
  guestAudit,
  guests,
  reservations,
  services,
  tombstones,
  venueMemberships,
  venues,
  waitlist,
} from "../db/schema";
import * as schema from "../db/schema";
import type { CountryCode } from "libphonenumber-js";
import type { DateRange } from "./booking-policy";
import type { FieldProblem } from "./body";
import { poolSettings } from "../demo/settings";
import { consentColumns } from "./consent";
import { dietaryEnabled, dietaryValuesHidden } from "./dietary";
import { appendEvents, type NewEvent } from "./events";
import type { Origin } from "./origin";
import { countBlocklistEntries, guestContactKeys } from "./blocklist";
import { laterOf, seal, type BlockedReason } from "./blocking";
import { MAX_CONTACT_LENGTH, normalizeContact, venueCountry, type ContactKey } from "./contact";
import { canBeAnothers, NOTHING, scopeOf, stillHeld, type ErasureScope, type PossibleMatch } from "./erasure-scope";
import {
  auditGuests,
  forgetLeft,
  forgetMergeState,
  lockChains,
  lockReservations,
  withMerged,
} from "./guests";
import {
  EMAIL_TEMPLATE,
  guestEmail,
  storedChoice,
  type EmailDefault,
  type GuestEmailVenue,
  type NotificationsChoice,
} from "./guest-email";
import { recordMembershipAudit, type MembershipAuditEntry } from "./membership-audit";
import { ratingColumns } from "./rating";
import { NO_LATE_NOTICE } from "./late";
import { reconfirmationColumns } from "./reconfirmation";
import { boundLockWaits, isLockFailure, lockAcceptingOff, lockOverbooking, sha256Hex } from "./reservations";
import { deleteLinks } from "./self-service";
import { createSlots } from "./slots";
import { nightOf, normalizeMinute, serviceWindow, toMinutes } from "./time";
import type { TurnTime } from "./turn-times";
import { resendKeyring, sealResendKey } from "./resend-key";

export type Db = NodePgDatabase<typeof schema>;
export type DbTx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The `info.version` of docs/contract/openapi.yaml. */
export const CONTRACT_VERSION = "0.22.0";

/** What the instance supports, so a client can know before it asks (ADR-0029 rule (d), C97). Read only. */
export const SUPPORT = {
  contractVersion: CONTRACT_VERSION,
  capabilities: {
    /** `enabled: false` refuses new bookings from keys and guests (C108). */
    enforcesEnabled: true,
    /** Turning online booking on needs a privacy notice, and the public config names the controller (C109, C110). */
    enforcesPrivacyNotice: true,
    /** The config reads and writes `retentionDays`, and only a staff admin changes it (C111). */
    acceptsRetentionDays: true,
    /** The config reads `mailSender` (C112). */
    reportsMailSender: true,
    /** The config reads and writes `notificationsChoice` and reads `emailDefault`, and a venue sends under `default` once confirmed (C115). */
    defaultsGuestEmail: true,
    /** A modify takes `lateMinutes` and a reservation reads the three late fields. It does not say anyone looks (C123). */
    reportsGuestDelay: true,
    /** The config reads and writes `blockingYears`, and only a staff admin changes it (C133). */
    acceptsBlockingYears: true,
  },
} as const;

const MIN_RETENTION_DAYS = 30;
const MAX_RETENTION_DAYS = 1095;
const MIN_BLOCKING_YEARS = 1;
const MAX_BLOCKING_YEARS = 6;

export type MailSender = "venue" | "instance" | "none";

/**
 * What a send of the venue's mail would go out with now, or null when nothing would be sent: the effective email
 * setting (C115), then the identity and the fallback every send goes through. Anything that offers or reports mail
 * asks here.
 */
export async function venueSender(db: Db, venueId: string, venue: GuestEmailVenue) {
  return (await guestEmail(db, venueId, venue)).sender;
}

export interface VenueConfig {
  enabled: boolean;
  noticeAddress: string;
  /** The effective value (C115): whether guest email is sent now under the venue's choice. */
  notificationsEnabled: boolean;
  /** What the venue chose: `on`, `off`, or `default` while it never chose (C115). */
  notificationsChoice: NotificationsChoice;
  /** Read only: what `default` still needs and the digest to confirm (C115). */
  emailDefault: EmailDefault;
  resendConfigured: boolean;
  /** Read only: whose mail account this venue's mail leaves through now, or `none` when nothing is sent (C112). */
  mailSender: MailSender;
  fromEmail: string;
  slotIntervalMinutes: number;
  leadTimeMinutes: number;
  lastSeatingOffsetMinutes: number;
  phoneCountry: string | null;
  turnTimes?: TurnTime[];
  overbookingCeiling: number;
  maxAdvanceDays: number | null;
  maxActivePerGuestPerDay: number | null;
  blockedDates: DateRange[];
  dayChangeTime: string;
  retentionDays: number;
  /** Years a sealed copy is kept before it is destroyed (ADR-0045, C133). */
  blockingYears: number;
  /** Read only: the instance switch `DIETARY`, the same for every venue (ADR-0027). */
  dietaryEnabled: boolean;
  /** Read only: values of this venue's current and upcoming bookings exist and no read returns them (C82). */
  dietaryValuesHidden: boolean;
  contractVersion: (typeof SUPPORT)["contractVersion"];
  capabilities: (typeof SUPPORT)["capabilities"];
}

/** Advice in the answer of a config save. It never stops the save (C99). */
export type ConfigWarning =
  | { code: "day_change_inside_service"; message: string; services: string[] }
  | { code: "nights_moved"; message: string; count: number };

export type ConfigResult =
  | { ok: true; config: VenueConfig; warnings: ConfigWarning[] }
  | {
      ok: false;
      code: "notice_address_required" | "venue_not_found" | "venue_busy" | "invalid_request" | "forbidden";
      /** With `invalid_request`: the value the stored one made wrong. */
      fields?: FieldProblem[];
    };

export type ConfirmResult =
  | { ok: true; config: VenueConfig }
  | { ok: false; code: "venue_not_found" | "venue_busy" | "invalid_request" | "email_identity_changed" };

export interface ErasureResult {
  erasedReservations: number;
  erasedGuests: number;
  erasedWaitlistEntries: number;
  blocklistEntriesKept: number;
  /** Rows left in place because they can be this person's or another's (C5). */
  possibleMatchesKept: number;
  /** Where a person looks at them: the first `MATCHES_SHOWN`, with no contact. */
  possibleMatches: PossibleMatch[];
  /** When the sealed copy of what the erasure cleared is destroyed. Null when nothing was sealed (C129, C134, C136). */
  blockedUntil: Date | null;
}

export async function createVenue(
  db: Db,
  userId: string,
  input: { id?: string; name: string; timezone?: string },
): Promise<{ id: string }> {
  const id = input.id ?? randomUUID();
  await db.transaction(async (tx) => {
    await tx.insert(venues).values({
      id,
      name: input.name,
      timezone: input.timezone ?? "UTC",
      enabled: false,
    });
    await tx.insert(venueMemberships).values({
      userId,
      venueId: id,
      role: "admin",
    });
  });
  return { id };
}

export async function getConfig(db: Db, venueId: string): Promise<VenueConfig | null> {
  const venue = (
    await db.select().from(venues).where(eq(venues.id, venueId)).limit(1)
  )[0];
  if (!venue) return null;
  const mail = await guestEmail(db, venueId, venue);
  return {
    enabled: venue.enabled,
    noticeAddress: venue.noticeAddress,
    notificationsEnabled: mail.effective,
    notificationsChoice: mail.choice,
    emailDefault: mail.emailDefault,
    resendConfigured: venue.resendApiKey != null,
    mailSender: mail.sender?.account ?? "none",
    fromEmail: venue.fromEmail,
    slotIntervalMinutes: venue.slotIntervalMinutes,
    leadTimeMinutes: venue.leadTimeMinutes,
    lastSeatingOffsetMinutes: venue.lastSeatingOffsetMinutes,
    phoneCountry: venue.phoneCountry,
    ...turnTimesField(venue.turnTimes),
    overbookingCeiling: venue.overbookingCeiling,
    maxAdvanceDays: venue.maxAdvanceDays,
    maxActivePerGuestPerDay: venue.maxActivePerGuestPerDay,
    blockedDates: venue.blockedDates,
    dayChangeTime: venue.dayChangeTime,
    retentionDays: venue.retentionDays,
    blockingYears: venue.blockingYears,
    dietaryEnabled: dietaryEnabled(),
    dietaryValuesHidden: await dietaryValuesHidden(db, venueId, venue),
    ...SUPPORT,
  };
}

function turnTimesField(turnTimes: TurnTime[]): { turnTimes?: TurnTime[] } {
  return turnTimes.length > 0 ? { turnTimes } : {};
}

export async function setConfig(
  db: Db,
  venueId: string,
  input: {
    enabled?: boolean;
    noticeAddress?: string;
    /** The value a client read and writes back (C115): equal to the effective value it changes nothing. */
    notificationsEnabled?: boolean;
    notificationsChoice?: NotificationsChoice;
    resendApiKey?: string;
    fromEmail?: string;
    slotIntervalMinutes?: number;
    leadTimeMinutes?: number;
    lastSeatingOffsetMinutes?: number;
    phoneCountry?: CountryCode | null;
    turnTimes?: TurnTime[];
    overbookingCeiling?: number;
    maxAdvanceDays?: number | null;
    maxActivePerGuestPerDay?: number | null;
    blockedDates?: DateRange[];
    dayChangeTime?: string;
    retentionDays?: number;
    blockingYears?: number;
  },
  /** The account of the staff session behind the save. Null for an API key, which cannot change `retentionDays` or `blockingYears`. */
  staffUserId: string | null = null,
): Promise<ConfigResult> {
  // The merge reads every column and writes every column back, so two updates to different fields would lose one.
  // FOR NO KEY UPDATE serializes config writers and still lets bookings (plain reads, FOR KEY SHARE on inserts) through.
  const save = db.transaction(async (tx): Promise<ConfigResult> => {
    const venue = (
      await tx.select().from(venues).where(eq(venues.id, venueId)).for("no key update").limit(1)
    )[0];
    if (!venue) return { ok: false, code: "venue_not_found" };
    const enabled = input.enabled ?? venue.enabled;
    const noticeAddress =
      input.noticeAddress !== undefined ? input.noticeAddress : venue.noticeAddress;
    // C6: turning the venue on needs a notice address, and so does keeping one that is on. A venue already on without
    // one, as an upgrade can leave it (C108), saves its other settings.
    if (enabled && noticeAddress === "" && !(venue.enabled && venue.noticeAddress === "")) {
      return { ok: false, code: "notice_address_required" };
    }
    // C111: compared under the row lock, so a key that echoes a value staff has just replaced does not put it back.
    // An equal value passes unchecked: an operator may have stored one outside the range.
    const retentionDays = input.retentionDays ?? venue.retentionDays;
    let retentionChange: MembershipAuditEntry | null = null;
    if (retentionDays !== venue.retentionDays) {
      if (retentionDays < MIN_RETENTION_DAYS || retentionDays > MAX_RETENTION_DAYS) {
        return { ok: false, code: "invalid_request", fields: [{ path: "retentionDays", problem: "invalid" }] };
      }
      if (staffUserId === null) return { ok: false, code: "forbidden" };
      retentionChange = {
        action: "retention_changed",
        actorUserId: staffUserId,
        retentionDaysFrom: venue.retentionDays,
        retentionDaysTo: retentionDays,
      };
    }
    // C133: as `retentionDays`, compared under the row lock, and with no audit row: it destroys nothing already sealed.
    const blockingYears = input.blockingYears ?? venue.blockingYears;
    if (blockingYears !== venue.blockingYears) {
      if (blockingYears < MIN_BLOCKING_YEARS || blockingYears > MAX_BLOCKING_YEARS) {
        return { ok: false, code: "invalid_request", fields: [{ path: "blockingYears", problem: "invalid" }] };
      }
      if (staffUserId === null) return { ok: false, code: "forbidden" };
    }
    const slotIntervalMinutes = input.slotIntervalMinutes ?? venue.slotIntervalMinutes;
    const leadTimeMinutes = input.leadTimeMinutes ?? venue.leadTimeMinutes;
    const lastSeatingOffsetMinutes =
      input.lastSeatingOffsetMinutes ?? venue.lastSeatingOffsetMinutes;
    const fromEmail = input.fromEmail !== undefined ? input.fromEmail : venue.fromEmail;
    const phoneCountry = input.phoneCountry !== undefined ? input.phoneCountry : venue.phoneCountry;
    const turnTimes = input.turnTimes ?? venue.turnTimes;
    const overbookingCeiling = input.overbookingCeiling ?? venue.overbookingCeiling;
    const maxAdvanceDays = input.maxAdvanceDays !== undefined ? input.maxAdvanceDays : venue.maxAdvanceDays;
    const maxActivePerGuestPerDay =
      input.maxActivePerGuestPerDay !== undefined ? input.maxActivePerGuestPerDay : venue.maxActivePerGuestPerDay;
    const blockedDates = input.blockedDates ?? venue.blockedDates;
    const dayChangeTime = input.dayChangeTime ?? venue.dayChangeTime;
    const resendApiKey =
      input.resendApiKey !== undefined
        ? input.resendApiKey === ""
          ? null
          : sealResendKey(input.resendApiKey, venueId, resendKeyring)
        : venue.resendApiKey;
    // C115: a choice wins over `notificationsEnabled`, which changes nothing when it equals what the venue reads now.
    let notificationsEnabled = venue.notificationsEnabled;
    if (input.notificationsChoice !== undefined) {
      notificationsEnabled = storedChoice(input.notificationsChoice);
    } else if (input.notificationsEnabled !== undefined) {
      const before = await guestEmail(tx as unknown as Db, venueId, venue);
      if (input.notificationsEnabled !== before.effective) notificationsEnabled = input.notificationsEnabled;
    }
    // C108: the bookings from outside that read the switch as on commit before the save that turns it off.
    if (venue.enabled && !enabled) {
      await boundLockWaits(tx);
      await lockAcceptingOff(tx, venueId);
    }
    // C24: a write that counted under the old ceiling commits before the new one does. The wait is bounded, so a
    // change that gives up lets the bookings queued behind it go on.
    if (overbookingCeiling !== venue.overbookingCeiling) {
      await boundLockWaits(tx);
      await lockOverbooking(tx, venueId);
    }
    await tx
      .update(venues)
      .set({
        enabled,
        noticeAddress,
        notificationsEnabled,
        resendApiKey,
        fromEmail,
        slotIntervalMinutes,
        leadTimeMinutes,
        lastSeatingOffsetMinutes,
        phoneCountry,
        turnTimes,
        overbookingCeiling,
        maxAdvanceDays,
        maxActivePerGuestPerDay,
        blockedDates,
        dayChangeTime,
        retentionDays,
        blockingYears,
      })
      .where(eq(venues.id, venueId));
    if (retentionChange) await recordMembershipAudit(tx, venueId, [retentionChange]);
    const warnings = [
      ...(await serviceCrossingWarnings(tx, venueId, dayChangeTime)),
      ...(await movedNightWarnings(tx, venueId, venue.timezone, venue.dayChangeTime, dayChangeTime)),
    ];
    const mail = await guestEmail(tx as unknown as Db, venueId, { ...venue, notificationsEnabled, resendApiKey, fromEmail });
    return {
      ok: true,
      warnings,
      config: {
        enabled,
        noticeAddress,
        notificationsEnabled: mail.effective,
        notificationsChoice: mail.choice,
        emailDefault: mail.emailDefault,
        resendConfigured: resendApiKey != null,
        mailSender: mail.sender?.account ?? "none",
        fromEmail,
        slotIntervalMinutes,
        leadTimeMinutes,
        lastSeatingOffsetMinutes,
        phoneCountry,
        ...turnTimesField(turnTimes),
        overbookingCeiling,
        maxAdvanceDays,
        maxActivePerGuestPerDay,
        blockedDates,
        dayChangeTime,
        retentionDays,
        blockingYears,
        dietaryEnabled: dietaryEnabled(),
        dietaryValuesHidden: await dietaryValuesHidden(tx, venueId, { timezone: venue.timezone, dayChangeTime }),
        ...SUPPORT,
      },
    };
  });
  return save.catch((error): ConfigResult => {
    if (isLockFailure(error)) return { ok: false, code: "venue_busy" };
    throw error;
  });
}

/**
 * C115: records that a person of the venue has read what guest email goes out with. `digest` is the one the caller
 * read. The row and the audit entry commit together. The caller has checked that this is a staff session of an admin.
 */
export async function confirmEmailIdentity(db: Db, venueId: string, staffUserId: string, digest: string): Promise<ConfirmResult> {
  const save = db.transaction(async (tx): Promise<ConfirmResult> => {
    const venue = (
      await tx.select().from(venues).where(eq(venues.id, venueId)).for("no key update").limit(1)
    )[0];
    if (!venue) return { ok: false, code: "venue_not_found" };
    const { emailDefault } = await guestEmail(tx as unknown as Db, venueId, venue);
    if (emailDefault.missing.some((m) => m !== "confirmation")) return { ok: false, code: "invalid_request" };
    if (digest !== emailDefault.digest) return { ok: false, code: "email_identity_changed" };
    if (!emailDefault.missing.includes("confirmation")) {
      return { ok: true, config: (await getConfig(tx as unknown as Db, venueId))! };
    }
    await tx
      .update(venues)
      .set({
        emailConfirmedBy: staffUserId,
        emailConfirmedAt: new Date(),
        emailConfirmedDigest: digest,
        emailConfirmedTemplate: EMAIL_TEMPLATE,
      })
      .where(eq(venues.id, venueId));
    await recordMembershipAudit(tx, venueId, [{ action: "email_identity_confirmed", actorUserId: staffUserId }]);
    return { ok: true, config: (await getConfig(tx as unknown as Db, venueId))! };
  });
  return save.catch((error): ConfirmResult => {
    if (isLockFailure(error)) return { ok: false, code: "venue_busy" };
    throw error;
  });
}

/** The services open before and after the day-change time, so their bookings fall on two nights. */
async function serviceCrossingWarnings(tx: DbTx, venueId: string, dayChangeTime: string): Promise<ConfigWarning[]> {
  const rows = await tx.select().from(services).where(eq(services.venueId, venueId)).orderBy(services.name);
  const crossed = rows
    .filter((service) => {
      const { start, end } = serviceWindow(service.openStart, service.openEnd);
      const change = normalizeMinute(toMinutes(dayChangeTime), start);
      return change > start && change < end;
    })
    .map((service) => service.name);
  if (crossed.length === 0) return [];
  return [
    {
      code: "day_change_inside_service",
      message: `The day changes at ${dayChangeTime}, while a service is open. Its bookings split across two nights.`,
      services: crossed,
    },
  ];
}

/** The upcoming bookings that a new day-change time files under another night. No row is written. */
async function movedNightWarnings(
  tx: DbTx,
  venueId: string,
  timezone: string,
  from: string,
  to: string,
): Promise<ConfigWarning[]> {
  if (from === to) return [];
  const upcoming = await tx
    .select({ startsAt: reservations.startsAt })
    .from(reservations)
    .where(
      and(
        eq(reservations.venueId, venueId),
        inArray(reservations.status, ["booked", "seated"]),
        gte(reservations.startsAt, new Date()),
      ),
    );
  const count = upcoming.filter((r) => nightOf(r.startsAt, from, timezone) !== nightOf(r.startsAt, to, timezone)).length;
  if (count === 0) return [];
  return [{ code: "nights_moved", message: `Upcoming reservations that moved to another night: ${count}.`, count }];
}

interface ErasureTarget {
  guestId?: string;
  principal?: string;
  /** A contact as it was typed, for the rows whose contact nobody could read. */
  unreadContact?: string;
}

/** The matches an erasure shows. The count is of all of them, and a repeat shows the next ones once these are gone. */
const MATCHES_SHOWN = 100;

/** An erasure holds a connection while it compares every row of the venue, so a few at once would leave none for the rest. */
const inErasureSlot = createSlots(Math.max(1, Math.min(2, Math.floor(poolSettings().max / 4))));

export async function erase(
  db: Db,
  venueId: string,
  guestId?: string,
  principal?: string,
  actor = "",
  origin: Origin | null = null,
  unreadContact?: string,
): Promise<ErasureResult> {
  const venue = (await db.select().from(venues).where(eq(venues.id, venueId)).limit(1))[0];
  if (!venue || (!guestId && !principal && !unreadContact)) {
    return { erasedReservations: 0, erasedGuests: 0, erasedWaitlistEntries: 0, blocklistEntriesKept: 0, possibleMatchesKept: 0, possibleMatches: [], blockedUntil: null };
  }
  for (;;) {
    try {
      return await inErasureSlot(() => eraseOnce(db, venue, { guestId, principal, unreadContact }, actor, origin));
    } catch (error) {
      if (!(error instanceof LateRowHeld)) throw error;
    }
  }
}

/**
 * The second pass found a reservation or a waitlist entry it had not locked, and another writer holds it. Erasure holds
 * guest rows by then and that writer may be waiting for them (a merge is, so is a seat), so the attempt rolls back whole
 * and the next one locks the row before any guest.
 */
class LateRowHeld extends Error {}

function eraseOnce(
  db: Db,
  venue: typeof venues.$inferSelect,
  target: ErasureTarget,
  actor: string,
  origin: Origin | null,
): Promise<ErasureResult> {
  const venueId = venue.id;
  return db.transaction(async (tx) => {
    // Lock order, shared with the other writers: reservation rows (by id), then their links, then the waitlist
    // entry, then the guests, a merged guest before its root (lockChains). A first pass reads without locks to learn
    // what to lock; the second pass repeats the reads under the guest locks and so also sees what committed in between.
    // It never waits for a reservation or an entry it finds then (LateRowHeld).
    const first = await resolveTargets(tx, venue, target, false);
    await lockReservations(tx, venueId, first.matches.map((m) => m.id));
    const kept = new Set(first.scope.unlinked);
    await deleteLinks(tx, venueId, first.matches.flatMap((m) => (kept.has(m.id) ? [] : [m.id])));
    const early = await deleteWaitlist(tx, venueId, first.scope.entries);
    await lockChains(tx, venueId, first.byGuest);
    const { contactKey, byGuest, matches: held, scope } = await resolveTargets(tx, venue, target, true);
    const unlinked = new Set(scope.unlinked);
    const matches = held.filter((m) => !unlinked.has(m.id));
    const linked = target.principal ? [...new Set(matches.flatMap((m) => (m.guestId ? [m.guestId] : [])))] : [];
    if (linked.length > 0) {
      const unlocked = await tx
        .select()
        .from(guests)
        .where(and(eq(guests.venueId, venueId), anyOf(guests.id, linked)));
      await lockChains(tx, venueId, await withMerged(tx, venueId, unlocked, false));
    }
    const linkedGuests =
      linked.length > 0
        ? await tx
            .select()
            .from(guests)
            .where(and(eq(guests.venueId, venueId), anyOf(guests.id, linked)))
            .for("update")
        : [];
    const family = await withMerged(tx, venueId, linkedGuests);
    const erased = await eraseReservations(tx, venueId, matches, "erasure", origin);

    if (unlinked.size > 0) {
      await tx
        .update(reservations)
        .set({ guestId: null })
        .where(and(eq(reservations.venueId, venueId), anyOf(reservations.id, scope.unlinked)));
    }

    const targets = target.principal ? await unreferenced(tx, venueId, family) : byGuest;
    const targetIds = targets.map((g) => g.id);

    const guestsSealed = await sealGuests(tx, venueId, targets, "erasure");
    if (targetIds.length > 0) {
      await tx.delete(guests).where(and(eq(guests.venueId, venueId), anyOf(guests.id, targetIds)));
      await auditGuests(tx, venueId, targetIds, "erased", actor, scope.possible);
    }
    const mergesSealed = await forgetMergeState(tx, venueId, targetIds, "erasure");

    const late = await deleteWaitlist(tx, venueId, scope.entries, true);
    await forgetLeft(tx, venueId);
    const possible = await stillHeld(tx, venue, scope.possible);
    const blocklistEntriesKept = await countBlocklistEntries(tx, venueId, [
      ...targets.flatMap(guestContactKeys),
      ...(contactKey ? [contactKey] : []),
    ]);
    await appendEvents(tx, venueId, erased.events);
    return {
      erasedReservations: matches.length,
      erasedGuests: targetIds.length,
      erasedWaitlistEntries: early.count + late.count,
      blocklistEntriesKept,
      possibleMatchesKept: possible.length,
      possibleMatches: possible.slice(0, MATCHES_SHOWN),
      blockedUntil: [erased.blockedUntil, guestsSealed, mergesSealed, early.blockedUntil, late.blockedUntil].reduce(
        laterOf,
        null,
      ),
    };
  });
}

type Matched = { id: string; version: number; guestId: string | null };

/**
 * Who and what an erasure covers. With `lock` the guests and the bookings it writes are row-locked (bookings in id
 * order), and a booking another transaction holds throws LateRowHeld; without it the reads take no lock, to learn what
 * the locks must cover.
 */
async function resolveTargets(
  tx: DbTx,
  venue: typeof venues.$inferSelect,
  target: ErasureTarget,
  lock: boolean,
): Promise<{ contactKey: ContactKey | null; byGuest: Guest[]; matches: Matched[]; scope: ErasureScope }> {
  const venueId = venue.id;
  let idQuery = tx
    .select()
    .from(guests)
    .where(and(eq(guests.venueId, venueId), eq(guests.id, target.guestId ?? "")))
    .orderBy(guests.id)
    .$dynamic();
  if (lock) idQuery = idQuery.for("update");
  const byId = target.guestId ? await idQuery : [];
  const left = target.guestId && byId.length === 0 ? await leftByErasure(tx, venueId, target.guestId) : null;
  if (left) return { contactKey: null, byGuest: [], matches: [], scope: { ...NOTHING, possible: left } };
  const contact = target.guestId && byId.length === 0 ? target.guestId : null;
  const { contactKey, unread, ambiguous } = contact
    ? await readGiven(tx, venue, contact)
    : { contactKey: null, unread: target.unreadContact ?? null, ambiguous: false };
  let contactQuery = tx
    .select()
    .from(guests)
    .where(
      and(
        eq(guests.venueId, venueId),
        contactKey?.kind === "email" ? eq(guests.email, contactKey.value) : eq(guests.phone, contactKey?.value ?? ""),
      ),
    )
    .orderBy(guests.id)
    .$dynamic();
  if (lock) contactQuery = contactQuery.for("update");
  const byContact = contactKey ? await contactQuery : [];
  const byGuest = await withMerged(tx, venueId, [...byId, ...byContact], lock);
  const keys = [...byGuest.flatMap(guestContactKeys), ...(contactKey ? [contactKey] : [])].map((k) => k.value);
  const scope = target.principal
    ? NOTHING
    : await scopeOf(tx, venue, { guests: byGuest, keys, unread, ambiguous: ambiguous ? contact : null });

  let matchQuery = tx
    .select({ id: reservations.id, version: reservations.version, guestId: reservations.guestId })
    .from(reservations)
    .where(
      and(
        eq(reservations.venueId, venueId),
        eq(reservations.erased, false),
        target.principal
          ? eq(reservations.ownerPrincipal, target.principal)
          : anyOf(reservations.id, [...scope.bookings, ...scope.unlinked]),
      ),
    )
    .orderBy(reservations.id)
    .$dynamic();
  if (lock) matchQuery = matchQuery.for("update", { noWait: true });
  const matches: Matched[] = await matchQuery.catch((error: unknown) => {
    throw isLockFailure(error) ? new LateRowHeld() : error;
  });
  return { contactKey, byGuest, matches, scope };
}

/** The ids an erasure of this guest record counted and left, or null when none erased it. */
async function leftByErasure(tx: DbTx, venueId: string, guestId: string): Promise<string[] | null> {
  const [entry] = await tx
    .select({ left: guestAudit.leftIds })
    .from(guestAudit)
    .where(and(eq(guestAudit.venueId, venueId), eq(guestAudit.guestId, guestId), eq(guestAudit.action, "erased")))
    .orderBy(desc(guestAudit.id))
    .limit(1);
  return entry ? (entry.left ?? []) : null;
}

/**
 * What the contact an erasure was given names: that contact, read with the venue's country, and the rows nobody could
 * read that hold this text. A phone without its prefix that can also be another person's is `ambiguous` and names nobody:
 * the caller gives it with its prefix. A text longer than a contact can be is only itself.
 */
async function readGiven(
  tx: DbTx,
  venue: typeof venues.$inferSelect,
  contact: string,
): Promise<{ contactKey: ContactKey | null; unread: string | null; ambiguous: boolean }> {
  const settled = normalizeContact(contact, null);
  if (settled) return { contactKey: settled, unread: null, ambiguous: false };
  if (contact.length > MAX_CONTACT_LENGTH) return { contactKey: null, unread: contact, ambiguous: false };
  const contactKey = normalizeContact(contact, venueCountry(venue));
  if (await canBeAnothers(tx, venue, contact, contactKey?.value ?? null)) return { contactKey: null, unread: null, ambiguous: true };
  return { contactKey, unread: contact, ambiguous: false };
}

/** The personal fields of a reservation, sealed whole when erasure or retention blanks it (ADR-0045, decision 6). */
const SEALED_RESERVATION = {
  id: reservations.id,
  guestName: reservations.guestName,
  guestContact: reservations.guestContact,
  contactKey: reservations.contactKey,
  guestId: reservations.guestId,
  guestLocale: reservations.guestLocale,
  consent: reservations.consent,
  consentRecordedAt: reservations.consentRecordedAt,
  rating: reservations.rating,
  ratingRecordedAt: reservations.ratingRecordedAt,
  commentary: reservations.commentary,
  dietary: reservations.dietary,
  reconfirmation: reservations.reconfirmation,
  reconfirmationRecordedAt: reservations.reconfirmationRecordedAt,
  lateMinutes: reservations.lateMinutes,
  lateReportedAt: reservations.lateReportedAt,
  lateAcknowledgedAt: reservations.lateAcknowledgedAt,
};

/**
 * Seals the reservations whole, then blanks them and writes their tombstones, all in the caller's transaction. It
 * returns their `erased` events instead of writing them: the caller appends them as its last statement, so the events
 * lock is held only for that tail (lib/events.ts). The caller holds the rows' locks.
 */
export async function eraseReservations(
  tx: DbTx,
  venueId: string,
  rows: { id: string; version: number }[],
  reason: BlockedReason,
  origin: Origin | null = null,
): Promise<{ events: NewEvent[]; blockedUntil: Date | null }> {
  if (rows.length === 0) return { events: [], blockedUntil: null };
  const current = await tx
    .select(SEALED_RESERVATION)
    .from(reservations)
    .where(and(eq(reservations.venueId, venueId), anyOf(reservations.id, rows.map((m) => m.id))));
  const blockedUntil = await seal(
    tx,
    { venueId, subjectKind: "reservation", reason },
    current.map(({ id, ...values }) => ({ subjectId: id, values })),
  );
  await deleteLinks(tx, venueId, rows.map((m) => m.id));
  // Nothing to seal: a waiting mail holds no address (ADR-0060). After this no attempt finds it, so it never leaves.
  await tx
    .delete(emailOutbox)
    .where(and(eq(emailOutbox.venueId, venueId), anyOf(emailOutbox.reservationId, rows.map((m) => m.id))));
  const erased: NewEvent[] = [];
  for (const m of rows) {
    const hash = await sha256Hex(m.id);
    await tx
      .update(reservations)
      .set({
        guestName: "",
        guestContact: "",
        contactKey: null,
        guestId: null,
        guestLocale: null,
        ...consentColumns("unknown"),
        ...ratingColumns(null),
        commentary: "",
        dietary: null,
        ...reconfirmationColumns("none"),
        ...NO_LATE_NOTICE,
        erased: true,
      })
      .where(and(eq(reservations.venueId, venueId), eq(reservations.id, m.id)));
    // A cancel already wrote this reservation's tombstone, with the same hash.
    await tx.insert(tombstones).values({ reservationId: m.id, venueId, hash }).onConflictDoNothing();
    erased.push({ type: "erased", reservationId: m.id, version: m.version, tombstoneHash: hash, origin });
  }
  return { events: erased, blockedUntil };
}

/** Seals the email, phone and name of guest records that erasure deletes or retention clears. */
export function sealGuests(
  tx: DbTx,
  venueId: string,
  rows: Pick<Guest, "id" | "email" | "phone" | "name">[],
  reason: BlockedReason,
): Promise<Date | null> {
  return seal(
    tx,
    { venueId, subjectKind: "guest", reason },
    rows.map((g) => ({ subjectId: g.id, values: { email: g.email, phone: g.phone, name: g.name } })),
  );
}

/** The personal fields of a waitlist entry, sealed when erasure or retention deletes it (C78). */
export const SEALED_WAITLIST = {
  id: waitlist.id,
  guestName: waitlist.guestName,
  guestContact: waitlist.guestContact,
  contactKey: waitlist.contactKey,
  consentAt: waitlist.consentAt,
};

export function sealWaitlist(
  tx: DbTx,
  venueId: string,
  rows: { id: string; guestName: string; guestContact: string; contactKey: string | null; consentAt: Date | null }[],
  reason: BlockedReason,
): Promise<Date | null> {
  return seal(
    tx,
    { venueId, subjectKind: "waitlist", reason },
    rows.map(({ id, ...values }) => ({ subjectId: id, values })),
  );
}

type Guest = typeof guests.$inferSelect;

async function unreferenced(tx: DbTx, venueId: string, family: Guest[]): Promise<Guest[]> {
  if (family.length === 0) return [];
  const byId = new Map(family.map((g) => [g.id, g]));
  const top = (g: Guest): string => {
    let cur = g;
    for (let next = cur.mergedInto ? byId.get(cur.mergedInto) : undefined; next; ) {
      cur = next;
      next = cur.mergedInto ? byId.get(cur.mergedInto) : undefined;
    }
    return cur.id;
  };
  const stillUsed = await tx
    .selectDistinct({ guestId: reservations.guestId })
    .from(reservations)
    .where(
      and(
        eq(reservations.venueId, venueId),
        eq(reservations.erased, false),
        anyOf(reservations.guestId, [...byId.keys()]),
      ),
    );
  const kept = new Set(stillUsed.flatMap((r) => (r.guestId ? [top(byId.get(r.guestId) as Guest)] : [])));
  return family.filter((g) => !kept.has(top(g)));
}

async function deleteWaitlist(
  tx: DbTx,
  venueId: string,
  ids: string[],
  late = false,
): Promise<{ count: number; blockedUntil: Date | null }> {
  if (ids.length === 0) return { count: 0, blockedUntil: null };
  // Lock the entries before deleting them, the order a seat or a cancel of an entry takes. A late pass holds guests
  // already, so it never waits for an entry (LateRowHeld).
  const locked = await tx
    .select(SEALED_WAITLIST)
    .from(waitlist)
    .where(and(eq(waitlist.venueId, venueId), anyOf(waitlist.id, ids)))
    .orderBy(waitlist.id)
    .for("update", late ? { noWait: true } : undefined)
    .catch((error: unknown) => {
      throw late && isLockFailure(error) ? new LateRowHeld() : error;
    });
  const blockedUntil = await sealWaitlist(tx, venueId, locked, "erasure");
  await tx.delete(waitlist).where(and(eq(waitlist.venueId, venueId), anyOf(waitlist.id, ids)));
  return { count: locked.length, blockedUntil };
}
