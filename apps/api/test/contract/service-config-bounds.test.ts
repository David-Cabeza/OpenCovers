// C8: what a write of a service time or of the slot interval takes. What a bad value already stored does, and the
// database's own checks, take writes the API refuses: ../service-config-bounds.test.ts.
import { describe, expect, it } from "vitest";
import { needsAdminKey, newVenue, request, type Venue } from "./kit";

const seedVenue = (services: { name: string; openStart: string; openEnd: string }[], slotIntervalMinutes = 15) =>
  newVenue({ services, tables: [{ id: "1", name: "T1", seats: 4 }], config: { slotIntervalMinutes } });

const read = async (venue: Venue, route: "/services" | "/config") => (await venue.get(route)).body;

describe("a service time and the slot interval are bounded on write (C8)", () => {
  it("refuses a service time that is not HH:MM from 00:00 to 23:59 and stores nothing", async () => {
    const venue = await seedVenue([{ name: "lunch", openStart: "13:00", openEnd: "16:30" }]);
    const write = (body: unknown) => venue.asAdmin("/services", { method: "POST", body });
    const before = await read(venue, "/services");
    for (const [openStart, openEnd] of [
      ["Infinity:00", "23:00"],
      ["19:00", "Infinity:00"],
      ["24:00", "23:00"],
      ["19:00", "24:00"],
      ["9:00", "12:00"],
      ["19:00:00", "23:00"],
      ["19:60", "23:00"],
      ["", "23:00"],
      [1900, "23:00"],
      [null, "23:00"],
    ]) {
      for (const name of ["lunch", "dinner"]) {
        const res = await write({ name, openStart, openEnd });
        expect(res.status, `${name} ${openStart}-${openEnd}`).toBe(400);
        expect(res.body.code).toBe("invalid_request");
      }
    }
    expect(await read(venue, "/services")).toEqual(before);

    expect((await write({ name: "late", openStart: "23:59", openEnd: "00:00" })).status).toBe(200);
  });

  it("refuses a slot interval outside 5 to 240 and saves none of the fields", async () => {
    const venue = await seedVenue([], 30);
    const put = (body: unknown) => venue.asAdmin("/config", { method: "PUT", body });
    for (const slotIntervalMinutes of [0, -15, 4, 241, 7.5, null, "15", true]) {
      const res = await put({ slotIntervalMinutes, overbookingCeiling: 3 });
      expect(res.status, String(slotIntervalMinutes)).toBe(400);
      expect(res.body.code).toBe("invalid_request");
    }
    expect(await read(venue, "/config")).toMatchObject({ slotIntervalMinutes: 30, overbookingCeiling: 0 });

    for (const slotIntervalMinutes of [5, 240]) {
      expect((await put({ slotIntervalMinutes })).status).toBe(200);
      expect((await read(venue, "/config")).slotIntervalMinutes).toBe(slotIntervalMinutes);
    }
    expect((await put({ overbookingCeiling: 1 })).status).toBe(200);
    expect((await read(venue, "/config")).slotIntervalMinutes).toBe(240);
  });
});

it("takes configuration and a service from an admin key", needsAdminKey, async () => {
  const venue = await seedVenue([]);
  const key = await venue.adminKey();
  const path = `/v1/venues/${venue.id}`;
  const config = await request(`${path}/config`, { key, method: "PUT", body: { slotIntervalMinutes: 30 } });
  expect(config.status).toBe(200);
  const service = await request(`${path}/services`, { key, body: { name: "lunch", openStart: "13:00", openEnd: "16:00" } });
  expect(service.status).toBe(200);
  expect((await read(venue, "/config")).slotIntervalMinutes).toBe(30);
  expect(await read(venue, "/services")).toMatchObject({ services: [{ name: "lunch", openStart: "13:00", openEnd: "16:00" }] });
});
