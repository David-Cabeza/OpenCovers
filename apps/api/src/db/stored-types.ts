// The values a database column may hold: the closed sets and the shapes of the json columns. `db/schema.ts` reads
// them from here and imports nothing from `lib`, so the data layer does not depend on the code above it (ADR-0052).
// The `lib` modules that used to define them re-export them, so their callers did not change.

export type BlockedSubjectKind = "reservation" | "guest" | "waitlist" | "blocklist" | "merge_state";
export type BlockedReason = "erasure" | "retention" | "rectification" | "withdrawal";

export const BLOCKLIST_REASONS = ["no_show", "late_cancellation", "conduct", "other"] as const;
export type BlocklistReason = (typeof BLOCKLIST_REASONS)[number];

export const CONSENTS = ["unknown", "granted", "denied"] as const;
export type Consent = (typeof CONSENTS)[number];

export const RECONFIRMATIONS = ["none", "requested", "confirmed", "declined", "no_answer"] as const;
export type Reconfirmation = (typeof RECONFIRMATIONS)[number];

export type Rating = 1 | 2 | 3 | 4 | 5;

export type ContactKey =
  | { kind: "email"; value: string }
  | { kind: "phone"; value: string };

export interface DateRange {
  from: string;
  to: string;
}

export interface TurnTime {
  upTo: number;
  minutes: number;
}

/**
 * Who made a change, recorded on each event at write time. `channel` is closed. `actor` is a stable,
 * non-personal reference: a staff user id, an API key's id, or null for a guest. The server derives both
 * from how the request authenticated, never from a body field or from a public caller's header.
 */
export const CHANNELS = ["widget", "staff", "api", "mcp"] as const;
export type EventChannel = (typeof CHANNELS)[number];
export interface Origin {
  channel: EventChannel;
  actor: string | null;
}

/** The 14 allergens of Regulation (EU) No 1169/2011, Annex II, in its order. */
export const ALLERGENS = [
  "gluten", "crustaceans", "eggs", "fish", "peanuts", "soybeans", "milk",
  "nuts", "celery", "mustard", "sesame", "sulphites", "lupin", "molluscs",
] as const;
export const DIETS = ["vegetarian", "vegan", "halal", "kosher"] as const;

/** What the guest declared: codes in list order with no repeats, the note trimmed, at least one of the three. */
export interface DietaryValue {
  allergens: (typeof ALLERGENS)[number][];
  diets: (typeof DIETS)[number][];
  note: string;
  /**
   * The label of the consent text the guest was shown (GDPR art. 7(1)). A jsonb value, so no column: a value stored
   * before the field has none, which reads as null.
   */
  consentVersion?: string | null;
}

/** `reservations.dietary`. Null means nothing declared. */
export interface StoredDietary extends DietaryValue {
  recordedAt: string;
  recordedBy: Origin | null;
}

/** Where a booking was, as a read showed it. Never a guest value: an erasure leaves the history in place. */
export interface Placement {
  date: string;
  time: string;
  service: string;
  partySize: number;
  zone: string;
  tables: string[];
  /** Only on the event that undoes a status change (C158): no other `modified` write changes it. */
  status?: string;
}

/**
 * The placement before and after a `modified` write, stored on its event also when they are equal, so that "nothing
 * moved" and an event from before this history (null) read differently.
 */
export interface PlacementChange {
  from: Placement;
  to: Placement;
}
