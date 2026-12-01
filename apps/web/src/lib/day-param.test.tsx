import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useDayParam } from "./day-param";

// The venue's current night, which the caller gives.
const TONIGHT = "2026-12-01";

const go = (url: string) => window.history.replaceState(null, "", url);

describe("useDayParam", () => {
  beforeEach(() => go("/"));
  afterEach(() => go("/"));

  it("reads a valid date from the address", () => {
    go("/?date=2026-12-06");
    const { result } = renderHook(() => useDayParam(TONIGHT));
    expect(result.current[0]).toBe("2026-12-06");
  });

  it.each(["2026-13-45", "2026-02-30", "garbage", "2026-1-5", ""])("falls back to tonight for %j", (bad) => {
    go(`/?date=${bad}`);
    const { result } = renderHook(() => useDayParam(TONIGHT));
    expect(result.current[0]).toBe(TONIGHT);
  });

  it("defaults to tonight with no param", () => {
    const { result } = renderHook(() => useDayParam(TONIGHT));
    expect(result.current[0]).toBe(TONIGHT);
  });

  it("writes the day to the address without adding history entries", () => {
    const { result } = renderHook(() => useDayParam(TONIGHT));
    const before = window.history.length;
    act(() => result.current[1]("2026-12-07"));
    expect(result.current[0]).toBe("2026-12-07");
    expect(window.location.search).toBe("?date=2026-12-07");
    expect(window.history.length).toBe(before);
  });

  it("removes the param when the day is tonight", () => {
    go("/?date=2026-12-06");
    const { result } = renderHook(() => useDayParam(TONIGHT));
    act(() => result.current[1](TONIGHT));
    expect(window.location.search).toBe("");
    expect(result.current[0]).toBe(TONIGHT);
  });

  it("keeps other params and the hash", () => {
    go("/?section=online#top");
    const { result } = renderHook(() => useDayParam(TONIGHT));
    act(() => result.current[1]("2026-12-06"));
    expect(window.location.search).toBe("?section=online&date=2026-12-06");
    expect(window.location.hash).toBe("#top");
    act(() => result.current[1](TONIGHT));
    expect(window.location.search).toBe("?section=online");
  });

  it("follows the night running while none is picked, and keeps a picked one", () => {
    const { result, rerender } = renderHook((tonight: string) => useDayParam(tonight), { initialProps: TONIGHT });
    rerender("2026-12-02");
    expect(result.current[0]).toBe("2026-12-02");

    act(() => result.current[1]("2026-12-01"));
    rerender("2026-12-03");
    expect(result.current[0]).toBe("2026-12-01");
  });

  it("keeps two consumers in sync", () => {
    const a = renderHook(() => useDayParam(TONIGHT));
    const b = renderHook(() => useDayParam(TONIGHT));
    act(() => a.result.current[1]("2026-12-06"));
    expect(b.result.current[0]).toBe("2026-12-06");
  });
});
