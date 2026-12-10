import { describe, expect, it } from "vitest";
import type { Reservation } from "@/lib/api";
import { matches, minutesUntil } from "./service";

const now = { date: "2026-12-10", time: "23:50" };
const booking = (over: Partial<Reservation> = {}) =>
  ({ date: "2026-12-10", time: "23:55", status: "booked", ...over }) as Reservation;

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
