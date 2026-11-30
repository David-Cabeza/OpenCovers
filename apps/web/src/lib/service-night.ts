import type { Availability, Service } from "@/lib/api";
import { shiftIso } from "@/lib/date";

/** A time of the availability grid, with the date a write or a read of that time takes. */
export interface NightSlot {
  time: string;
  date: string;
  nextDay: boolean;
  available: boolean;
}

const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

/** The calendar date of a time of the night of `night`. */
export const calendarDate = (night: string, nextDay: boolean) => (nextDay ? shiftIso(night, 1) : night);

/**
 * The night a booking belongs to, which is the day before its own date when it is in the part of its service
 * after midnight. A service that is gone, or no longer crosses midnight, leaves the booking on its own date.
 */
export function bookingNight(booking: { date: string; time: string; service: string }, services: Service[]) {
  const service = services.find((s) => s.name === booking.service);
  const nextDay =
    service !== undefined &&
    minutesOf(service.openEnd) <= minutesOf(service.openStart) &&
    minutesOf(booking.time) < minutesOf(service.openEnd);
  return { night: nextDay ? shiftIso(booking.date, -1) : booking.date, nextDay };
}

/**
 * The grid of a night holds the services that open on it. One that crosses midnight runs into the next date, and
 * each slot's `date` says which of the two its time is on.
 */
export function nightSlots(night: string, availability: Availability): [string, NightSlot[]][] {
  return Object.entries(availability).map(([name, slots]) => [
    name,
    slots.map(({ time, date, available }) => ({ time, date, available, nextDay: date !== night })),
  ]);
}

/** Up to `count` free times of the night, nearest to `slot` first. */
export function nearestFree(slot: NightSlot, night: NightSlot[], count = 3): NightSlot[] {
  const at = (s: NightSlot) => minutesOf(s.time) + (s.nextDay ? 24 * 60 : 0);
  const free = new Map(night.filter((s) => s.available).map((s) => [at(s), s]));
  return [...free]
    .sort(([a], [b]) => Math.abs(a - at(slot)) - Math.abs(b - at(slot)) || a - b)
    .slice(0, count)
    .map(([, s]) => s);
}
