import type { Dietary, DietaryInput } from "@/lib/dietary";
import type { OnlineBooking, OnlineBookingSaved, OnlineBookingUpdate, VenueLogo } from "@/lib/online-booking";
import type { PublicProfile } from "@/lib/public-profile";
import type { ReservationTraceDto } from "@/lib/reservation-trace";

export type Role ="read" | "write" | "admin";

export interface Venue {
  id: string;
  name: string;
  timezone: string;
  enabled: boolean;
  role: Role;
}

export interface Member {
  userId: string;
  name: string;
  email: string;
  role: Role;
}

export type AuditAction =
  | "venue_exported"
  | "password_reset"
  | "invited"
  | "invite_revoked"
  | "redeemed"
  | "member_removed"
  | "role_changed"
  | "creator_transferred"
  | "guest_blocked"
  | "guest_unblocked"
  | "retention_changed";

export interface AuditEntry {
  id: string;
  action: AuditAction;
  actorUserId: string | null;
  targetUserId: string | null;
  invitationId: string | null;
  role: string | null;
  blocklistEntryId: string | null;
  /** Set on `retention_changed` only (C111). An older instance sends neither. */
  retentionDaysFrom?: number | null;
  retentionDaysTo?: number | null;
  occurredAt: string;
}

export interface AuditPage {
  entries: AuditEntry[];
  nextCursor: string | null;
}

export interface RemovedMember {
  member: { userId: string; role: Role };
  revoked: { keys: number; sessions: number; webhooksFlagged: number; invitations: number };
}

export type InvitationStatus = "pending" | "redeemed" | "revoked" | "expired";

export interface Invitation {
  id: string;
  role: Role;
  email: string | null;
  status: InvitationStatus;
  createdAt: string;
  expiresAt: string;
  redeemedAt: string | null;
  revokedAt: string | null;
}

export interface InvitationCreated extends Invitation {
  token: string;
}

export interface Table {
  id: string;
  name: string;
  seats: number;
  zone: string;
  shape: string;
  posX: number;
  posY: number;
  rotation: number;
}

export interface Service {
  name: string;
  openStart: string;
  openEnd: string;
  /** ISO weekdays the service opens on, 1 Monday to 7 Sunday. */
  days: number[];
  /** Absent when the service has no limit of its own. */
  minPartySize?: number;
  maxPartySize?: number;
}

export type MailSender = "venue" | "instance" | "none";

/** What a venue chose for guest email (C115). `default` sends once an admin confirmed the sender and identity. */
export type EmailChoice = "on" | "off" | "default";
export type EmailDefaultMissing = "sender" | "controllerName" | "controllerContact" | "privacyNoticeUrl" | "confirmation";

