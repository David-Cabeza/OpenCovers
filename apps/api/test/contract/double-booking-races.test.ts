// C1: writes that claim the same tables at the same time. No table is ever booked twice, and no request is refused
// while a table is free.
import { describe, expect, it } from "vitest";
import { daysAhead, newVenue, type Venue } from "./kit";

const DATE = daysAhead(10);
const ROUNDS = 8;

const makeVenue = (tableCount: number) =>
  newVenue({
    services: [{ name: "dinner", openStart: "20:00", openEnd: "23:00" }],
    tables: Array.from({ length: tableCount }, (_, i) => ({ id: `t${i}`, name: `T${i}`, seats: 4 })),
  });

const book = (venue: Venue, body: Record<string, unknown> = {}) =>
  venue.post("/reservations", { date: DATE, time: "20:00", partySize: 2, ...body });

async function held(venue: Venue) {
  const { reservations } = (await venue.get(`/agenda?date=${DATE}`)).body as { reservations: { tables: string[] }[] };
  return { reservations: reservations.length, tables: new Set(reservations.flatMap((r) => r.tables)).size };
}

describe("two creates for one table", () => {
  it("double-books at most once under concurrency", async () => {
    const venue = await makeVenue(1);
    const results = await Promise.all([book(venue, { tables: ["t0"] }), book(venue, { tables: ["t0"] })]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.body.code === "slot_taken")).toHaveLength(1);
    expect(await held(venue)).toEqual({ reservations: 1, tables: 1 });
  });
});

describe("concurrent auto-assign", () => {
  const race = (venue: Venue) => Promise.all([0, 1, 2, 3].map((n) => book(venue, { guest: { name: `Guest ${n}` } })));

  it("books every request when there are as many free tables as requests", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const venue = await makeVenue(4);
      const results = await race(venue);
      expect(results.filter((r) => r.body.code === "slot_taken")).toEqual([]);
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      expect(await held(venue)).toEqual({ reservations: 4, tables: 4 });
    }
  });

  it("books exactly the free tables and refuses the rest once the tables are gone", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const venue = await makeVenue(2);
      const results = await race(venue);
      expect(results.filter((r) => r.status === 200)).toHaveLength(2);
      expect(results.filter((r) => r.status !== 200).map((r) => r.body.code)).toEqual(["no_suitable_table", "no_suitable_table"]);
      expect(await held(venue)).toEqual({ reservations: 2, tables: 2 });
    }
  });
});
