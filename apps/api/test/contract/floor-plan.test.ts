import { describe, expect, it } from "vitest";
import { daysAhead, newVenue, type Venue } from "./kit";

const DATE = daysAhead(10);
const AT = `/floor?date=${DATE}&time=21:30`;

const seedRoom = () =>
  newVenue({
    services: [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }],
    tables: [
      { id: "1", name: "T1", seats: 4, zone: "Room" },
      { id: "2", name: "T2", seats: 4, zone: "Room" },
      { id: "3", name: "T3", seats: 2, zone: "Bar" },
      { id: "4", name: "T4", seats: 2, zone: "Terrace" },
    ],
  });

async function book(venue: Venue, tables: string[], partySize: number, name: string): Promise<string> {
  const res = await venue.post("/reservations", { date: DATE, time: "21:00", partySize, tables, guest: { name } });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.id;
}

async function plan(venue: Venue, key = venue.read): Promise<Record<string, unknown>[]> {
  const res = await venue.get(AT, key);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.tables;
}

const held = (tables: Record<string, unknown>[]) =>
  tables.map(({ id, occupied, reservationId, partySize, guestName }) => ({ id, occupied, reservationId, partySize, guestName }));

const free = (id: string) => ({ id, occupied: false, reservationId: undefined, partySize: undefined, guestName: undefined });

describe("the floor plan", () => {
  it("is empty for a venue with no tables", async () => {
    const venue = await newVenue({ services: [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }], tables: [] });
    expect(await plan(venue)).toEqual([]);
  });

  it("shows a booking on each table it joins, and nothing on an empty zone or a cancelled booking", async () => {
    const venue = await seedRoom();
    const joined = await book(venue, ["1", "2"], 8, "Ana");
    const cancelled = await book(venue, ["3"], 2, "Ben");
    expect((await venue.post(`/reservations/${cancelled}/cancel`, {})).status).toBe(200);

    const tables = await plan(venue);

    const both = { occupied: true, reservationId: joined, partySize: 8, guestName: "Ana" };
    expect(held(tables)).toEqual([{ id: "1", ...both }, { id: "2", ...both }, free("3"), free("4")]);
    expect(await plan(venue, venue.write)).toEqual(tables);
  });

  it("shows nothing of another venue whose tables have the same ids", async () => {
    const mine = await seedRoom();
    const other = await seedRoom();
    await book(other, ["1", "2"], 8, "Ana");
    await book(other, ["4"], 2, "Ben");

    expect(held(await plan(mine))).toEqual(["1", "2", "3", "4"].map(free));
    expect((await other.get(AT, mine.read)).body.code).toBe("venue_not_found");
  });
});
