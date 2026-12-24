import { BoundedCache } from "./bounded-cache";

// Building an Intl.DateTimeFormat costs about a hundred times what formatting with one does, and an availability grid
// asks for hundreds. One formatter per zone and shape is kept. A zone only gets in after the runtime built a formatter
// for it, so invented names never enter, and the cache is capped for the valid spellings (`UTC`, `utc`, `Etc/GMT+1`,
// `+01:00`...) a request can still vary. The limit holds every IANA zone in all four shapes.
export const FORMATTER_CACHE_LIMIT = 2048;
const formatters = new BoundedCache<string, Intl.DateTimeFormat>(FORMATTER_CACHE_LIMIT);

/** The formatter of a zone and shape, built once. Throws, and caches nothing, for a zone Intl rejects. */
function formatterOf(shape: string, locale: string, options: Intl.DateTimeFormatOptions & { timeZone: string }) {
  const key = `${shape}|${options.timeZone}`;
  let formatter = formatters.get(key);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat(locale, options);
    formatters.set(key, formatter);
  }
  return formatter;
}

/** How many formatters are cached. For tests. */
export function formatterCacheSize(): number {
  return formatters.size;
}

// A zone name the runtime's Intl accepts, which is the check every date calculation here relies on. Besides IANA
// names it takes `UTC`, `Etc/GMT+1`, case variants and offsets such as `+01:00`, and each of those works below.
export function isValidTimeZone(timezone: unknown): timezone is string {
  if (typeof timezone !== "string") return false;
  try {
    formatterOf("zone", "en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

// Read-time fallback only. Venue creation rejects an invalid zone, so a stored zone is valid.
export function normalizeTimeZone(timezone: string): string {
  return isValidTimeZone(timezone) ? timezone : "UTC";
}

// The dates the engine takes. Outside them a booking's end, its link expiry or a time-zone shift leaves the
// years `Date#toISOString` and PostgreSQL round-trip as plain dates, and the request would fail with a 500.
export const FIRST_DATE = "1900-01-01";
export const LAST_DATE = "9998-12-31";

const DAY_MS = 86_400_000;

/** A real `YYYY-MM-DD` calendar date from `FIRST_DATE` to `LAST_DATE`. */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  if (value < FIRST_DATE || value > LAST_DATE) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(value);
}

/** How far a zone's wall clock is ahead of UTC at an instant on a whole second. */
type OffsetReader = (instantMs: number, timezone: string) => number;

// The instant of a calendar date and a wall-clock time in a zone. A time the clock skips moves forward by the length of
// the gap, and a time that happens twice is its first instant: the "compatible" rule of Temporal and RFC 5545 (C8).
export function toTimestamp(date: string, time: string, timezone = "UTC", offsetAt: OffsetReader = getOffsetMs): Date {
  const tz = normalizeTimeZone(timezone);
  const asUTC = Date.parse(`${date}T${time}:00Z`);
  if (tz === "UTC") return new Date(asUTC);
  // The offsets a day before and a day after differ when the clock changes around this time.
  const before = offsetAt(asUTC - DAY_MS, tz);
  const after = offsetAt(asUTC + DAY_MS, tz);
  const readings = [before, after].map((offset) => asUTC - offset).filter((at) => at + offsetAt(at, tz) === asUTC);
  return new Date(readings.length > 0 ? Math.min(...readings) : asUTC - before);
}

/**
 * The date and time asked for, with now in the zone for either one left out, and the instant they name. Now keeps its
 * own instant, to the minute: in a repeated hour its date and time read back as the first of the two.
 */
export function instantOrNow(date: string | undefined, time: string | undefined, timezone = "UTC", now = new Date()) {
  const local = localDateTime(now, timezone);
  const on = date ?? local.date;
  const at =
    time === undefined && on === local.date
      ? new Date(Math.floor(now.getTime() / 60000) * 60000)
      : toTimestamp(on, time ?? local.time, timezone);
  return { date: on, time: time ?? local.time, at };
}

const DAY_MINUTES = 24 * 60;

/** `HH:MM` from `00:00` to `23:59`: what a service time or a request time may be. */
export function isClockTime(value: unknown): value is string {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

/** Minutes since midnight of an `HH:MM` time, `24:00` included. Anything else is NaN. */
export function toMinutes(time: string): number {
  const match = /^(\d{2}):([0-5]\d)$/.exec(time);
  if (!match) return Number.NaN;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return minutes <= DAY_MINUTES ? minutes : Number.NaN;
}

export function formatTime(instant: Date, timezone = "UTC"): string {
  const parts = formatterOf("time", "en-GB", {
    timeZone: normalizeTimeZone(timezone),
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(instant);
  const h = parts.find((p) => p.type === "hour")?.value ?? "00";
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${h}:${m}`;
}

export function toTime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

// Returns a service window in absolute minutes where end > start, adding 24h
// when the service crosses midnight (e.g. 18:00–01:00). A stored time that is
// not `HH:MM` gives an empty window, so the service covers no time and has no slots.
export function serviceWindow(openStart: string, openEnd: string): { start: number; end: number } {
  const start = toMinutes(openStart);
  let end = toMinutes(openEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return { start: 0, end: 0 };
  if (end <= start) end += DAY_MINUTES;
  return { start, end };
}

// Maps a minute-of-day into the same frame as `start`, so a time after midnight
// lands after the start (start <= m < start + 24h).
export function normalizeMinute(minute: number, start: number): number {
  if (!Number.isFinite(minute) || !Number.isFinite(start) || minute >= start) return minute;
  return minute + Math.ceil((start - minute) / DAY_MINUTES) * DAY_MINUTES;
}

/**
 * The slot grid of a window: every `step` minutes from `start` while before `end`.
 * A window that is not finite or a step that is not a positive integer gives no
 * slots, and a grid never holds more than one slot per minute of a day.
 */
export function gridMinutes(start: number, end: number, step: number): number[] {
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isInteger(step) || step < 1) return [];
  const minutes: number[] = [];
  for (let m = start; m < end && minutes.length < DAY_MINUTES; m += step) minutes.push(m);
  return minutes;
}

export function localDateTime(instant: Date, timezone = "UTC"): { date: string; time: string } {
  const tz = normalizeTimeZone(timezone);
  const date = formatterOf("date", "en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
  return { date, time: formatTime(instant, tz) };
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The night an instant belongs to: its local date, or the day before when its local time is before `dayChangeTime` (C100). */
export function nightOf(instant: Date, dayChangeTime: string, timezone = "UTC"): string {
  const { date, time } = localDateTime(instant, timezone);
  return time < dayChangeTime ? addDays(date, -1) : date;
}

/** The instants of a night, `start` included and `end` excluded. Both ends are wall-clock times. */
export function nightRange(night: string, dayChangeTime: string, timezone = "UTC"): { start: Date; end: Date } {
  return {
    start: toTimestamp(night, dayChangeTime, timezone),
    end: toTimestamp(addDays(night, 1), dayChangeTime, timezone),
  };
}

/**
 * Bounds for a `starts_at` query on the nights from `first`, included, to `end`, excluded. Every instant whose
 * `nightOf` is one of them lies inside, with a day to spare on each side, so filter the rows with `nightOf`: when the
 * clock skips or repeats the day-change time, `nightRange` and `nightOf` differ by up to the length of the change.
 */
export function nightsBounds(first: string, end: string, dayChangeTime: string, timezone = "UTC") {
  return {
    from: new Date(nightRange(first, dayChangeTime, timezone).start.getTime() - DAY_MS),
    to: new Date(nightRange(end, dayChangeTime, timezone).start.getTime() + DAY_MS),
  };
}

// ISO weekday (1 Monday to 7 Sunday) of a calendar date. The date is already the
// venue's local date, so no time zone is involved.
export function isoWeekday(date: string): number {
  const d = new Date(Date.parse(`${date}T00:00:00Z`)).getUTCDay();
  return d === 0 ? 7 : d;
}

export function generateSlots(
  openStart: string,
  openEnd: string,
  intervalMinutes: number,
): string[] {
  const { start, end } = serviceWindow(openStart, openEnd);
  return gridMinutes(start, end, intervalMinutes).map((m) => toTime(m % DAY_MINUTES));
}

// How far the zone's wall clock is ahead of UTC at an instant on a whole second.
function getOffsetMs(instantMs: number, timezone: string): number {
  const formatter = formatterOf("offset", "en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const values: Record<string, string> = {};
  for (const part of formatter.formatToParts(new Date(instantMs))) {
    values[part.type] = part.value;
  }
  const wallClockUTC = Date.UTC(
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day),
    Number(values.hour) % 24,
    Number(values.minute),
    Number(values.second),
  );
  return wallClockUTC - instantMs;
}

/**
 * A reader that remembers what it answered, for one read of the calendar: neighbouring days ask for the same instants.
 * Drop it with the read. Kept longer, it would grow with every date anyone asked for.
 */
export function rememberingOffsets(): OffsetReader {
  const answered = new Map<string, number>();
  return (instantMs, timezone) => {
    const key = `${timezone}|${instantMs}`;
    let offset = answered.get(key);
    if (offset === undefined) {
      offset = getOffsetMs(instantMs, timezone);
      answered.set(key, offset);
    }
    return offset;
  };
}
