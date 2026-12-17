// N12, checked over every IANA zone from 2000 to 2040: `toTimestamp` moves a wall-clock time the clock skips forward by
// the length of the jump, and reads a repeated one as its first instant. That is the "compatible" rule of Temporal, and
// Temporal is the oracle, so nothing here shares code or an algorithm with `time.ts`.
//
// Every minute of every zone over 41 years is about 9 billion calls, which is days. The checks that fit a night:
//   1. Around every offset change, every minute from 48 hours before to 48 hours after it. `toTimestamp` reads the
//      offsets one day on each side of the time it is given, and offsets stay under 15 hours, so a time farther than
//      that from any change sees one offset on both sides and has nothing to get wrong. 48 hours leaves a day to spare.
//   2. Away from the changes, every 1009th minute (a prime, so the minute of the hour and the time of the day both
//      cycle through all their values) of the whole period.
// Run it with `pnpm --filter @opencovers/api test:exhaustive`, on a Node that has Temporal (26 or later). Needs no
// database. EXHAUSTIVE_SHARD=<i>/<n> runs the i-th of n slices of the zones, balanced by the work in each.
import { describe, expect, it } from "vitest";
import { toTimestamp } from "../../src/lib/time";

type Zoned = {
  epochMilliseconds: number;
  offsetNanoseconds: number;
  year: number;
  getTimeZoneTransition(direction: "next"): Zoned | null;
};
type Plain = { add(duration: { minutes: number }): Plain; toZonedDateTime(zone: string, options: { disambiguation: "compatible" }): Zoned };
type TemporalApi = {
  Instant: { fromEpochMilliseconds(ms: number): { toZonedDateTimeISO(zone: string): Zoned } };
  PlainDateTime: { from(text: string): Plain };
};
const Temporal = (globalThis as unknown as { Temporal?: TemporalApi }).Temporal;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const FIRST = Date.UTC(2000, 0, 1);
const END = Date.UTC(2041, 0, 1);
const AROUND = 48 * HOUR;
const STRIDE = 1009;
const MAX_REPORTED = 5;

/** Wall-clock minutes, counted as if they were UTC, that read as `[from, to)`. */
type Window = readonly [from: number, to: number];

/** The wall-clock span of every offset change of a zone in the period, each widened by `AROUND` and merged when they touch. */
function windowsOf(zone: string, api: TemporalApi): Window[] {
  const raw: Window[] = [];
  let at: Zoned | null = api.Instant.fromEpochMilliseconds(FIRST).toZonedDateTimeISO(zone);
  while ((at = at.getTimeZoneTransition("next")) !== null && at.epochMilliseconds < END) {
    const before = api.Instant.fromEpochMilliseconds(at.epochMilliseconds - 1).toZonedDateTimeISO(zone).offsetNanoseconds;
    const walls = [before, at.offsetNanoseconds].map((ns) => at!.epochMilliseconds + ns / 1e6);
    raw.push([Math.floor((Math.min(...walls) - AROUND) / MINUTE) * MINUTE, Math.ceil((Math.max(...walls) + AROUND) / MINUTE) * MINUTE]);
  }
  const merged: Window[] = [];
  for (const [from, to] of raw) {
    const last = merged.at(-1);
    if (last !== undefined && from <= last[1]) merged[merged.length - 1] = [last[0], Math.max(last[1], to)];
    else merged.push([from, to]);
  }
  return merged;
}

const SWEEP = Math.ceil((END - FIRST) / MINUTE / STRIDE);
const sizeOf = (windows: Window[]) => windows.reduce((sum, [from, to]) => sum + (to - from) / MINUTE, 0);
const workOf = (windows: Window[]) => sizeOf(windows) + SWEEP;

function shardOf(work: Map<string, number>): string[] {
  const [index, count] = (process.env.EXHAUSTIVE_SHARD ?? "1/1").split("/").map(Number) as [number, number];
  if (!Number.isInteger(index) || !Number.isInteger(count) || index < 1 || index > count) {
    throw new Error(`EXHAUSTIVE_SHARD must be <i>/<n> with 1 <= i <= n, got "${process.env.EXHAUSTIVE_SHARD}"`);
  }
  const loads = Array.from({ length: count }, () => 0);
  const mine: string[] = [];
  for (const [zone, size] of [...work].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    const slot = loads.indexOf(Math.min(...loads));
    loads[slot]! += size;
    if (slot === index - 1) mine.push(zone);
  }
  return mine.sort();
}

describe.skipIf(Temporal === undefined)("toTimestamp against Temporal, every zone from 2000 to 2040 (N12)", () => {
  const api = Temporal!;
  const zones = Intl.supportedValuesOf("timeZone");
  const windows = new Map(zones.map((zone) => [zone, windowsOf(zone, api)]));

  /** A mismatch as one line, with both instants. */
  function compare(zone: string, wall: number, plain: Plain, mismatches: string[]) {
    const [date, time] = new Date(wall).toISOString().slice(0, 16).split("T") as [string, string];
    const got = toTimestamp(date, time, zone).getTime();
    const want = plain.toZonedDateTime(zone, { disambiguation: "compatible" }).epochMilliseconds;
    if (got !== want && mismatches.length < MAX_REPORTED) {
      mismatches.push(`${zone} ${date} ${time}: toTimestamp ${new Date(got).toISOString()}, Temporal ${new Date(want).toISOString()}`);
    }
  }

  it("the oracle sees the changes it is meant to (a guard against a check that passes on nothing)", () => {
    expect(zones.length).toBeGreaterThan(300);
    expect(sizeOf(windows.get("Europe/Madrid")!)).toBeGreaterThan(80 * 4 * 24 * 60 * 0.9);
    expect(windows.get("Asia/Tokyo")).toEqual([]);
    const gap = api.PlainDateTime.from("2026-03-29T02:30").toZonedDateTime("Europe/Madrid", { disambiguation: "compatible" });
    const repeat = api.PlainDateTime.from("2026-10-25T02:30").toZonedDateTime("Europe/Madrid", { disambiguation: "compatible" });
    expect([gap, repeat].map((z) => new Date(z.epochMilliseconds).toISOString())).toEqual(["2026-03-29T01:30:00.000Z", "2026-10-25T00:30:00.000Z"]);
  });

  const mine = shardOf(new Map(zones.map((zone) => [zone, workOf(windows.get(zone)!)])));

  it.each(mine)("%s", (zone) => {
    const mismatches: string[] = [];
    const base = api.PlainDateTime.from("2000-01-01T00:00");
    const minuteOf = (wall: number) => (wall - FIRST) / MINUTE;
    for (const [from, to] of windows.get(zone)!) {
      for (let wall = from; wall < to; wall += MINUTE) compare(zone, wall, base.add({ minutes: minuteOf(wall) }), mismatches);
    }
    for (let m = 0; FIRST + m * MINUTE < END; m += STRIDE) compare(zone, FIRST + m * MINUTE, base.add({ minutes: m }), mismatches);
    expect(mismatches).toEqual([]);
  });
});