export interface VenueConfig {
  enabled: boolean;
  noticeAddress: string;
  /** Whether guest email is sent now: the effective value of `notificationsChoice` (C115). */
  notificationsEnabled: boolean;
  /** What the venue chose. Only an instance with `capabilities.defaultsGuestEmail` sends it. */
  notificationsChoice?: EmailChoice;
  /** Read only. Where the venue stands on sending guest email by default (C115). */
  emailDefault?: {
    ready: boolean;
    missing: EmailDefaultMissing[];
    confirmedAt: string | null;
    digest: string;
  };
  resendConfigured: boolean;
  /** Read only: whose Resend account this venue's mail leaves through, or `none` (C112). */
  mailSender?: MailSender;
  fromEmail: string;
  slotIntervalMinutes: number;
  leadTimeMinutes: number;
  lastSeatingOffsetMinutes: number;
  overbookingCeiling: number;
  maxAdvanceDays: number | null;
  maxActivePerGuestPerDay: number | null;
  blockedDates: { from: string; to: string }[];
  /** How long a booking holds its tables, by party size. Absent when the venue has none. */
  turnTimes?: { upTo: number; minutes: number }[];
  /** `HH:MM`. A time before it belongs to the night before (C100). */
  dayChangeTime?: string;
  /** Days the venue keeps guest data (C111). A stored value can be outside the range a save accepts. */
  retentionDays?: number;
  /** Years erased data stays sealed before it is destroyed, 1 to 6 (C133). Only an engine with `acceptsBlockingYears` sends it. */
  blockingYears?: number;
  /** Read only. Anything but `true` means the instance does not take `dietary` (C82). */
  dietaryEnabled?: boolean;
  /** Read only. `true` means stored values exist that no answer returns. `false` or absent says nothing (C82). */
  dietaryValuesHidden?: boolean;
  /** Read only. What the instance says it holds to (C97). An older one sends nothing. */
  capabilities?: {
    /** `enabled: false` refuses new bookings from keys and guests (C108). */
    enforcesEnabled?: boolean;
    /** Online booking needs a privacy notice, and the settings take the controller fields (C109, C110). */
    enforcesPrivacyNotice?: boolean;
    /** The config reads `mailSender` (C112). */
    reportsMailSender?: boolean;
    /** The config reads and writes `retentionDays` (C111). */
    acceptsRetentionDays?: boolean;
    /** The config reads and writes `blockingYears` (C133). An older engine drops it from a save. */
    acceptsBlockingYears?: boolean;
    /** The config reads and writes `notificationsChoice` and reads `emailDefault` (C115). */
    defaultsGuestEmail?: boolean;
  };
}

/** Advice a config save answers with. It never stops the save (C99). */
export type ConfigWarning =
  | { code: "day_change_inside_service"; services: string[] }
  | { code: "nights_moved"; count: number };

export interface ApiKey {
  principal: string;
  role: Role;
  hash: string;
}

