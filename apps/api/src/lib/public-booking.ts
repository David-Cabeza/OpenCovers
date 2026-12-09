import { and, eq } from "drizzle-orm";
import { reservations, services, venueOnlineBooking, venues } from "../db/schema";
import { isCommentary } from "./commentary";
import { normalizeContact, venueCountry } from "./contact";
import { findKey } from "./idempotency";
import { effectiveLogoUrl, guestLogo } from "./logo";
import { effectivePublicZones, getOnlineBooking, LOCALE_CODES, type OnlineBooking, type Theme } from "./online-booking";
import { isSolution, parseChallenge, type FormChallenge } from "./public-challenge";
import { applyChannel, type OnlineRules } from "./reservations";
import { linkExpiry } from "./self-service";
import { formatTime, isCalendarDate, nightOf } from "./time";
import type { Db } from "./venue";

// The guest-facing channel of ADR-0017. Nothing here returns an id, a table, a zone or attribution.

const BOOKING_KEY = /^pk_[A-Za-z0-9_-]{22}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
// A create takes `zone` (C66), checked against the venue's effective public zones by the handler. A guest modify never does.
const REFUSED_FIELDS = ["tables", "rating", "reconfirmation", "lateMinutes", "dietary"] as const;
const MODIFY_REFUSED_FIELDS = ["date", "time", "zone", ...REFUSED_FIELDS] as const;

type VenueRow = typeof venues.$inferSelect;

export interface PublicVenue {
  venue: VenueRow;
  settings: Pick<
    OnlineBooking,
    | "allowedOrigins"
    | "services"
    | "weekdays"
    | "minPartySize"
    | "maxPartySize"
    | "leadTimeMinutes"
    | "maxAdvanceDays"
    | "selfServiceCutoffMinutes"
    | "maxOpenBookingsPerContact"
    | "confirmationMode"
    | "askConsent"
    | "locale"
    | "theme"
    | "privacyNoticeUrl"
    | "controllerName"
    | "controllerContact"
    | "publicZones"
    | "showServiceNames"
    | "waitlistEnabled"
  >;
}

export interface PublicCreate {
  date: string;
  time: string;
  partySize: number;
  name: string;
  contact: string;
  consent: "unknown" | "granted";
  commentary: string;
  /** As sent, a string. Not yet checked against the venue's effective public zones. */
  zone?: string;
  /** ADR-0024: one of the seven lower-case codes, or absent. */
  locale?: string;
  challenge: FormChallenge;
  solution: string;
}

/** A public write that may be a repeat: its `Idempotency-Key` header and the kind of key it stores. */
export type PublicRepeat = { key: string | undefined; kind: string };

/**
 * The venue a booking key names, or null for an unknown, malformed or disabled key, all alike. A venue that does not
 * accept bookings reads as a disabled key (C108), except to a repeat of a write that succeeded, which answers still.
 */
export async function resolveBookingKey(db: Db, bookingKey: string, repeat?: PublicRepeat): Promise<PublicVenue | null> {
  if (!BOOKING_KEY.test(bookingKey)) return null;
  const row = (
    await db
      .select({ venue: venues, settings: venueOnlineBooking })
      .from(venueOnlineBooking)
      .innerJoin(venues, eq(venues.id, venueOnlineBooking.venueId))
      .where(and(eq(venueOnlineBooking.bookingKey, bookingKey), eq(venueOnlineBooking.enabled, true)))
      .limit(1)
  )[0];
  if (!row) return null;
  if (!row.venue.enabled && !(repeat && (await isRepeat(db, row.venue.id, repeat)))) return null;
  return { venue: row.venue, settings: { ...row.settings, theme: row.settings.theme as Theme } };
}

async function isRepeat(db: Db, venueId: string, { key, kind }: PublicRepeat) {
  return isPublicIdempotencyKey(key) && (await findKey(db, venueId, storedKey(key)))?.kind === kind;
}

/** The venue a self-service link names, with its online settings whether online booking is on or off. */
export async function publicVenueOf(db: Db, venueId: string): Promise<PublicVenue | null> {
  const venue = (await db.select().from(venues).where(eq(venues.id, venueId)).limit(1))[0];
  const settings = await getOnlineBooking(db, venueId);
  return venue && settings ? { venue, settings } : null;
}

