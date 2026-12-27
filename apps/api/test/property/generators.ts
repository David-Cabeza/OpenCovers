// Generators shared by the property tests: venue configuration, tables, services and sequences of commands.
//
// Every row they describe is one the database checks of ADR-0048 and the schema accept (seats >= 1, party sizes >= 1,
// service times HH:MM, min party <= max party, at least one service day), so a generated venue never trips a constraint
// before the engine is asked anything.
import fc from "fast-check";

// ---- clock and zone ----------------------------------------------------------------------------------------------

/** Zones whose clocks change (both hemispheres, half-hour and 45-minute offsets) and some that never do. */
export const ZONES = [
  "Europe/Madrid",
  "Atlantic/Canary",
  "Europe/London",
  "Europe/Athens",
  "America/New_York",
  "America/Santiago",
  "America/St_Johns",
  "Australia/Sydney",
  "Australia/Lord_Howe",
  "Pacific/Auckland",
  "Pacific/Chatham",
  "Asia/Kolkata",
  "UTC",
] as const;

/** Spellings that are not zones. The engine reads a stored one as UTC. */
export const INVALID_ZONES = ["Madrid", "", " ", "Europe/Atlantis", "UTC+1x", "europe madrid", "Europe/Madrid/"] as const;

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, "0");

export function dateOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function timeOf(minuteOfDay: number): string {
  return `${pad(Math.floor(minuteOfDay / 60))}:${pad(minuteOfDay % 60)}`;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/**
 * How far the zone's wall clock is ahead of UTC at an instant. Written apart from `src/lib/time.ts` on purpose: it is
 * the oracle the time property compares the engine against.
 */
export function offsetAt(zone: string, ms: number): number {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(zone, f);
  }
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(new Date(ms))) if (part.type !== "literal") p[part.type] = Number(part.value);
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - Math.floor(ms / 1000) * 1000;
}

/** Instants (to the minute) at which the zone's offset changes, from 2020 to 2036. Found once per zone. */
const transitionCache = new Map<string, number[]>();
export function transitionsOf(zone: string): number[] {
  const known = transitionCache.get(zone);
  if (known) return known;
  const found: number[] = [];
  const end = Date.UTC(2036, 0, 1);
  let prev = Date.UTC(2020, 0, 1);
  let prevOffset = offsetAt(zone, prev);
  for (let t = prev + DAY; t <= end; t += DAY) {
    const o = offsetAt(zone, t);
    if (o !== prevOffset) {
      // Bisect to the minute at which it changed.
      let lo = prev;
      let hi = t;
      while (hi - lo > MINUTE) {
        const mid = lo + Math.floor((hi - lo) / MINUTE / 2) * MINUTE;
        if (offsetAt(zone, mid) === prevOffset) lo = mid;
        else hi = mid;
      }
      found.push(hi);
    }
    prev = t;
    prevOffset = o;
  }
  transitionCache.set(zone, found);
  return found;
}

export type WallTime = { zone: string; date: string; time: string };

/** Any wall time between 1990 and 2040, in any zone. */
const anyWallTime: fc.Arbitrary<WallTime> = fc.record({
  zone: fc.constantFrom(...ZONES),
  date: fc.integer({ min: Date.UTC(1990, 0, 1) / DAY, max: Date.UTC(2040, 0, 1) / DAY }).map((d) => dateOf(d * DAY)),
  time: fc.integer({ min: 0, max: 1439 }).map(timeOf),
});

/** A wall time within three hours of a clock change: skipped, repeated and ordinary minutes around it. */
const nearClockChange: fc.Arbitrary<WallTime> = fc
  .tuple(fc.constantFrom(...ZONES.filter((z) => transitionsOf(z).length > 0)), fc.nat(), fc.integer({ min: -180, max: 180 }))
  .map(([zone, pick, delta]) => {
    const list = transitionsOf(zone);
    const at = list[pick % list.length]!;
    // The wall clock just after the change, moved by delta minutes, read as a calendar date and time.
    const wall = at + offsetAt(zone, at) + delta * MINUTE;
    const minuteOfDay = Math.floor((((wall % DAY) + DAY) % DAY) / MINUTE);
    return { zone, date: dateOf(wall), time: timeOf(minuteOfDay) };
  });

export const wallTimeArb: fc.Arbitrary<WallTime> = fc.oneof(
  { weight: 3, arbitrary: nearClockChange },
  { weight: 1, arbitrary: anyWallTime },
);

/** A zone string that is not a zone, with the date and time to resolve in it. */
export const invalidZoneWallTimeArb: fc.Arbitrary<WallTime> = fc.record({
  zone: fc.constantFrom(...INVALID_ZONES),
  date: fc.integer({ min: 0, max: 20_000 }).map((d) => dateOf(Date.UTC(2000, 0, 1) + d * DAY)),
  time: fc.integer({ min: 0, max: 1439 }).map(timeOf),
});

// ---- venues ------------------------------------------------------------------------------------------------------

