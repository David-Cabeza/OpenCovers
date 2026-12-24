import { afterEach, describe, expect, it, vi } from "vitest";
import { addDays, rememberingOffsets, toTime, toTimestamp } from "../src/lib/time";

afterEach(() => vi.restoreAllMocks());

// Both clock changes of 2027 for each, among them a zone half an hour off and one that moves by half an hour.
const CHANGES: [zone: string, dates: string[]][] = [
  ["Europe/Madrid", ["2027-03-28", "2027-10-31"]],
  ["America/St_Johns", ["2027-03-14", "2027-11-07"]],
  ["Australia/Lord_Howe", ["2027-04-04", "2027-10-03"]],
  ["Australia/Adelaide", ["2027-04-04", "2027-10-03"]],
];

describe("offsets remembered for one read", () => {
  it("give the instants that fresh ones give, around every clock change", () => {
    const offsets = rememberingOffsets();
    for (const [zone, dates] of CHANGES) {
      for (const date of dates.flatMap((change) => [-2, -1, 0, 1, 2].map((days) => addDays(change, days)))) {
        for (let minute = 0; minute < 24 * 60; minute += 15) {
          const time = toTime(minute);
          expect(toTimestamp(date, time, zone, offsets), `${zone} ${date} ${time}`).toEqual(toTimestamp(date, time, zone));
        }
      }
    }
  });

  it("are read once by their reader, and again by the next one", () => {
    const reads = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    const readsOf = (offsets: ReturnType<typeof rememberingOffsets>) => {
      reads.mockClear();
      toTimestamp("2027-06-12", "21:00", "Europe/Madrid", offsets);
      return reads.mock.calls.length;
    };
    const first = rememberingOffsets();

    const fresh = readsOf(first);
    expect(fresh).toBeGreaterThan(0);
    expect(readsOf(first)).toBe(0);
    expect(readsOf(rememberingOffsets())).toBe(fresh);
  });
});
