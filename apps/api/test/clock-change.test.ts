// C8: how a date and a wall-clock time become an instant, on the days the clock changes. The bookings on those nights
// are in contract/clock-change.test.ts.
import { describe, expect, it } from "vitest";
import { DEMO_TEMPLATE, nightAhead } from "../src/demo/template";
import { linkExpiry } from "../src/lib/public-waitlist";
import { addDays, localDateTime, toTimestamp } from "../src/lib/time";

const QUARTER = 15 * 60_000;
/** Every day of 2026 and 2027 on which one of these zones changes its clock. Santiago changes at midnight. */
const CHANGE_DAYS = {
  "Europe/Madrid": ["2026-03-29", "2026-10-25", "2027-03-28", "2027-10-31"],
  "America/New_York": ["2026-03-08", "2026-11-01", "2027-03-14", "2027-11-07"],
  "Australia/Lord_Howe": ["2026-04-05", "2026-10-04", "2027-04-04", "2027-10-03"],
  "America/Santiago": ["2026-04-05", "2026-09-06", "2027-04-04", "2027-09-05"],
};
const ZONES = [...Object.keys(CHANGE_DAYS), "Asia/Kathmandu"];
const DAYS = [...new Set(Object.values(CHANGE_DAYS).flat())].sort();

const wall = (instant: number, zone: string) => {
  const { date, time } = localDateTime(new Date(instant), zone);
  return `${date}T${time}`;
};
/** A wall-clock time counted as if it were UTC, to measure the distance between two of them. */
const flat = (local: string) => Date.parse(`${local}:00Z`);

/**
 * What the compatible rule of Temporal and RFC 5545 asks for, worked out from the formatter alone: the instants that
 * read as each wall-clock time, the first of them, and for a time no instant reads as, the instant as far after the
 * last time before the gap as the clock says, which is the time moved forward by the length of the gap.
 */
function expectations(day: string, zone: string) {
  const first = Date.parse(`${addDays(day, -2)}T00:00:00Z`);
  const readings = new Map<string, number[]>();
  for (let t = first; t < first + 5 * 24 * 3_600_000; t += QUARTER) {
    const local = wall(t, zone);
    readings.set(local, [...(readings.get(local) ?? []), t]);
  }
  const out: { date: string; time: string; count: number; instant: number }[] = [];
  let before = { local: "", instant: 0 };
  for (let at = flat(`${addDays(day, -1)}T00:00`); at < flat(`${addDays(day, 2)}T00:00`); at += QUARTER) {
    const local = new Date(at).toISOString().slice(0, 16);
    const instants = readings.get(local) ?? [];
    if (instants.length > 0) before = { local, instant: instants[0]! };
    const instant = instants[0] ?? before.instant + (at - flat(before.local));
    out.push({ date: local.slice(0, 10), time: local.slice(11), count: instants.length, instant });
  }
  return out;
}

describe("toTimestamp around a clock change", () => {
  it.each(ZONES)("%s: every quarter hour of every change day", (zone) => {
    const wrong: string[] = [];
    for (const day of DAYS) {
      for (const { date, time, count, instant } of expectations(day, zone)) {
        const got = toTimestamp(date, time, zone).getTime();
        if (got !== instant) wrong.push(`${date} ${time} (read ${count} times): ${wall(got, zone)}`);
        else if (count > 0) expect(wall(got, zone)).toBe(`${date}T${time}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it.each(Object.entries(CHANGE_DAYS))("%s: the days above do hold skipped and repeated times", (zone, days) => {
    const counts = new Set(days.flatMap((day) => expectations(day, zone).map((e) => e.count)));
    expect([...counts].sort()).toEqual([0, 1, 2]);
  });

  it("takes the next day when the next midnight is skipped, and the first midnight when it repeats", () => {
    const midnight = (night: string, timezone: string) => linkExpiry(night, { timezone, dayChangeTime: "00:00" });
    expect(wall(midnight("2026-09-05", "America/Santiago").getTime(), "America/Santiago")).toBe("2026-09-06T01:00");
    expect(midnight("2026-10-31", "America/Havana").toISOString()).toBe("2026-11-01T04:00:00.000Z");
  });

  it("moves a date by calendar days, not by 24 hours, for the demo agenda", () => {
    // 23:30 on 27 March in Madrid. 24 hours later is 00:30 on the 29th.
    const now = new Date("2027-03-27T22:30:00Z");
    expect(nightAhead(DEMO_TEMPLATE, 1, now)).toBe("2027-03-28");
  });
});
