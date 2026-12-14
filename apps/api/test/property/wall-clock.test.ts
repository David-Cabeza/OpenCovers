// Property 1 (plan 4.5): for every zone, date and wall-clock time, `toTimestamp` gives the instant the "compatible" rule
// names (a skipped time moves forward by the gap, a repeated time is its first instant), a time that exists reads back
// the same, and a spelling that is not a zone is read as UTC instead of throwing.
//
// Kills B173 (wall-clock times around clock changes stored one hour off) and B002 (an invalid zone string crashed with a
// 500). The oracle is written apart from the engine: it samples the zone's offsets around the time and tries each.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { localDateTime, toTimestamp } from "../../src/lib/time";
import { check } from "./config";
import { invalidZoneWallTimeArb, offsetAt, wallTimeArb } from "./generators";

const MINUTE = 60_000;
const HOUR = 3_600_000;

/** The "compatible" instant of a wall time: the earliest instant that reads as it, or, when the clock skips it, the wall time read with the offset from before the gap. */
function compatibleInstant(zone: string, date: string, time: string): { at: number; exists: boolean } {
  const wall = Date.parse(`${date}T${time}:00Z`);
  const samples: { at: number; offset: number }[] = [];
  for (let at = wall - 30 * HOUR; at <= wall + 30 * HOUR; at += 15 * MINUTE) samples.push({ at, offset: offsetAt(zone, at) });
  const candidates = [...new Set(samples.map((s) => s.offset))].map((offset) => wall - offset);
  const real = candidates.filter((at) => at + offsetAt(zone, at) === wall);
  if (real.length > 0) return { at: Math.min(...real), exists: true };
  const before = [...samples].reverse().find((s) => s.at + s.offset < wall)!;
  return { at: wall - before.offset, exists: false };
}

describe("wall-clock times (property)", () => {
  it("toTimestamp is the compatible instant, and a time that exists reads back", async () => {
    await check(
      fc.property(wallTimeArb, ({ zone, date, time }) => {
        const want = compatibleInstant(zone, date, time);
        const got = toTimestamp(date, time, zone);
        expect(got.toISOString(), `${zone} ${date} ${time}`).toBe(new Date(want.at).toISOString());
        if (want.exists) expect(localDateTime(got, zone), `${zone} ${date} ${time} reads back`).toEqual({ date, time });
      }),
      400,
    );
  });

  it("a spelling that is not a zone is read as UTC and never throws", async () => {
    await check(
      fc.property(invalidZoneWallTimeArb, ({ zone, date, time }) => {
        expect(toTimestamp(date, time, zone).toISOString()).toBe(new Date(Date.parse(`${date}T${time}:00Z`)).toISOString());
        expect(() => localDateTime(new Date(Date.parse(`${date}T${time}:00Z`)), zone)).not.toThrow();
      }),
      100,
    );
  });
});
