import type { Reservation } from "@/lib/api";
import { minutesOf, shiftIso } from "@/lib/date";
import { isAllergyRisk } from "@/lib/dietary";
import { nightOfReservation } from "@/lib/night";

export const SOON_MINUTES = 30;

export type ServiceFilter = "upcoming" | "seated" | "all" | "late" | "soon" | "allergy" | "overdue" | "unannounced";

/** Minutes from the venue's `date` and `time` to the reservation's start. Negative once it has passed. */
export function minutesUntil(r: Reservation, now: { date: string; time: string }): number {
  const days = r.date === now.date ? 0 : r.date === shiftIso(now.date, 1) ? 1 : r.date === shiftIso(now.date, -1) ? -1 : null;
  if (days === null) return r.date > now.date ? Infinity : -Infinity;
  return days * 24 * 60 + minutesOf(r.time) - minutesOf(now.time);
}

/** Whether its party can sit now: its night has come, or its hour is about to. The API refuses the rest (`not_today`). */
export const canSit = (r: Reservation, now: { night: string; date: string; time: string }) =>
  nightOfReservation(r) <= now.night || minutesUntil(r, now) <= SOON_MINUTES;

/** Whether its hour has come. The API refuses a no-show before it (C157). */
export function hasStarted(r: Reservation, now: { date: string; time: string }): boolean {
  return minutesUntil(r, now) <= 0;
}

/**
 * How long the room has been waiting for a guest who has not said they are late, or null if it is not. There is no
 * grace period (ADR-0043 leaves the table to the room), so it counts from the first minute past their time.
 */
export function unannouncedMinutes(r: Reservation, now: { date: string; time: string }): number | null {
  if (r.status !== "booked" || r.lateMinutes) return null;
  const past = -minutesUntil(r, now);
  return past > 0 ? past : null;
}

export function matches(r: Reservation, filter: ServiceFilter, now: { date: string; time: string }): boolean {
  switch (filter) {
    case "upcoming":
      return r.status === "booked";
    case "seated":
      return r.status === "seated";
    case "late":
      return r.status === "booked" && !!r.lateMinutes;
    case "soon": {
      // A guest whose time has just passed is still due: late without having said so.
      const until = minutesUntil(r, now) + (r.lateMinutes ?? 0);
      return r.status === "booked" && until <= SOON_MINUTES && until >= -SOON_MINUTES;
    }
    case "unannounced":
      return unannouncedMinutes(r, now) !== null;
    case "overdue":
      return r.overdueMinutes != null;
    case "allergy":
      return (r.status === "booked" || r.status === "seated") && !!r.dietary && isAllergyRisk(r.dietary);
    case "all":
      return true;
  }
}

export const byStart = (a: Reservation, b: Reservation) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`);

/** A table whose next booking starts this soon is marked on the plan. */
export const TABLE_SOON_MINUTES = 60;

/** The first booking still to arrive at each table. `reservations` in order of start. */
export function nextByTable(reservations: Reservation[]): Map<string, Reservation> {
  const next = new Map<string, Reservation>();
  for (const r of reservations) {
    if (r.status !== "booked") continue;
    for (const id of r.tables ?? []) if (!next.has(id)) next.set(id, r);
  }
  return next;
}
