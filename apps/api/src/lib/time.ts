// A zone name the runtime's Intl accepts, which is the check every date calculation here relies on. Besides IANA
// names it takes `UTC`, `Etc/GMT+1`, case variants and offsets such as `+01:00`, and each of those works below.
export function isValidTimeZone(timezone: unknown): timezone is string {
  if (typeof timezone !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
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

/** A real `YYYY-MM-DD` calendar date from `FIRST_DATE` to `LAST_DATE`. */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  if (value < FIRST_DATE || value > LAST_DATE) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(value);
}

export function toTimestamp(date: string, time: string, timezone = "UTC"): Date {
  const tz = normalizeTimeZone(timezone);
  const asUTC = Date.parse(`${date}T${time}:00Z`);
  if (tz === "UTC") return new Date(asUTC);
  const offsetMinutes = getOffsetMinutes(asUTC, tz);
  return new Date(asUTC - offsetMinutes * 60000);
}

export function toMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

export function formatTime(instant: Date, timezone = "UTC"): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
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
// when the service crosses midnight (e.g. 18:00–01:00).
export function serviceWindow(openStart: string, openEnd: string): { start: number; end: number } {
  const start = toMinutes(openStart);
  let end = toMinutes(openEnd);
  if (end <= start) end += 24 * 60;
  return { start, end };
}

// Maps a minute-of-day into the same frame as `start`, so a time after midnight
// lands after the start (start <= m < start + 24h).
export function normalizeMinute(minute: number, start: number): number {
  let m = minute;
  while (m < start) m += 24 * 60;
  return m;
}

export function nowInTimezone(timezone = "UTC"): { date: string; time: string } {
  return localDateTime(new Date(), timezone);
}

export function localDateTime(instant: Date, timezone = "UTC"): { date: string; time: string } {
  const tz = normalizeTimeZone(timezone);
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
  return { date, time: formatTime(instant, tz) };
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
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
  const slots: string[] = [];
  for (let m = start; m < end; m += intervalMinutes) {
    slots.push(toTime(m % (24 * 60)));
  }
  return slots;
}

function getOffsetMinutes(instantMs: number, timezone: string): number {
  const formatter = new Intl.DateTimeFormat("en-US", {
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
  return Math.round((wallClockUTC - instantMs) / 60000);
}
