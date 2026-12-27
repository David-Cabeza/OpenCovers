import { describe, expect, it } from "vitest";
import { pickCombination, pickInOneZone, type FreeTable } from "../src/lib/table-combination";

// The exhaustive search this replaced, kept as the reference for its answers: fewest tables, then fewest seats,
// then the first set in ascending-seat order.
function reference(free: (FreeTable & { zone?: string })[], partySize: number): string[] | null {
  const sorted = [...free].sort((a, b) => a.seats - b.seats);
  let best: FreeTable[] | null = null;
  let bestSeats = Number.POSITIVE_INFINITY;
  (function search(start: number, chosen: FreeTable[], total: number) {
    if (best && chosen.length > best.length) return;
    if (chosen.some((t) => t.zone !== chosen[0].zone)) return;
    if (total >= partySize) {
      if (best === null || chosen.length < best.length || (chosen.length === best.length && total < bestSeats)) {
        best = chosen.slice();
        bestSeats = total;
      }
      return;
    }
    for (let i = start; i < sorted.length; i++) {
      chosen.push(sorted[i]);
      search(i + 1, chosen, total + sorted[i].seats);
      chosen.pop();
    }
  })(0, [], 0);
  return best === null ? null : (best as FreeTable[]).map((t) => t.id);
}

const tablesOf = (seats: number[]): FreeTable[] => seats.map((s, i) => ({ id: `t${i}`, seats: s }));

// A small seeded generator, so a failure repeats.
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

describe("pickCombination", () => {
  it("prefers one table, then the fewest seats, then the earlier table among equals", () => {
    expect(pickCombination(tablesOf([2, 4, 6]), 3)).toEqual(["t1"]);
    expect(pickCombination(tablesOf([6, 4, 4]), 4)).toEqual(["t1"]);
    expect(pickCombination(tablesOf([4, 4, 4]), 7)).toEqual(["t0", "t1"]);
    expect(pickCombination(tablesOf([2, 2, 4, 6]), 8)).toEqual(["t0", "t3"]);
    expect(pickCombination(tablesOf([3, 5, 2, 4]), 7)).toEqual(["t2", "t1"]);
    expect(pickCombination(tablesOf([8, 2, 2, 2]), 6)).toEqual(["t0"]);
    expect(pickCombination(tablesOf([2, 2, 2]), 7)).toBeNull();
    expect(pickCombination([], 1)).toBeNull();
    expect(pickCombination(tablesOf([2]), 0)).toEqual([]);
  });

  it("answers as the exhaustive search over random sets of tables", () => {
    const next = random(42);
    for (let run = 0; run < 3000; run++) {
      const count = Math.floor(next() * 11);
      const tables = tablesOf(Array.from({ length: count }, () => 1 + Math.floor(next() * 8)));
      const total = tables.reduce((sum, t) => sum + t.seats, 0);
      const partySize = 1 + Math.floor(next() * (total + 3));
      expect(pickCombination(tables, partySize), JSON.stringify({ tables, partySize })).toEqual(
        reference(tables, partySize),
      );
    }
  });

  it("finds a combination among many equal tables quickly", () => {
    const tables = tablesOf(Array.from({ length: 40 }, () => 1));
    const started = performance.now();
    const picked = pickCombination(tables, 20);
    expect(performance.now() - started).toBeLessThan(500);
    expect(picked).toEqual(tables.slice(0, 20).map((t) => t.id));
  });

  it("answers quickly when no combination fits", () => {
    const tables = tablesOf(Array.from({ length: 40 }, () => 1));
    const started = performance.now();
    expect(pickCombination(tables, 41)).toBeNull();
    const even = tablesOf(Array.from({ length: 40 }, () => 2));
    expect(pickCombination(even, 81)).toBeNull();
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("stays fast with many tables of many sizes", () => {
    const next = random(7);
    const tables = tablesOf(Array.from({ length: 200 }, () => 1 + Math.floor(next() * 200)));
    const total = tables.reduce((sum, t) => sum + t.seats, 0);
    const started = performance.now();
    const picked = pickCombination(tables, Math.floor(total / 2));
    expect(performance.now() - started).toBeLessThan(2000);
    const seats = new Map(tables.map((t) => [t.id, t.seats]));
    expect(picked!.reduce((sum, id) => sum + seats.get(id)!, 0)).toBeGreaterThanOrEqual(Math.floor(total / 2));
  });
});

describe("pickInOneZone", () => {
  it("answers as the exhaustive search that skips every set of two zones", () => {
    const next = random(1227);
    let refusedOnlyByZone = 0;
    for (let run = 0; run < 3000; run++) {
      const tables = tablesOf(Array.from({ length: Math.floor(next() * 11) }, () => 1 + Math.floor(next() * 8))).map(
        (table) => ({ ...table, zone: ["", "Sala", "Terraza"][Math.floor(next() * 3)] }),
      );
      const total = tables.reduce((sum, t) => sum + t.seats, 0);
      const partySize = 1 + Math.floor(next() * (total + 3));
      const picked = pickInOneZone(tables, partySize);
      expect(picked, JSON.stringify({ tables, partySize })).toEqual(reference(tables, partySize));
      if (picked === null && total >= partySize) refusedOnlyByZone++;
    }
    expect(refusedOnlyByZone).toBeGreaterThan(100);
  });
});
