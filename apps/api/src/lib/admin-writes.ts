// What the configuration write and the erasure take (rule (a) of ADR-0029, C94): one field list per route, and nothing
// else passes.

import { INVALID, checkFields, holding, optional, type Check, type Checked } from "./body";
import {
  isDayChangeTime,
  isMaxActivePerGuest,
  isMaxAdvanceDays,
  isSlotInterval,
  parseBlockedDates,
} from "./booking-policy";
import { toCountryCode } from "./contact";
import { isNotificationsChoice } from "./guest-email";
import { parseTurnTimes } from "./turn-times";
import { SUPPORT, type VenueConfig } from "./venue";

const MAX_STORED_INTEGER = 2_147_483_647;

const when =
  <T>(guard: (value: unknown) => value is T): Check<T> =>
  (value) =>
    guard(value) ? value : INVALID;
const parsed =
  <T>(parse: (value: unknown) => T | null): Check<T> =>
  (value) =>
    parse(value) ?? INVALID;
const orNull =
  <T>(check: Check<T>): Check<T | null> =>
  (value) =>
    value === null ? null : check(value);

const flag = when((value): value is boolean => typeof value === "boolean");
// A text column cannot store a NUL, so it fails here and not as a database error.
const anyText = when((value): value is string => typeof value === "string" && !value.includes("\0"));
const wholeNumber = when((value): value is number => Number.isInteger(value));
const minutes = when(
  (value): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_STORED_INTEGER,
);
const ceiling = when(
  (value): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 1000,
);

/** A field the configuration reads and no write changes. A client may send back what it read. */
const readOnly: Check<undefined> = () => undefined;

export const CONFIG_FIELDS = {
  enabled: optional(flag),
  noticeAddress: optional(anyText),
  notificationsEnabled: optional(flag),
  notificationsChoice: optional(when(isNotificationsChoice)),
  resendApiKey: optional(anyText),
  fromEmail: optional(anyText),
  slotIntervalMinutes: optional(when(isSlotInterval)),
  leadTimeMinutes: optional(minutes),
  lastSeatingOffsetMinutes: optional(minutes),
  phoneCountry: optional(orNull(parsed(toCountryCode))),
  turnTimes: holding(["upTo", "minutes"], optional(parsed(parseTurnTimes))),
  overbookingCeiling: optional(ceiling),
  maxAdvanceDays: optional(orNull(when(isMaxAdvanceDays))),
  maxActivePerGuestPerDay: optional(orNull(when(isMaxActivePerGuest))),
  blockedDates: holding(["from", "to"], optional(parsed(parseBlockedDates))),
  dayChangeTime: optional(when(isDayChangeTime)),
  // The range is checked against the stored value inside the save (C111, C133).
  retentionDays: optional(wholeNumber),
  blockingYears: optional(wholeNumber),
  resendConfigured: readOnly,
  emailDefault: holding(["ready", "missing", "confirmedAt", "digest"], readOnly),
  mailSender: readOnly,
  dietaryEnabled: readOnly,
  dietaryValuesHidden: readOnly,
  contractVersion: readOnly,
  capabilities: holding(Object.keys(SUPPORT.capabilities), readOnly),
  warnings: holding(["code", "message", "services", "count"], readOnly),
  // `satisfies` so a field added to what the configuration reads cannot be left out here and refused on its way back.
} satisfies Record<keyof VenueConfig | "resendApiKey" | "warnings", Check<unknown>>;

const erasureTarget = when(
  (value): value is string => typeof value === "string" && value.trim() !== "" && !value.includes("\0"),
);

export const ERASURE_FIELDS = {
  guestId: optional(erasureTarget),
  principal: optional(erasureTarget),
  unreadContact: optional(erasureTarget),
};

/** An erasure names one target: a `guestId`, a `principal` or an `unreadContact`, never two and never none. */
export function checkErasure(body: unknown): Checked<{ guestId?: string; principal?: string; unreadContact?: string }> {
  const checked = checkFields(body, ERASURE_FIELDS);
  if (!checked.ok) return checked;
  const { guestId, principal, unreadContact } = checked.value;
  const named = Object.entries({ guestId, principal, unreadContact }).flatMap(([path, value]) =>
    value === undefined ? [] : [path],
  );
  if (named.length === 0) return { ok: false, fields: [{ path: "guestId", problem: "missing" }] };
  if (named.length > 1) return { ok: false, fields: named.map((path) => ({ path, problem: "invalid" })) };
  return checked;
}
