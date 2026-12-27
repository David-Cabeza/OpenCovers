import { vi } from "vitest";
import { addDays, isoWeekday, localDateTime, toTimestamp } from "../src/lib/time";

/**
 * A Saturday eight to nine weeks ahead in Madrid: past a 30-day horizon, inside the public channel's default
 * of 365 days (ADR-0017, amendment of 2026-11-17), so public tests do not expire with the calendar.
 */
export function saturdayAhead(): string {
  let date = addDays(localDateTime(new Date(), "Europe/Madrid").date, 56);
  while (isoWeekday(date) !== 6) date = addDays(date, 1);
  return date;
}

/** Runs `write` with the clock on `date` in Madrid: a party is seated on the day of its booking, not before (C159). */
export async function onTheDay<T>(date: string, write: () => T | Promise<T>, time = "21:00"): Promise<T> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(toTimestamp(date, time, "Europe/Madrid"));
  try {
    return await write();
  } finally {
    vi.useRealTimers();
  }
}
