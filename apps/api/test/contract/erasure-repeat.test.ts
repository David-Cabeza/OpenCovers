// C5: an erasure takes no Idempotency-Key, so what a second call does depends on what the first one named.
import { describe, expect, it } from "vitest";
import { daysAhead, newVenue, type Venue } from "./kit";

const DATE = daysAhead(5);
const CONTACT = "ana@example.com";

const seedVenue = () =>
  newVenue({
    services: [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }],
    tables: ["1", "2", "3"].map((id) => ({ id, name: `T${id}`, seats: 2 })),
  });

async function book(venue: Venue) {
  const res = await venue.post("/reservations", { date: DATE, time: "21:00", partySize: 2, guest: { name: "Ana", contact: CONTACT } });
  expect(res.status).toBe(200);
  return res.body as { id: string; guest: { guestId: string } };
}

const erase = async (venue: Venue, body: Record<string, unknown>) => {
  const res = await venue.asAdmin<{ erasedReservations: number }>("/erasure", { method: "POST", body });
  expect(res.status).toBe(200);
  return res.body.erasedReservations;
};

async function nameOn(venue: Venue, id: string) {
  const res = await venue.get<{ guest?: { name?: string } }>(`/reservations/${id}`);
  expect(res.status).toBe(200);
  return res.body.guest?.name ?? "";
}

describe("a second erasure call", () => {
  it("by guest record id erases nothing, also after the same contact booked again", async () => {
    const venue = await seedVenue();
    const { guest } = await book(venue);
    expect(await erase(venue, { guestId: guest.guestId })).toBe(1);
    const later = await book(venue);

    expect(await erase(venue, { guestId: guest.guestId })).toBe(0);
    expect(await nameOn(venue, later.id)).toBe("Ana");
  });

  it.each([
    ["principal", { principal: "writer" }],
    ["contact", { guestId: CONTACT }],
  ])("by %s also erases what was booked since the first", async (_, who) => {
    const venue = await seedVenue();
    await book(venue);
    expect(await erase(venue, who)).toBe(1);
    const later = await book(venue);

    expect(await erase(venue, who)).toBe(1);
    expect(await nameOn(venue, later.id)).toBe("");
  });
});
