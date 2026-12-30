import { describe, expect, it } from "vitest";
import type { Reservation } from "@/lib/api";
import { canSit, matches, minutesUntil, unannouncedMinutes } from "./service";

const now = { date: "2026-12-10", time: "23:50" };
const booking = (over: Partial<Reservation> = {}) =>
  ({ date: "2026-12-10", time: "23:55", status: "booked", ...over }) as Reservation;

describe("whether a party can sit now", () => {
  const at2345 = { night: "2026-12-10", date: "2026-12-10", time: "23:45" };
  it.each([
    { says: "of tonight, hours ahead", over: { time: "23:59" }, now: { ...at2345, time: "12:00" }, can: true },
    { says: "of a night that is over", over: { date: "2026-12-08", time: "21:00" }, now: at2345, can: true },
    { says: "30 minutes ahead, after the day change", over: { date: "2026-12-11", time: "00:15" }, now: at2345, can: true },
    { says: "31 minutes ahead, after the day change", over: { date: "2026-12-11", time: "00:16" }, now: at2345, can: false },
    { says: "of tomorrow", over: { date: "2026-12-11", time: "21:00" }, now: at2345, can: false },
    { says: "after midnight of tonight", over: { date: "2026-12-11", serviceDate: "2026-12-10", time: "01:00" }, now: at2345, can: true },
  ])("$says: $can", ({ over, now: clock, can }) => {
    expect(canSit(booking(over), clock)).toBe(can);
  });
});

describe("the service screen's filters", () => {
  it("counts the minutes across midnight", () => {
    expect(minutesUntil(booking({ date: "2026-12-11", time: "00:15" }), now)).toBe(25);
    expect(minutesUntil(booking(), { date: "2026-12-11", time: "00:05" })).toBe(-10);
  });

  it("lists as due the next half hour and a guest just past their time", () => {
    expect(matches(booking(), "soon", now)).toBe(true);
    expect(matches(booking({ time: "23:30" }), "soon", now)).toBe(true);
    expect(matches(booking({ time: "22:00" }), "soon", now)).toBe(false);
    expect(matches(booking({ date: "2026-12-11", time: "01:00" }), "soon", now)).toBe(false);
    expect(matches(booking({ status: "seated" }), "soon", now)).toBe(false);
  });

  it("goes by the announced arrival of a late guest", () => {
    expect(matches(booking({ time: "23:10", lateMinutes: 30 }), "soon", now)).toBe(true);
    expect(matches(booking({ lateMinutes: 15 }), "late", now)).toBe(true);
  });
});

describe("the guests past their time who said nothing", () => {
  const at2100 = { date: "2026-12-10", time: "21:00" };
  const at2101 = { date: "2026-12-10", time: "21:01" };
  const justAfterMidnight = { date: "2026-12-11", time: "00:05" };
  it.each([
    { says: "at its time", over: { time: "21:00" }, now: at2100, minutes: null },
    { says: "one minute past", over: { time: "21:00" }, now: at2101, minutes: 1 },
    { says: "of before midnight, seen after it", over: { time: "23:50" }, now: justAfterMidnight, minutes: 15 },
    { says: "of after midnight, not yet due", over: { date: "2026-12-11", time: "01:00" }, now: at2101, minutes: null },
    { says: "not yet due", over: { time: "22:00" }, now: at2101, minutes: null },
    { says: "seated", over: { time: "20:00", status: "seated" }, now: at2101, minutes: null },
    { says: "attended", over: { time: "20:00", status: "attended" }, now: at2101, minutes: null },
    { says: "cancelled", over: { time: "20:00", status: "cancelled" }, now: at2101, minutes: null },
    { says: "marked as a no-show", over: { time: "20:00", status: "no_show" }, now: at2101, minutes: null },
  ])("$says: $minutes", ({ over, now: clock, minutes }) => {
    expect(unannouncedMinutes(booking(over), clock)).toBe(minutes);
    expect(matches(booking(over), "unannounced", clock)).toBe(minutes !== null);
  });

  it("counts a guest who said they are late once, with those who did", () => {
    const late = booking({ time: "20:00", lateMinutes: 15 });
    expect(matches(late, "late", at2101)).toBe(true);
    expect(matches(late, "unannounced", at2101)).toBe(false);
    expect(unannouncedMinutes(late, at2101)).toBeNull();
  });
});