export function rulesOf(settings: PublicVenue["settings"]): OnlineRules {
  return {
    services: settings.services,
    weekdays: settings.weekdays,
    minPartySize: settings.minPartySize,
    maxPartySize: settings.maxPartySize,
    leadTimeMinutes: settings.leadTimeMinutes,
    maxAdvanceDays: settings.maxAdvanceDays,
    maxOpenBookingsPerContact: settings.maxOpenBookingsPerContact,
  };
}

/** The public profile's address as one line (C64), or null while the profile is off or holds no street. */
export function publicAddress(venue: VenueRow): string | null {
  const street = venue.publicStreet?.trim();
  if (!venue.publicProfileEnabled || !street) return null;
  const city = [venue.publicPostalCode?.trim(), venue.publicLocality?.trim()].filter(Boolean).join(" ");
  return city ? `${street}, ${city}` : street;
}

/** `theme.logoUrl` holds the effective logo (C121), so the widget shows an upload with no change of its own. */
export async function venueView(db: Db, { venue, settings }: PublicVenue) {
  const { logoUrl: _stored, ...theme } = settings.theme;
  const logoUrl = effectiveLogoUrl(settings.theme, await guestLogo(db, venue.id));
  return {
    name: venue.name,
    locale: settings.locale,
    theme: logoUrl ? { ...theme, logoUrl } : theme,
    phone: venue.publicPhone,
    address: publicAddress(venue),
  };
}

/**
 * Who is the controller of the guest's data and how to reach them (C110): what the venue wrote for online booking,
 * else its name and what the public answers already show. Never the notice address or an account's email.
 */
function controllerOf({ venue, settings }: PublicVenue) {
  return {
    name: settings.controllerName ?? venue.name,
    contact: settings.controllerContact ?? publicAddress(venue) ?? venue.publicPhone,
  };
}

/**
 * `linkResend` is whether the venue can mail a guest a link now (C51). The waitlist is open on top of that only
 * while its own setting is on (C68), since the join mails the leave link.
 */
export async function publicConfig(db: Db, target: PublicVenue, challenge: FormChallenge, linkResend: boolean) {
  const { venue, settings } = target;
  const online = applyChannel(
    venue,
    await db.select().from(services).where(eq(services.venueId, venue.id)),
    { kind: "public", rules: rulesOf(settings) },
  );
  const weekdays = [...new Set(online.serviceRows.flatMap((s) => s.days))].sort((a, b) => a - b);
  return {
    venue: await venueView(db, target),
    minPartySize: settings.minPartySize,
    maxPartySize: settings.maxPartySize,
    weekdays,
    leadTimeMinutes: online.venue.leadTimeMinutes,
    maxAdvanceDays: online.venue.maxAdvanceDays,
    currentNight: nightOf(new Date(), venue.dayChangeTime, venue.timezone),
    askConsent: settings.askConsent,
    confirmationMode: settings.confirmationMode,
    challenge,
    captcha: null,
    linkResend,
    privacyNoticeUrl: settings.privacyNoticeUrl,
    controller: controllerOf(target),
    zones: await effectivePublicZones(db, venue.id, settings.publicZones),
    waitlistEnabled: linkResend && settings.waitlistEnabled,
  };
}

export function isPublicIdempotencyKey(value: string | undefined): value is string {
  return value !== undefined && UUID.test(value);
}

/**
 * Public keys live apart from staff keys, so a public request can replay only a public request. A staff write whose key
 * starts with this prefix is refused, so the namespace holds only guest writes.
 */
export const PUBLIC_KEY_PREFIX = "public:";
export const storedKey = (key: string) => `${PUBLIC_KEY_PREFIX}${key.toLowerCase()}`;

export const isDate = isCalendarDate;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Parses a public create body against the venue. Returns null for anything the contract answers with
 * `invalid_request`, the honeypot included, so every refusal looks the same.
 */
