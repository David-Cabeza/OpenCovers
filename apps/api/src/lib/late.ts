// A guest's late notice (ADR-0043, C123, C125). Minutes after the reserved start, kept on the reservation only while it
// is `booked`. The engine stores the signal and acts on nothing.

import { INVALID, type Check } from "./body";

export const MAX_LATE_MINUTES = 30;

/** An integer from 1 to 30, or `null` to remove the notice. */
export const lateMinutes: Check<number | null> = (value) =>
  value === null || (Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_LATE_MINUTES)
    ? (value as number | null)
    : INVALID;

/** The three fields of a reservation with no notice. Spread into an update to clear them. */
export const NO_LATE_NOTICE = { lateMinutes: null, lateReportedAt: null, lateAcknowledgedAt: null } as const;

/** The expected arrival is the start plus the minutes. One earlier than `now` is a count from the wrong moment. */
export function arrivalIsPast(startsAt: Date, minutes: number, now: number): boolean {
  return startsAt.getTime() + minutes * 60_000 < now;
}
