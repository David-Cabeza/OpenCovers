// C8: a booking on the nights the clock changes. The calculation behind it is in ../clock-change.test.ts.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { addDays, hasClock, newVenue, nextClockChange, resetClock, setClock, type Venue } from "./kit";

const SPRING = nextClockChange("march");
const AUTUMN = nextClockChange("october");

const seedVenue = () =>
  newVenue({
    services: [{ name: "night", openStart: "20:00", openEnd: "05:00" }],
    tables: ["a", "b", "c", "d"].map((id) => ({ id, name: id, seats: 2 })),
    config: { slotIntervalMinutes: 30, turnTimes: [{ upTo: 20, minutes: 300 }] },
  });

async function post(venue: Venue, path: string, body: Record<string, unknown>) {
  const res = await venue.post(path, body);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body;
}

/** A guest of this one booking, whose first visit is then the instant it starts at. */
const guest = () => ({ name: "Ana", contact: `${randomUUID()}@example.com` });

async function startsAt(venue: Venue, booking: { guest: { guestId: string } }) {
  return (await venue.get(`/guests/${booking.guest.guestId}`)).body.firstVisitAt as string;
}

afterEach(resetClock);

describe("bookings on a clock-change night (C8)", () => {
  // Madrid moves at 01:00Z on both nights.
  it.each([
    ["a time that exists once", SPRING, "01:30", "01:30", `${SPRING}T00:30:00.000Z`],
    ["a skipped time", SPRING, "02:30", "03:30", `${SPRING}T01:30:00.000Z`],
    ["a repeated time", AUTUMN, "02:30", "02:30", `${AUTUMN}T00:30:00.000Z`],
    ["the time after the repeat", AUTUMN, "03:00", "03:00", `${AUTUMN}T02:00:00.000Z`],
  ])("books %s", async (_, date, time, read, instant) => {
    const venue = await seedVenue();
    const created = await post(venue, "/reservations", { date, time, partySize: 2, guest: guest() });
    expect(created).toMatchObject({ date, time: read });
    expect(await startsAt(venue, created)).toBe(instant);
  });

  // Five hours from 23:00 on the eve of the October change end at 03:00, the clock having gone back once.
  it("reads the pacing slots after midnight at their own wall-clock time", async () => {
    const venue = await seedVenue();
    const eve = addDays(AUTUMN, -1);
    await post(venue, "/reservations", { date: eve, time: "23:00", partySize: 4 });
    const { pacing } = (await venue.get(`/pacing?date=${eve}`)).body;
    const covers = Object.fromEntries(pacing[0].slots.map((s: any) => [s.time, s.covers]));
    expect([covers["02:30"], covers["03:00"], covers["03:30"]]).toEqual([4, 0, 0]);
  });

  // 01:30Z on the October change is the second 02:30 in Madrid. Its date and time read back as the first one, an hour ago.
  it.skipIf(!hasClock())("seats a walk-in at the instant it arrives, in the repeated hour too", async () => {
    const venue = await seedVenue();
    await setClock(`${AUTUMN}T01:30:20Z`);
    const seated = await post(venue, "/reservations/walk-in", { partySize: 2, tables: ["d"], guest: guest() });
    expect(seated).toMatchObject({ date: AUTUMN, time: "02:30", status: "seated" });
    expect(await startsAt(venue, seated)).toBe(`${AUTUMN}T01:30:00.000Z`);

    const { tables: plan } = (await venue.get("/floor")).body;
    expect(plan.find((t: any) => t.id === "d")).toMatchObject({ occupied: true, reservationId: seated.id });
  });
});
