import { describe, expect, it } from "vitest";
import { dateInNight, hasLateService, nightOfDateTime, ofNight } from "./night";

const NIGHT = "2026-12-25";
const NEXT = "2026-12-26";
const AFTER = "2026-12-27";

describe("a time and its night", () => {
  it("puts a time before the day change on the next calendar date of its night", () => {
    expect(dateInNight(NIGHT, "00:00", "05:00")).toBe(NEXT);
    expect(dateInNight(NIGHT, "00:30", "05:00")).toBe(NEXT);
    expect(dateInNight(NIGHT, "04:59", "05:00")).toBe(NEXT);
    expect(dateInNight(NIGHT, "05:00", "05:00")).toBe(NIGHT);
    expect(dateInNight(NIGHT, "23:59", "05:00")).toBe(NIGHT);
    expect(dateInNight("2026-12-31", "00:30", "05:00")).toBe("2027-01-01");
  });

  it("reads the night back from the date and time", () => {
    expect(nightOfDateTime(NEXT, "00:30", "05:00")).toBe(NIGHT);
    expect(nightOfDateTime(NEXT, "05:00", "05:00")).toBe(NEXT);
  });

  it("keeps calendar days when the day changes at 00:00", () => {
    expect(dateInNight(NIGHT, "00:00", "00:00")).toBe(NIGHT);
    expect(nightOfDateTime(NIGHT, "00:30", "00:00")).toBe(NIGHT);
  });
});

describe("whether a venue's day headers are nights", () => {
  const service = (openStart: string, openEnd: string) => [{ openStart, openEnd }];

  it("is so with a service that runs past midnight or opens before the day change", () => {
    expect(hasLateService(service("19:00", "01:00"), "05:00")).toBe(true);
    expect(hasLateService(service("00:00", "03:00"), "05:00")).toBe(true);
    expect(hasLateService(service("04:00", "11:00"), "05:00")).toBe(true);
  });

  it("is not so with daytime services, one that closes at midnight, or a day change at 00:00", () => {
    expect(hasLateService(service("13:00", "16:00"), "05:00")).toBe(false);
    expect(hasLateService(service("19:00", "00:00"), "05:00")).toBe(false);
    expect(hasLateService(service("19:00", "01:00"), "00:00")).toBe(false);
    expect(hasLateService([], "05:00")).toBe(false);
  });
});

describe("the times of a night", () => {
  const at = (date: string, time: string) => ({ date, time });

  it("takes a service that opens before the day change from the next day's grid, and not from its own", () => {
    const own: [string, { date: string; time: string }[]][] = [
      ["dinner", [at(NIGHT, "23:30"), at(NEXT, "00:30")]],
      ["late", [at(NIGHT, "00:00"), at(NIGHT, "00:30")]],
    ];
    const next: typeof own = [
      ["dinner", [at(NEXT, "23:30"), at(AFTER, "00:30")]],
      ["late", [at(NEXT, "00:00"), at(NEXT, "00:30")]],
    ];

    expect(ofNight(NIGHT, "05:00", own, next)).toEqual([
      ["dinner", [at(NIGHT, "23:30"), at(NEXT, "00:30")]],
      ["late", [at(NEXT, "00:00"), at(NEXT, "00:30")]],
    ]);
  });

  it("keeps the tail of a service that runs past the day change under the day it opens, and each time once", () => {
    const own: [string, { date: string; time: string }[]][] = [["club", [at(NIGHT, "23:00"), at(NEXT, "05:30")]]];
    const next: typeof own = [["club", [at(NEXT, "23:00"), at(AFTER, "05:30")]]];

    expect(ofNight(NIGHT, "05:00", own, next)).toEqual([["club", [at(NIGHT, "23:00"), at(NEXT, "05:30")]]]);
  });

  it("joins one service's two halves of a night in time order", () => {
    const own: [string, { date: string; time: string }[]][] = [["breakfast", [at(NIGHT, "04:30"), at(NIGHT, "05:00")]]];
    const next: typeof own = [["breakfast", [at(NEXT, "04:30"), at(NEXT, "05:00")]]];

    expect(ofNight(NIGHT, "05:00", own, next)).toEqual([["breakfast", [at(NIGHT, "05:00"), at(NEXT, "04:30")]]]);
  });

  it("leaves a service the day has no times for as it came", () => {
    expect(ofNight(NIGHT, "05:00", [["dinner", []]], [])).toEqual([["dinner", []]]);
  });
});
