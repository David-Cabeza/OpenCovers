import { describe, expect, it } from "vitest";
import type { Reservation } from "@/lib/api";
import { canSit, matches, minutesUntil } from "./service";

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
