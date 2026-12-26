import { afterEach, describe, expect, it } from "vitest";
import { daysAhead, instantAt, needsClock, newVenue, type Reply, resetClock, setClock, type Venue } from "./kit";

const SERVICES = [
  { name: "lunch", openStart: "12:00", openEnd: "16:00" },
  { name: "dinner", openStart: "19:00", openEnd: "23:00" },
];

const seedVenue = () =>
  newVenue({
    services: SERVICES,
    tables: [
      { id: "1", name: "T1", seats: 2 },
      { id: "2", name: "T2", seats: 4 },
      { id: "3", name: "T3", seats: 6 },
    ],
  });

const seedZonedVenue = () =>
  newVenue({
    services: [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }],
    tables: [
      { id: "1", name: "T1", seats: 2, zone: "Terrace" },
      { id: "2", name: "T2", seats: 4, zone: "Terrace" },
      { id: "3", name: "T3", seats: 6, zone: "Lounge" },
    ],
  });

const input = {
  date: daysAhead(10),
  time: "21:00",
  partySize: 2,
  tables: ["1"],
};

const create = (venue: Venue, body: Record<string, unknown> = {}, key = venue.write) =>
  venue.post("/reservations", { ...input, ...body }, { key });

/** For what is seated: a day to come is refused (C156). */
const YESTERDAY = daysAhead(-1);

/** A guest who is here now: the clock goes to the hour given. */
async function walkIn(venue: Venue, body: { time: string } & Record<string, unknown>) {
  await setClock(instantAt(input.date, body.time));
  return venue.post("/reservations/walk-in", { date: input.date, ...body });
}

afterEach(resetClock);

async function created(venue: Venue, body: Record<string, unknown> = {}) {
  const reply = await create(venue, body);
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return reply.body as { id: string; version: number; tables: string[] };
}

function refused(reply: Reply, status: number, code: string) {
  expect({ status: reply.status, code: reply.body.code }).toEqual({ status, code });
}

