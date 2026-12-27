export interface FreeTable {
  id: string;
  seats: number;
}

/** Two spellings of a zone that differ only in spaces are one zone to the engine, as they are to whoever reads them. */
const zoneKey = (zone: string) => zone.trim().replace(/\s+/g, " ");

/**
 * The free tables of one zone that seat `partySize`, or null when no zone seats it alone (C127). Tables without a zone
 * count as one zone. Among the zones that seat it, the choice of `pickCombination` over all their sets.
 */
export function pickInOneZone(free: (FreeTable & { zone: string })[], partySize: number): string[] | null {
  const sorted = [...free].sort((a, b) => a.seats - b.seats);
  const rank = new Map(sorted.map((table, i) => [table.id, i]));
  const zones = new Map<string, FreeTable[]>();
  for (const table of sorted) {
    const key = zoneKey(table.zone);
    const zone = zones.get(key);
    if (zone) zone.push(table);
    else zones.set(key, [table]);
  }
  let best: number[] | null = null;
  for (const zone of zones.values()) {
    const picked = pickCombination(zone, partySize)?.map((id) => rank.get(id)!);
    if (picked && (best === null || comesFirst(picked, best, sorted))) best = picked;
  }
  return best && best.map((i) => sorted[i].id);
}

/** Whether set `a` goes before `b`: fewer tables, then fewer seats, then the first in `sorted`, table by table. */
function comesFirst(a: number[], b: number[], sorted: FreeTable[]): boolean {
  if (a.length !== b.length) return a.length < b.length;
  const seats = (set: number[]) => set.reduce((sum, i) => sum + sorted[i].seats, 0);
  const more = seats(a) - seats(b);
  if (more !== 0) return more < 0;
  const at = a.findIndex((rank, i) => rank !== b[i]);
  return a[at] < b[at];
}

/**
 * The free tables that seat `partySize`: the fewest tables, then the fewest seats among those. Among sets that tie
 * on both, the one first in the order of `free` sorted by ascending seats (a stable sort), compared table by table.
 * The ids come in that order. Null when no set of free tables seats the party.
 *
 * It runs in time and memory bounded by (number of distinct seat counts) x (partySize + largest table), not by the
 * number of subsets. Tables of equal seats form one group, and a dynamic programme over the groups records, for
 * every seat total up to that bound, the fewest tables that make it exactly. The bound holds the answer: with k the
 * fewest tables that seat the party, every k - 1 tables seat fewer than `partySize`, so the least total of k tables
 * that seats the party is below `partySize` plus the largest table (swap one table at a time from the k smallest to
 * the k largest: each swap adds at most one table's seats).
 */
export function pickCombination(free: FreeTable[], partySize: number): string[] | null {
  if (partySize <= 0) return [];
  const sorted = [...free].sort((a, b) => a.seats - b.seats);
  const groups: { seats: number; ids: string[] }[] = [];
  for (const table of sorted) {
    const last = groups[groups.length - 1];
    if (last && last.seats === table.seats) last.ids.push(table.id);
    else groups.push({ seats: table.seats, ids: [table.id] });
  }
  const freeSeats = sorted.reduce((sum, t) => sum + Math.max(t.seats, 0), 0);
  if (freeSeats < partySize) return null;
  const cap = Math.min(freeSeats, partySize + sorted[sorted.length - 1].seats - 1);
  const width = cap + 1;
  const NONE = 0xffffffff;

  // fewest[d][s]: the fewest tables of groups d and after whose seats total exactly s; NONE when none do.
  const fewest: Uint32Array[] = new Array(groups.length + 1);
  fewest[groups.length] = new Uint32Array(width).fill(NONE);
  fewest[groups.length][0] = 0;
  for (let d = groups.length - 1; d >= 0; d--) {
    const next = fewest[d + 1];
    const row = new Uint32Array(next);
    const { seats, ids } = groups[d];
    if (seats > 0) {
      for (let s = seats; s < width; s++) {
        let best = row[s];
        for (let t = 1; t <= ids.length && t * seats <= s; t++) {
          const rest = next[s - t * seats];
          if (rest !== NONE && rest + t < best) best = rest + t;
        }
        row[s] = best;
      }
    }
    fewest[d] = row;
  }

  let count = NONE;
  let total = -1;
  for (let s = partySize; s < width; s++) {
    if (fewest[0][s] < count) {
      count = fewest[0][s];
      total = s;
    }
  }
  if (count === NONE) return null;

  // Rebuild the set from the first group on, taking as many of each group's first tables as still leaves a set of
  // exactly the remaining count and total. More tables from an earlier group put a smaller table first. No later
  // groups can make the rest with fewer tables: that would seat the party with fewer than `count`.
  const picked: string[] = [];
  let left = count;
  let seatsLeft = total;
  for (let d = 0; d < groups.length && left > 0; d++) {
    const { seats, ids } = groups[d];
    const most = seats > 0 ? Math.min(ids.length, left, Math.floor(seatsLeft / seats)) : 0;
    for (let t = most; t >= 0; t--) {
      if (fewest[d + 1][seatsLeft - t * seats] === left - t) {
        picked.push(...ids.slice(0, t));
        left -= t;
        seatsLeft -= t * seats;
        break;
      }
    }
  }
  return picked;
}
