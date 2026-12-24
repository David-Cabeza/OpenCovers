// The night of an instant (ADR-0031), as a calculation. The day-change time and `serviceDate` on the answers are in
// contract/service-night.test.ts.
import { describe, expect, it } from "vitest";
import { nightOf, nightRange } from "../src/lib/time";

describe("the night of an instant", () => {
  // Each instant is written as its offset from UTC puts it, so the expected night does not come from the code.
  it.each([
    ["Europe/Madrid", "2026-12-26T00:30+01:00", "2026-12-25"],
    ["Europe/Madrid", "2026-12-26T04:59+01:00", "2026-12-25"],
    ["Europe/Madrid", "2026-12-26T05:00+01:00", "2026-12-26"],
    ["Asia/Kolkata", "2027-01-01T00:00+05:30", "2026-12-31"],
    ["Pacific/Auckland", "2026-12-26T04:59+13:00", "2026-12-25"],
    ["Pacific/Auckland", "2026-12-26T05:00+13:00", "2026-12-26"],
    ["America/New_York", "2026-12-25T23:30-05:00", "2026-12-25"],
    ["America/New_York", "2026-12-26T04:59-05:00", "2026-12-25"],
    ["America/New_York", "2026-12-26T05:00-05:00", "2026-12-26"],
    ["Pacific/Honolulu", "2027-03-01T00:30-10:00", "2027-02-28"],
  ])("%s %s belongs to %s", (timezone, instant, night) => {
    expect(nightOf(new Date(instant), "05:00", timezone)).toBe(night);
  });

  it("is the calendar date with a day-change time of 00:00", () => {
    expect(nightOf(new Date("2026-12-26T00:00+01:00"), "00:00", "Europe/Madrid")).toBe("2026-12-26");
    expect(nightOf(new Date("2026-12-25T23:59-05:00"), "00:00", "America/New_York")).toBe("2026-12-25");
  });

  it.each([
    ["Europe/Madrid", "2026-12-25", "2026-12-25T05:00+01:00", "2026-12-26T05:00+01:00"],
    ["America/New_York", "2026-12-25", "2026-12-25T05:00-05:00", "2026-12-26T05:00-05:00"],
    // The clock changes inside these two nights: 23 and 25 hours.
    ["Europe/Madrid", "2027-03-27", "2027-03-27T05:00+01:00", "2027-03-28T05:00+02:00"],
    ["Europe/Madrid", "2026-10-24", "2026-10-24T05:00+02:00", "2026-10-25T05:00+01:00"],
  ])("%s night %s runs from %s to %s", (timezone, night, start, end) => {
    expect(nightRange(night, "05:00", timezone)).toEqual({ start: new Date(start), end: new Date(end) });
  });
});