describe("reservations", () => {
  it("creates a reservation", async () => {
    const venue = await seedVenue();
    const res = await create(venue);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ version: 1, id: expect.any(String) });
  });

  it("rejects an overlapping table and time", async () => {
    const venue = await seedVenue();
    await created(venue);
    refused(await create(venue, { time: "21:30" }), 409, "slot_taken");
  });

  it("rejects a named table for the last hour of the booking that holds it", async () => {
    const venue = await seedVenue();
    await created(venue, { time: "20:00" });
    refused(await create(venue, { time: "21:00" }), 409, "slot_taken");
  });

  it("replays a create with the same idempotency key", async () => {
    const venue = await seedVenue();
    const first = await venue.post("/reservations", input, { idempotencyKey: "k1" });
    const second = await venue.post("/reservations", input, { idempotencyKey: "k1" });
    expect(first.status).toBe(200);
    expect(second).toEqual(first);
  });

  it("rejects a party larger than the tables", async () => {
    const venue = await seedVenue();
    refused(await create(venue, { partySize: 8, tables: ["3"] }), 400, "party_size_too_large");
  });

  it("rejects a time outside service hours", async () => {
    const venue = await seedVenue();
    refused(await create(venue, { time: "17:00" }), 400, "outside_hours");
  });

  it("transitions status and rejects invalid transitions", async () => {
    const venue = await seedVenue();
    const { id } = await created(venue, { date: YESTERDAY });
    const status = (to: string) => venue.post(`/reservations/${id}/status`, { status: to });
    expect((await status("seated")).body).toMatchObject({ id, version: 2 });
    expect((await status("attended")).body).toMatchObject({ id, version: 3 });
    refused(await status("no_show"), 409, "invalid_transition");
  });

  it("cancels and reports already_cancelled", async () => {
    const venue = await seedVenue();
    const { id } = await created(venue);
    const cancel = () => venue.post(`/reservations/${id}/cancel`, undefined);
    expect((await cancel()).status).toBe(200);
    refused(await cancel(), 409, "already_cancelled");
  });

  it.each([
    { done: "attended", steps: ["seated", "attended"] },
    { done: "no_show", steps: ["no_show"] },
  ])("refuses to cancel a visit that is $done, and writes nothing", async ({ steps }) => {
    const venue = await seedVenue();
    const { id } = await created(venue, { date: YESTERDAY });
    for (const status of steps) expect((await venue.post(`/reservations/${id}/status`, { status })).status).toBe(200);
    const stored = async () => [(await venue.get(`/reservations/${id}`)).body, (await venue.get("/events")).body];
    const before = await stored();
    refused(await venue.post(`/reservations/${id}/cancel`, undefined), 409, "invalid_transition");
    expect(await stored()).toEqual(before);
  });

  it("cancels a party that is seated, and repeats the answer of that key", async () => {
    const venue = await seedVenue();
    const { id } = await created(venue, { date: YESTERDAY });
    await venue.post(`/reservations/${id}/status`, { status: "seated" });
    const cancel = () => venue.post(`/reservations/${id}/cancel`, undefined, { idempotencyKey: "leave" });
    const first = await cancel();
    expect(first).toMatchObject({ status: 200, body: { status: "cancelled", tables: [] } });
    expect(await cancel()).toEqual(first);
  });

  it("reads a reservation with its service and time", async () => {
    const venue = await seedVenue();
    const { id } = await created(venue);
    const res = await venue.get(`/reservations/${id}`);
    expect(res.body).toMatchObject({ service: "dinner", time: "21:00", status: "booked" });
  });

  it("lists a principal's reservations only", async () => {
    const venue = await seedVenue();
    const a = await venue.addKey("agent-a", "write");
    const b = await venue.addKey("agent-b", "write");
    expect((await create(venue, { tables: ["1"] }, a)).status).toBe(200);
    expect((await create(venue, { tables: ["2"] }, a)).status).toBe(200);
    expect((await create(venue, { tables: ["3"] }, b)).status).toBe(200);

    const mine = (await venue.get("/reservations", a)).body.reservations as { ownerPrincipal: string }[];
    expect(mine.map((r) => r.ownerPrincipal)).toEqual(["agent-a", "agent-a"]);
  });

  it("reports table occupancy for a floor plan", async () => {
    const venue = await seedVenue();
    await created(venue, { guest: { name: "Ana" } });
    const floor = async (time: string) =>
      (await venue.get(`/floor?date=${input.date}&time=${time}`)).body.tables as { id: string; occupied: boolean; guestName?: string }[];

    const during = await floor("21:30");
    expect(during.find((t) => t.id === "1")?.occupied).toBe(true);
    expect(during.find((t) => t.id === "1")?.guestName).toBe("Ana");
    expect(during.find((t) => t.id === "2")?.occupied).toBe(false);
    expect((await floor("23:00")).find((t) => t.id === "1")?.occupied).toBe(false);
  });

  it("reports pacing (covers vs capacity) per slot", async () => {
    const venue = await seedVenue();
    await created(venue);
    const pacing = (await venue.get(`/pacing?date=${input.date}`)).body.pacing as {
      service: string;
      slots: { time: string; covers: number; capacity: number }[];
    }[];
    const dinner = pacing.find((p) => p.service === "dinner");
    expect(dinner).toBeDefined();
    expect(dinner!.slots.find((s) => s.time === "19:00")?.covers).toBe(0);
    expect(dinner!.slots.find((s) => s.time === "21:00")?.covers).toBe(2);
    expect(dinner!.slots.find((s) => s.time === "21:00")?.capacity).toBe(12);
  });

  it("handles a service that crosses midnight", async () => {
    const venue = await newVenue({
      timezone: "UTC",
      services: [{ name: "dinner", openStart: "18:00", openEnd: "01:00" }],
      tables: [{ id: "1", name: "T1", seats: 2 }],
    });
    const pacing = (await venue.get(`/pacing?date=${input.date}`)).body.pacing as { service: string; slots: { time: string }[] }[];
    const dinner = pacing.find((p) => p.service === "dinner");
    expect(dinner).toBeDefined();
    expect(dinner!.slots.length).toBeGreaterThan(0);
    expect(dinner!.slots[0].time).toBe("18:00");

    const availability = (await venue.get(`/availability?date=${input.date}&partySize=2`)).body.availability;
    expect(availability.dinner).toBeDefined();
    expect(availability.dinner.length).toBeGreaterThan(0);
  });
});

