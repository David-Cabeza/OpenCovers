import type { Reservation, Service } from "@/lib/api";
import { shiftIso } from "@/lib/date";

// A venue's night runs from its day-change time to the same time the next day (ADR-0031, C100). Times are `HH:MM`
// and dates `YYYY-MM-DD`, so both compare as text.

export const nightOfDateTime = (date: string, time: string, dayChangeTime: string) =>
  time < dayChangeTime ? shiftIso(date, -1) : date;

/** The calendar date to send with a time of a night: writes take the date of the time, never the night. */
export const dateInNight = (night: string, time: string, dayChangeTime: string) =>
  time < dayChangeTime ? shiftIso(night, 1) : night;

export const nightOfReservation = (r: Pick<Reservation, "date" | "serviceDate">) => r.serviceDate ?? r.date;

/** A booking on the calendar day after its night. */
export const isNextDay = (r: Pick<Reservation, "date" | "serviceDate">) => r.date > nightOfReservation(r);

/** Whether the venue has a service with times after midnight that belong to the day before. */
export const hasLateService = (services: Pick<Service, "openStart" | "openEnd">[], dayChangeTime: string) =>
  dayChangeTime > "00:00" &&
  services.some(
    // Closing at 00:00 is closing at midnight, so it has no time after it.
    (s) => s.openStart < dayChangeTime || (s.openEnd <= s.openStart && s.openEnd > "00:00"),
  );

/** The API lists a service under the day it opens, so one that opens before the day change is in the next day's grid. */
export const opensBeforeDayChange = (services: Pick<Service, "openStart">[], dayChangeTime: string) =>
  services.some((s) => s.openStart < dayChangeTime);

type At = { date: string; time: string };

/**
 * The times of a night, from the grid of its own day and the grid of the day after, both by service. The own grid
 * gives everything but what belongs to the night before, and the next one only what belongs to this night, so each
 * time of each grid is listed under one night. A service that runs past the day change keeps its tail here.
 */
export function ofNight<T extends At>(
  night: string,
  dayChangeTime: string,
  own: [string, T[]][],
  next: [string, T[]][],
): [string, T[]][] {
  const key = (s: T) => `${s.date} ${s.time}`;
  const merged = new Map<string, T[]>();
  const add = (grid: [string, T[]][], keep: (night: string) => boolean, listEmpty: boolean) => {
    for (const [service, times] of grid) {
      const kept = times.filter((s) => keep(nightOfDateTime(s.date, s.time, dayChangeTime)));
      if (kept.length === 0 && !(listEmpty && times.length === 0)) continue;
      merged.set(service, [...(merged.get(service) ?? []), ...kept].sort((a, b) => key(a).localeCompare(key(b))));
    }
  };
  add(own, (of) => of >= night, true);
  add(next, (of) => of === night, false);
  return [...merged];
}