export type ServiceConfig = {
  name: string;
  openStart: string;
  openEnd: string;
  days: number[];
  minPartySize: number | null;
  maxPartySize: number | null;
};
export type TableConfig = { id: string; seats: number; zone: string };
export type VenueConfig = {
  timezone: string;
  overbookingCeiling: number;
  maxActivePerGuestPerDay: number | null;
  slotIntervalMinutes: number;
  services: ServiceConfig[];
  tables: TableConfig[];
};

const serviceArb = (name: string): fc.Arbitrary<ServiceConfig> =>
  fc
    .record({
      start: fc.integer({ min: 0, max: 22 * 4 }).map((q) => q * 15),
      length: fc.integer({ min: 2 * 4, max: 8 * 4 }).map((q) => q * 15),
      // Every weekday most of the time: a service that never opens leaves nothing to book.
      days: fc.oneof(
        { weight: 4, arbitrary: fc.constant([1, 2, 3, 4, 5, 6, 7]) },
        { weight: 1, arbitrary: fc.subarray([1, 2, 3, 4, 5, 6, 7], { minLength: 1 }) },
      ),
      limits: fc.oneof(
        { weight: 3, arbitrary: fc.constant<[number | null, number | null]>([null, null]) },
        { weight: 1, arbitrary: fc.tuple(fc.integer({ min: 1, max: 3 }), fc.integer({ min: 3, max: 10 })) },
      ),
    })
    .map(({ start, length, days, limits }) => {
      // A window that runs past 24:00 is an overnight service, written with a smaller end (C8).
      const end = (start + length) % 1440;
      return { name, openStart: timeOf(start), openEnd: timeOf(end), days, minPartySize: limits[0], maxPartySize: limits[1] };
    });

export const venueConfigArb: fc.Arbitrary<VenueConfig> = fc
  .record({
    timezone: fc.constantFrom("Europe/Madrid", "Atlantic/Canary", "America/New_York", "Australia/Lord_Howe", "UTC"),
    overbookingCeiling: fc.constantFrom(0, 0, 2, 4, 8),
    maxActivePerGuestPerDay: fc.constantFrom(null, null, 1, 2),
    slotIntervalMinutes: fc.constantFrom(15, 15, 30),
    services: fc.integer({ min: 1, max: 3 }).chain((n) => fc.tuple(...Array.from({ length: n }, (_, i) => serviceArb(`s${i}`)))),
    tables: fc.array(fc.record({ seats: fc.constantFrom(1, 2, 2, 4, 4, 6, 8), zone: fc.constantFrom("", "", "terrace") }), {
      minLength: 1,
      maxLength: 6,
    }),
  })
  .map((v) => ({ ...v, tables: v.tables.map((t, i) => ({ id: `t${i}`, ...t })) }));

// ---- commands ----------------------------------------------------------------------------------------------------
//
// A command names its target by an index that the runner takes modulo the reservations it knows, and its tables by an
// index modulo the venue's tables, so a shrunk sequence stays meaningful.

export type Command =
  | { kind: "create"; dayOffset: number; minute: number; partySize: number; tables: number[]; guest: number | null }
  | { kind: "walkin"; partySize: number; tables: number[] }
  | {
      kind: "modify";
      target: number;
      change: "party" | "tables" | "time" | "date" | "commentary" | "zone" | "party_tables";
      value: number;
      tables: number[];
    }
  | { kind: "cancel"; target: number }
  | { kind: "status"; target: number; to: "seated" | "attended" | "no_show" }
  | { kind: "undo"; target: number }
  | { kind: "replay"; target: number };

const tablePicks = fc.oneof(
  { weight: 2, arbitrary: fc.constant<number[]>([]) },
  { weight: 1, arbitrary: fc.array(fc.nat(7), { minLength: 1, maxLength: 2 }) },
);

export const commandArb: fc.Arbitrary<Command> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("create" as const),
      dayOffset: fc.integer({ min: 0, max: 1 }),
      minute: fc.integer({ min: 0, max: 1439 }),
      partySize: fc.integer({ min: 1, max: 9 }),
      tables: tablePicks,
      guest: fc.oneof(fc.constant(null), fc.nat(3)),
    }),
  },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("walkin" as const), partySize: fc.integer({ min: 1, max: 6 }), tables: tablePicks }) },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("modify" as const),
      target: fc.nat(),
      change: fc.constantFrom("party", "tables", "time", "date", "commentary", "zone", "party_tables"),
      value: fc.nat(1439),
      tables: tablePicks,
    }),
  },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("cancel" as const), target: fc.nat() }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("status" as const), target: fc.nat(), to: fc.constantFrom("seated", "attended", "no_show") }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("undo" as const), target: fc.nat() }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("replay" as const), target: fc.nat() }) },
);

export const commandsArb = (maxLength: number): fc.Arbitrary<Command[]> => fc.array(commandArb, { minLength: 1, maxLength });