describe("auto-assign tables", () => {
  const assigned = async (venue: Venue, partySize = 2) =>
    [...(await created(venue, { partySize, tables: undefined })).tables].sort();

  it("picks the smallest free table that fits the party", async () => {
    expect(await assigned(await seedVenue())).toEqual(["1"]);
  });

  it("picks a single larger table when the party exceeds the small ones", async () => {
    expect(await assigned(await seedVenue(), 5)).toEqual(["3"]);
  });

  it("combines tables when no single table fits", async () => {
    expect(await assigned(await seedVenue(), 7)).toEqual(["1", "3"]);
  });

  it("skips occupied tables", async () => {
    const venue = await seedVenue();
    await created(venue, { tables: ["1"] });
    expect(await assigned(venue)).toEqual(["2"]);
  });

  it("returns no_suitable_table when every table is taken", async () => {
    const venue = await seedVenue();
    for (const table of ["1", "2", "3"]) await created(venue, { tables: [table] });
    refused(await create(venue, { tables: undefined }), 409, "no_suitable_table");
  });

  it("returns party_size_too_large when the party exceeds the venue capacity", async () => {
    const venue = await seedVenue();
    refused(await create(venue, { partySize: 13, tables: undefined }), 400, "party_size_too_large");
  });
});

describe("zones", () => {
  it("auto-assigns within the requested zone", async () => {
    const venue = await seedZonedVenue();
    expect((await created(venue, { partySize: 4, tables: undefined, zone: "Terrace" })).tables).toEqual(["2"]);
  });

  it("combines tables within the zone", async () => {
    const venue = await seedZonedVenue();
    const { tables } = await created(venue, { partySize: 6, tables: undefined, zone: "Terrace" });
    expect([...tables].sort()).toEqual(["1", "2"]);
  });

  it("rejects explicit tables outside the requested zone", async () => {
    const venue = await seedZonedVenue();
    refused(await create(venue, { tables: ["3"], zone: "Terrace" }), 400, "invalid_request");
  });

  it("stores and returns the zone", async () => {
    const venue = await seedZonedVenue();
    const { id } = await created(venue, { tables: ["1"], zone: "Terrace" });
    expect((await venue.get(`/reservations/${id}`)).body.zone).toBe("Terrace");
  });
});

describe("walk-in", needsClock, () => {
  const seated = async (venue: Venue, body: { time: string } & Record<string, unknown>) => {
    const res = await walkIn(venue, body);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (await venue.get(`/reservations/${res.body.id}`)).body as { status: string; tables: string[] };
  };

  it("seats a guest immediately with explicit tables", async () => {
    const r = await seated(await seedVenue(), { time: "21:00", partySize: 2, tables: ["1"] });
    expect(r).toMatchObject({ status: "seated", tables: ["1"] });
  });

  it("auto-assigns tables when none are provided", async () => {
    const r = await seated(await seedVenue(), { time: "21:00", partySize: 4 });
    expect(r).toMatchObject({ status: "seated", tables: ["2"] });
  });
});

describe("booking rules", () => {
  it("leaves the idempotency key free when a first attempt is refused", async () => {
    const venue = await seedVenue();
    const attempt = () => venue.post("/reservations", input, { idempotencyKey: "k-refused" });
    await venue.configure({ blockedDates: [input.date] });
    refused(await attempt(), 400, "date_blocked");
    await venue.configure({ blockedDates: [] });
    expect((await attempt()).status).toBe(200);
  });

  it("rejects a time off the slot grid", async () => {
    const venue = await seedVenue();
    refused(await create(venue, { time: "19:10" }), 400, "outside_hours");
  });

  it("rejects a time after the last seating", async () => {
    const venue = await seedVenue();
    await venue.configure({ lastSeatingOffsetMinutes: 30 });
    refused(await create(venue, { time: "22:45" }), 400, "outside_hours");
  });

  it("rejects a booking within the lead time", async () => {
    const venue = await seedVenue();
    await venue.configure({ leadTimeMinutes: 30 });
    refused(await create(venue, { date: "2020-01-01" }), 400, "lead_time_violation");
  });

  it("lets a walk-in bypass the slot grid", needsClock, async () => {
    const venue = await seedVenue();
    expect((await walkIn(venue, { time: "19:10", partySize: 2, tables: ["1"] })).status).toBe(200);
  });
});
