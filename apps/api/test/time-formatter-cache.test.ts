import { describe, expect, it } from "vitest";
import { BoundedCache } from "../src/lib/bounded-cache";
import {
  FORMATTER_CACHE_LIMIT,
  formatTime,
  formatterCacheSize,
  isValidTimeZone,
  localDateTime,
  toTimestamp,
} from "../src/lib/time";

describe("BoundedCache", () => {
  it("never holds more than its limit and drops the oldest entry first", () => {
    const cache = new BoundedCache<string, number>(3);
    for (let i = 0; i < 100; i++) cache.set(`k${i}`, i);
    expect(cache.size).toBe(3);
    expect(cache.get("k96")).toBeUndefined();
    expect(cache.get("k97")).toBe(97);
    expect(cache.get("k99")).toBe(99);
  });

  it("replacing a key does not evict another", () => {
    const cache = new BoundedCache<string, number>(2);
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("a", 3);
    expect([cache.get("a"), cache.get("b"), cache.size]).toEqual([3, 2, 2]);
  });

  it("rejects a limit that is not a positive integer", () => {
    expect(() => new BoundedCache(0)).toThrow(RangeError);
    expect(() => new BoundedCache(1.5)).toThrow(RangeError);
  });
});

describe("time-zone formatter cache", () => {
  it("does not take invented zones, and falls back to UTC for them", () => {
    const before = formatterCacheSize();
    for (let i = 0; i < 2000; i++) expect(isValidTimeZone(`Mars/Base${i}`)).toBe(false);
    expect(formatterCacheSize()).toBe(before);
    expect(formatTime(new Date("2027-03-28T10:30:00Z"), "Mars/Base1")).toBe("10:30");
  });

  it("reaches its cap and stays there when a request varies the spelling of valid zones, and keeps answering right", () => {
    const instant = new Date("2027-07-01T12:00:00Z");
    for (let h = -12; h <= 14; h++) {
      for (let m = 0; m < 60; m++) {
        const zone = `${h < 0 ? "-" : "+"}${String(Math.abs(h)).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
        if (isValidTimeZone(zone)) localDateTime(instant, zone);
      }
    }
    expect(formatterCacheSize()).toBe(FORMATTER_CACHE_LIMIT);
    expect(localDateTime(instant, "Europe/Madrid")).toEqual({ date: "2027-07-01", time: "14:00" });
    expect(toTimestamp("2027-03-28", "02:30", "Europe/Madrid").toISOString()).toBe("2027-03-28T01:30:00.000Z");
  });
});