export interface WaitlistEntry {
  id: string;
  venueId: string;
  partySize: number;
  zone: string;
  guestName: string;
  guestContact: string;
  status: string;
  reservationId: string | null;
  createdAt: string;
  /** The date a guest asked for through the public waitlist, or null for the same-day queue (ADR-0021). */
  date?: string | null;
  /** The guest's time window as `HH:MM`, or null. */
  windowStart?: string | null;
  windowEnd?: string | null;
  source?: "staff" | "widget";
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
  overdueMinutes?: number | null;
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

export interface FloorItem {
  id: string;
  venueId: string;
  type: string;
  label: string;
  posX: number;
  posY: number;
  width: number;
  height: number;
  rotation: number;
}

export type Consent = "unknown" | "granted" | "denied";

export type Reconfirmation = "none" | "requested" | "confirmed" | "declined" | "no_answer";

export const COMMENTARY_MAX = 500;

export interface Reservation {
  id: string;
  venueId: string;
  date: string;
  /** The night of its start (C100). The API sends it on every staff answer. */
  serviceDate?: string;
  time: string;
  service: string;
  partySize: number;
  status: string;
  version: number;
  bookedVia: string;
  guest: {
    /** The engine's guest record, when the contact linked one. */
    guestId?: string;
    name?: string;
    contact?: string;
    consent?: Consent;
  };
  rating?: number | null;
  commentary?: string;
  /** Only from the reservation itself, the agenda and the answers of writes. Absent when nothing was recorded. */
  dietary?: Dietary;
  reconfirmation?: Reconfirmation;
  reconfirmationRecordedAt?: string | null;
  zone?: string;
  tables?: string[];
  /** Minutes (1 to 30) the guest said they are late, from the start. Null or absent without a notice, and once the booking leaves `booked` (ADR-0043). */
  lateMinutes?: number | null;
  lateReportedAt?: string | null;
  /** Set when a staff session marked the notice as seen. A new notice clears it. */
  lateAcknowledgedAt?: string | null;
  /** C159. Whole minutes past the planned end of a party still at its table. Null in every other case. */
  overdueMinutes?: number | null;
  /** C158. The status that undoing the last change gives back. Null when there is nothing to undo, as for a walk-in that sat down. */
  undoTo?: "booked" | "seated" | null;
}

export interface AvailabilitySlot {
  /** The date to send with `time`: for a time after midnight, the day after the date asked about. */
  date: string;
  time: string;
  available: boolean;
  type: string;
}

export type Availability = Record<string, AvailabilitySlot[]>;

export interface ExplainReason {
  code: string;
  /** English server text that may change; shown only for a code this app has no message for. */
  message: string;
  details: Record<string, unknown>;
}

export interface ExplainResponse {
  date: string;
  time: string;
  partySize: number;
  zone?: string;
  available: boolean;
  reasons: ExplainReason[];
  /** Up to 3 free times on the same date, nearest first. */
  nearest: string[];
}

export interface CreateReservationBody {
  date: string;
  time: string;
  partySize: number;
  /** Omitted: the server assigns the tables. */
  tables?: string[];
  guest?: {
    name?: string;
    contact?: string;
  };
  commentary?: string;
  dietary?: DietaryInput;
}

/** Asks an availability read for moving a booking: it stops counting against itself (C92). */
export interface MoveRead {
  reservationId: string;
  /** Left out, the booking's own zone. Empty, no zone. */
  zone?: string;
}

function moveQuery(move?: MoveRead): string {
  if (!move) return "";
  const query = new URLSearchParams({ reservationId: move.reservationId });
  if (move.zone !== undefined) query.set("zone", move.zone);
  return `&${query}`;
}

export interface GuestSummary {
  id: string;
  /** Empty when no booking gave one. */
  name: string;
  email: string | null;
  phone: string | null;
  /** Never later than now. A new booking moves it, so it is not the last time they came. */
  lastVisitAt: string;
}

export interface GuestDetail extends GuestSummary {
  /** Every booking the record holds, cancelled and future ones included. */
  visitCount: number;
  firstVisitAt: string | null;
  /** By start time, oldest first. */
  reservations: { id: string; status: string }[];
  mergedGuests: Pick<GuestSummary, "id" | "name" | "email" | "phone">[];
}

export interface GuestPage {
  guests: GuestSummary[];
  nextCursor: string | null;
}

export class ApiError extends Error {
  constructor(
    public code: string,
    public status: number,
    /** Which cap of the demo sandbox a `demo_limit_reached` is about. */
    public kind?: string,
    /** The fields a refused body was refused for, by path. Empty when the answer names none. */
    public fields: string[] = [],
  ) {
    super(code);
  }
}

/** A read with no answer after this long has failed. Without a limit a hung one never fails, and old data looks current. */
export const READ_TIMEOUT_MS = 15_000;

async function request<T>(path: string, init?: RequestInit): Promise<T> { // i18n-ok
  // Reads only: giving up on a write would not undo it.
  if (init?.method) return send<T>(path, init); // i18n-ok
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(new DOMException("Read timed out", "TimeoutError")), READ_TIMEOUT_MS); // i18n-ok
  try {
    return await send<T>(path, { ...init, signal: abort.signal }); // i18n-ok
  } finally {
    clearTimeout(timer);
  }
}