export function parsePublicCreate(body: unknown, target: PublicVenue): PublicCreate | null {
  if (!isObject(body) || !isObject(body.guest)) return null;
  if (REFUSED_FIELDS.some((field) => body[field] !== undefined)) return null;
  if (body.zone !== undefined && typeof body.zone !== "string") return null;
  if (body.locale !== undefined && (typeof body.locale !== "string" || !LOCALE_CODES.includes(body.locale))) {
    return null;
  }
  if (body.honeypot !== undefined && body.honeypot !== "") return null;
  if (!isDate(body.date) || typeof body.time !== "string" || !TIME.test(body.time)) return null;
  if (typeof body.partySize !== "number" || !Number.isInteger(body.partySize) || body.partySize < 1) return null;
  const { name, contact, consent } = body.guest;
  if (typeof name !== "string" || name.trim().length < 1 || name.trim().length > 100) return null;
  if (typeof contact !== "string" || contact.length > 254) return null;
  if (!normalizeContact(contact, venueCountry(target.venue))) return null;
  if (consent !== undefined && consent !== "unknown" && consent !== "granted") return null;
  if (body.commentary !== undefined && !isCommentary(body.commentary)) return null;
  const challenge = parseChallenge(body.challenge);
  if (!challenge || !isSolution(body.solution)) return null;
  return {
    date: body.date,
    time: body.time,
    partySize: body.partySize,
    name: name.trim(),
    contact: contact.trim(),
    consent: target.settings.askConsent && consent === "granted" ? "granted" : "unknown",
    commentary: (body.commentary as string | undefined) ?? "",
    ...(body.zone !== undefined ? { zone: body.zone as string } : {}),
    ...(body.locale !== undefined ? { locale: body.locale as string } : {}),
    challenge,
    solution: body.solution,
  };
}

export interface SelfServiceModify {
  version: number;
  partySize?: number;
  commentary?: string;
  consent?: "unknown" | "granted";
}

/** Parses a guest modify body. Returns null for anything the contract answers with `invalid_request`, `denied` included. */
export function parseSelfServiceModify(body: unknown): SelfServiceModify | null {
  if (!isObject(body)) return null;
  if (MODIFY_REFUSED_FIELDS.some((field) => body[field] !== undefined)) return null;
  const { version, partySize, commentary, guest } = body;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) return null;
  if (partySize === undefined && commentary === undefined && guest === undefined) return null;
  if (partySize !== undefined && (typeof partySize !== "number" || !Number.isInteger(partySize) || partySize < 1)) {
    return null;
  }
  if (commentary !== undefined && !isCommentary(commentary)) return null;
  if (guest !== undefined && (!isObject(guest) || Object.keys(guest).some((k) => k !== "consent"))) return null;
  const consent = isObject(guest) ? guest.consent : undefined;
  if (consent !== undefined && consent !== "unknown" && consent !== "granted") return null;
  return {
    version,
    partySize: partySize as number | undefined,
    commentary: commentary as string | undefined,
    consent,
  };
}

export function maskContact(contact: string): string {
  const at = contact.lastIndexOf("@");
  if (at > 0) return `${contact[0]}***${contact.slice(at)}`;
  const digits = contact.replace(/\D/g, "");
  return `***${digits.slice(-2)}`;
}

/** The guest view of one booking (`PublicReservation`). */
export async function guestView(db: Db, target: PublicVenue, reservationId: string) {
  const row = (
    await db
      .select()
      .from(reservations)
      .where(and(eq(reservations.id, reservationId), eq(reservations.venueId, target.venue.id)))
      .limit(1)
  )[0];
  if (!row) return null;
  return {
    venue: await venueView(db, target),
    date: row.date,
    time: formatTime(row.startsAt, target.venue.timezone),
    partySize: row.partySize,
    maxPartySize: target.settings.maxPartySize,
    status: row.status,
    version: row.version,
    guest: { name: row.guestName, contact: maskContact(row.guestContact.trim().toLowerCase()) },
    commentary: row.commentary,
    consent: row.consent,
    changeableUntil: new Date(row.startsAt.getTime() - target.settings.selfServiceCutoffMinutes * 60_000).toISOString(),
    linkExpiresAt: linkExpiry(row.endsAt).toISOString(),
  };
}