async function send<T>(path: string, init: RequestInit): Promise<T> { // i18n-ok
  const res = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });

  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      code?: string;
      kind?: string;
      details?: { fields?: { path: string }[] };
    } | null;
    throw new ApiError(body?.code ?? "error", res.status, body?.kind, body?.details?.fields?.map((f) => f.path));
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  listVenues: () => request<{ venues: Venue[] }>("/v1/venues"),

  createVenue: (body: { name: string; timezone?: string }) =>
    request<{ venue: { id: string; name: string } }>("/v1/venues", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  listTables: (venueId: string) =>
    request<{ tables: Table[] }>(`/v1/venues/${venueId}/tables`),

  /** By `night`, a `time` before the venue's day change is read on the calendar day after it (C101). */
  getFloorPlan: (venueId: string, by: "night" | "date", day: string, time: string) =>
    request<{ tables: FloorTable[] }>(`/v1/venues/${venueId}/floor?${by}=${day}&time=${time}`),

  getPacing: (venueId: string, date: string) =>
    request<{ pacing: PacingService[] }>(
      `/v1/venues/${venueId}/pacing?date=${date}`,
    ),

  /** Which tables are taken at the hour of a booking, or now. */
  floorAt: (venueId: string, at?: { date: string; time: string }) =>
    request<{ tables: FloorTable[] }>(`/v1/venues/${venueId}/floor${at ? `?date=${at.date}&time=${at.time}` : ""}`),

  upsertTable: (venueId: string, body: { id: string; name: string; seats: number; zone?: string; shape?: string; createOnly?: boolean }) =>
    request<{ tables: Table[] }>(`/v1/venues/${venueId}/tables`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  deleteTable: (venueId: string, tableId: string) =>
    request<{ tables: Table[] }>(
      `/v1/venues/${venueId}/tables/${encodeURIComponent(tableId)}`,
      { method: "DELETE" },
    ),

  updateTableLayout: (
    venueId: string,
    tableId: string,
    body: { x?: number; y?: number; rotation?: number },
  ) =>
    request<{ tables: Table[] }>(
      `/v1/venues/${venueId}/tables/${encodeURIComponent(tableId)}`,
      { method: "PATCH", body: JSON.stringify(body) },
    ),

  listFloorItems: (venueId: string) =>
    request<{ items: FloorItem[] }>(`/v1/venues/${venueId}/floor-items`),

  addFloorItem: (
    venueId: string,
    body: { type: string; label?: string; width?: number; height?: number; posX?: number; posY?: number },
  ) =>
    request<{ items: FloorItem[] }>(`/v1/venues/${venueId}/floor-items`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  deleteFloorItem: (venueId: string, itemId: string) =>
    request<{ items: FloorItem[] }>(
      `/v1/venues/${venueId}/floor-items/${encodeURIComponent(itemId)}`,
      { method: "DELETE" },
    ),

  updateFloorItemLayout: (
    venueId: string,
    itemId: string,
    body: { x?: number; y?: number; rotation?: number; width?: number; height?: number },
  ) =>
    request<{ items: FloorItem[] }>(
      `/v1/venues/${venueId}/floor-items/${encodeURIComponent(itemId)}`,
      { method: "PATCH", body: JSON.stringify(body) },
    ),

  listServices: (venueId: string) =>
    request<{ services: Service[] }>(`/v1/venues/${venueId}/services`),

  upsertService: (
    venueId: string,
    body: { name: string; openStart: string; openEnd: string; days?: number[]; createOnly?: boolean },
  ) =>
    request<{ services: Service[] }>(`/v1/venues/${venueId}/services`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  deleteService: (venueId: string, name: string) =>
    request<{ services: Service[] }>(
      `/v1/venues/${venueId}/services/${encodeURIComponent(name)}`,
      { method: "DELETE" },
    ),

  getConfig: (venueId: string) =>
    request<VenueConfig>(`/v1/venues/${venueId}/config`),

  setConfig: (
    venueId: string,
    body: {
      enabled?: boolean;
      noticeAddress?: string;
      notificationsEnabled?: boolean;
      notificationsChoice?: EmailChoice;
      resendApiKey?: string;
      fromEmail?: string;
      slotIntervalMinutes?: number;
      leadTimeMinutes?: number;
      lastSeatingOffsetMinutes?: number;
      overbookingCeiling?: number;
      maxAdvanceDays?: number | null;
      maxActivePerGuestPerDay?: number | null;
      blockedDates?: { from: string; to: string }[];
      dayChangeTime?: string;
      retentionDays?: number;
      blockingYears?: number;
    },
  ) =>
    request<VenueConfig & { warnings?: ConfigWarning[] }>(`/v1/venues/${venueId}/config`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),

  /** Admin staff session only. 409 `email_identity_changed` means the digest is old: read the config again (C115). */
  confirmEmailIdentity: (venueId: string, digest: string) =>
    request<VenueConfig>(`/v1/venues/${venueId}/config/email-identity`, {
      method: "POST",
      body: JSON.stringify({ digest }),
    }),

  getPublicProfile: (venueId: string) =>
    request<PublicProfile>(`/v1/venues/${venueId}/public-profile`),

  setPublicProfile: (venueId: string, body: Partial<PublicProfile>) =>
    request<PublicProfile>(`/v1/venues/${venueId}/public-profile`, {
      method: "PUT",
      headers: { "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify(body),
    }),

  getOnlineBooking: (venueId: string) =>
    request<OnlineBooking>(`/v1/venues/${venueId}/online-booking`),

  setOnlineBooking: (venueId: string, body: OnlineBookingUpdate) =>
    request<OnlineBookingSaved>(`/v1/venues/${venueId}/online-booking`, {
      method: "PUT",
      headers: { "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify(body),
    }),

  /** The body is the image itself, sent with its own type, never JSON (C117). */
  uploadLogo: (venueId: string, file: File) =>
    request<{ logo: VenueLogo }>(`/v1/venues/${venueId}/online-booking/logo`, {
      method: "PUT",
      headers: { "Content-Type": file.type, "Idempotency-Key": crypto.randomUUID() },
      body: file,
    }),

  deleteLogo: (venueId: string) =>
    request<{ logo: null; version: number }>(`/v1/venues/${venueId}/online-booking/logo`, {
      method: "DELETE",
      headers: { "Idempotency-Key": crypto.randomUUID() },
    }),

  rotateBookingKey: (venueId: string) =>
    request<OnlineBooking>(`/v1/venues/${venueId}/online-booking/rotate-key`, {
      method: "POST",
    }),

  listVenueKeys: (venueId: string) =>
    request<{ keys: ApiKey[] }>(`/v1/venues/${venueId}/keys`),

  createVenueKey: (
    venueId: string,
    body: { key: string; principal: string; role: "read" | "write" },
  ) =>
    request<{ keys: ApiKey[] }>(`/v1/venues/${venueId}/keys`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  revokeVenueKey: (venueId: string, hash: string) =>
    request<{ keys: ApiKey[] }>(`/v1/venues/${venueId}/keys`, {
      method: "DELETE",
      body: JSON.stringify({ hash }),
    }),

  listMembers: (venueId: string) =>
    request<{ members: Member[] }>(`/v1/venues/${venueId}/members`),

  removeMember: (venueId: string, userId: string) =>
    request<RemovedMember>(
      `/v1/venues/${venueId}/members/${encodeURIComponent(userId)}`,
      { method: "DELETE" },
    ),

  changeMemberRole: (venueId: string, userId: string, role: Role) =>
    request<{ member: { userId: string; role: Role } }>(
      `/v1/venues/${venueId}/members/${encodeURIComponent(userId)}`,
      { method: "PATCH", body: JSON.stringify({ role }) },
    ),

  getAccount: () => request<{ account: { userId: string; isCreator: boolean } }>("/v1/account"),

  transferCreator: (userId: string) =>
    request<{ creator: { userId: string } }>("/v1/account/transfer-creator", {
      method: "POST",
      body: JSON.stringify({ userId }),
    }),

  listAudit: (venueId: string, cursor?: string | null) => {
    const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    return request<AuditPage>(`/v1/venues/${venueId}/audit${qs}`);
  },

  listInvitations: (venueId: string) =>
    request<{ invitations: Invitation[] }>(`/v1/venues/${venueId}/invitations`),

  createInvitation: (
    venueId: string,
    body: { role: Role; email?: string; expiresInHours?: number },
  ) =>
    request<{ invitation: InvitationCreated }>(`/v1/venues/${venueId}/invitations`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  revokeInvitation: (venueId: string, invitationId: string) =>
    request<{ invitation: Invitation }>(
      `/v1/venues/${venueId}/invitations/${encodeURIComponent(invitationId)}`,
      { method: "DELETE" },
    ),

  redeemInvitation: (token: string) =>
    request<{ membership: { venueId: string; role: Role } }>("/v1/invitations/redeem", {
      method: "POST",
      body: JSON.stringify({ token }),
    }),

  /** Whether an invitation link still works. It names no venue or role, and spends no invitation. */
  checkInvitation: (token: string) =>
    request<{ valid: boolean }>("/v1/invitations/check", {
      method: "POST",
      body: JSON.stringify({ token }),
    }),

  agenda: (venueId: string, night: string) =>
    request<{ reservations: Reservation[] }>(`/v1/venues/${venueId}/agenda?night=${night}`),

  /** What happened to the venue's bookings after `cursor`, oldest first. Without one, from the start of the feed. */
  listEvents: (venueId: string, cursor: string | null, limit: number) => {
    const query = new URLSearchParams({ limit: String(limit), ...(cursor === null ? {} : { cursor }) });
    return request<{ events: unknown[]; nextCursor: string }>(`/v1/venues/${venueId}/events?${query}`);
  },

  /** The reservations of the nights from `nightStart`, included, to `nightEnd`, excluded (C101). */
  searchReservations: (venueId: string, nightStart: string, nightEnd: string, statuses: string[] = []) => {
    const query = new URLSearchParams({ nightStart, nightEnd });
    for (const status of statuses) query.append("status", status);
    return request<{ reservations: Reservation[] }>(`/v1/venues/${venueId}/reservations/search?${query}`);
  },

  getReservation: (venueId: string, id: string) =>
    request<Reservation>(`/v1/venues/${venueId}/reservations/${id}`),

  /** `name` matches the beginning of a name, `contact` a whole email or phone. */
  listGuests: (venueId: string, filter: { name?: string; contact?: string; cursor?: string | null }) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(filter)) if (value) query.set(key, value);
    const qs = query.toString();
    return request<GuestPage>(`/v1/venues/${venueId}/guests${qs ? `?${qs}` : ""}`);
  },

  guest: (venueId: string, guestId: string) =>
    request<GuestDetail>(`/v1/venues/${venueId}/guests/${guestId}`),

  /** Admin only. Answers the guest that stays. The same key and pair applies the merge once. */
  mergeGuest: (venueId: string, sourceId: string, intoGuestId: string, idempotencyKey: string) =>
    request<GuestDetail>(`/v1/venues/${venueId}/guests/${sourceId}/merge`, {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({ intoGuestId }),
    }),

  unmergeGuest: (venueId: string, guestId: string) =>
    request<GuestDetail>(`/v1/venues/${venueId}/guests/${guestId}/unmerge`, { method: "POST" }),

  /** Everything the venue holds, as one JSON file (C137). A staff admin session only. */
  exportVenue: async (venueId: string) => {
    const res = await fetch(`/v1/venues/${venueId}/export`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { code?: string } | null;
      throw new ApiError(body?.code ?? "error", res.status);
    }
    const file = await res.blob();
    // The engine writes `complete` last, so a stream cut short never ends with it.
    if (!/"complete"\s*:\s*true\s*}\s*$/.test(await file.slice(-64).text())) throw new ApiError("export_incomplete", 200);
    const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1];
    return { file, name: name ?? "opencovers-export.json" }; // i18n-ok
  },

  reservationTrace: (venueId: string, id: string) =>
    request<ReservationTraceDto>(`/v1/venues/${venueId}/reservations/${id}/trace`),

  availability: (venueId: string, date: string, partySize: number, move?: MoveRead) =>
    request<{ availability: Availability }>(
      `/v1/venues/${venueId}/availability?date=${date}&partySize=${partySize}${moveQuery(move)}`,
    ),

  explainAvailability: (venueId: string, date: string, time: string, partySize: number, move?: MoveRead) =>
    request<ExplainResponse>(
      `/v1/venues/${venueId}/availability/explain?date=${date}&time=${time}&partySize=${partySize}${moveQuery(move)}`,
    ),

  /** The same key and details book once, so a repeat after a lost answer has to bring the key of the first call. */
  createReservation: (venueId: string, body: CreateReservationBody, idempotencyKey: string) =>
    request<Reservation>(`/v1/venues/${venueId}/reservations`, {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify(body),
    }),

  modifyReservation: (
    venueId: string,
    id: string,
    body: {
      /** The version the caller read. Another stored version answers `reservation_changed` and writes nothing. */
      version?: number;
      /** A change of `date`, `time` or `zone` moves a `booked` reservation. `date` and `time` need `version`. */
      date?: string;
      time?: string;
      zone?: string;
      /** `false` sends the guest no email about this change. */
      notifyGuest?: boolean;
      partySize?: number;
      tables?: string[];
      /** A new `name` or `contact` corrects the booking's. It needs `version`. */
      guest?: { name?: string; contact?: string; consent?: Consent };
      rating?: number | null;
      commentary?: string;
      /** Left out keeps the value, `null` deletes it. */
      dietary?: DietaryInput | null;
    },
    /** The key of a write whose answer was lost, to send it again as the same one. */
    idempotencyKey: string = crypto.randomUUID(),
  ) =>
    request<Reservation>(`/v1/venues/${venueId}/reservations/${id}/modify`, {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify(body),
    }),

  cancelReservation: (venueId: string, id: string) =>
    request<Reservation>(`/v1/venues/${venueId}/reservations/${id}/cancel`, {
      method: "POST",
      headers: { "Idempotency-Key": crypto.randomUUID() },
    }),

  /** Marks the guest's late notice as seen. Write and admin sessions only. `reservation_changed` for another version, `invalid_transition` without a notice. */
  acknowledgeLate: (venueId: string, id: string, version: number, idempotencyKey: string) =>
    request<Reservation>(`/v1/venues/${venueId}/reservations/${id}/late/acknowledge`, {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({ version }),
    }),

  setStatus: (venueId: string, id: string, status: string, idempotencyKey: string = crypto.randomUUID()) =>
    request<Reservation>(`/v1/venues/${venueId}/reservations/${id}/status`, {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({ status }),
    }),

  /** Takes back the last status change (C158). `version` is the one that change left: `reservation_changed` if anything came after it. */
  undoStatus: (venueId: string, id: string, version: number, idempotencyKey: string) =>
    request<Reservation>(`/v1/venues/${venueId}/reservations/${id}/status/undo`, {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({ version }),
    }),

  walkIn: (
    venueId: string,
    body: {
      partySize: number;
      tables?: string[];
      zone?: string;
      guest?: { name?: string; contact?: string; consent?: Consent };
      dietary?: DietaryInput;
    },
    idempotencyKey: string,
  ) =>
    request<Reservation>(`/v1/venues/${venueId}/reservations/walk-in`, {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify(body),
    }),

  listWaitlist: (venueId: string, date?: string) =>
    request<{ entries: WaitlistEntry[] }>(
      `/v1/venues/${venueId}/waitlist${date ? `?${new URLSearchParams({ date })}` : ""}`,
    ),

  addWaitlist: (
    venueId: string,
    body: { partySize: number; zone?: string; guest?: { name?: string; contact?: string } },
    idempotencyKey: string,
  ) =>
    request<{ entries: WaitlistEntry[] }>(`/v1/venues/${venueId}/waitlist`, {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify(body),
    }),

  seatWaitlist: (venueId: string, id: string) =>
    request<Reservation>(`/v1/venues/${venueId}/waitlist/${id}/seat`, {
      method: "POST",
      headers: { "Idempotency-Key": crypto.randomUUID() },
    }),

  cancelWaitlist: (venueId: string, id: string) =>
    request<{ entries: WaitlistEntry[] }>(`/v1/venues/${venueId}/waitlist/${id}/cancel`, {
      method: "POST",
      headers: { "Idempotency-Key": crypto.randomUUID() },
    }),
};
