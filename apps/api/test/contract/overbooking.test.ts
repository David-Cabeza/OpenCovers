// C24: a venue's ceiling for bookings without tables.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  daysAhead,
  instantAt,
  needsAdminKey,
  needsClock,
  newVenue,
  request,
  resetClock,
  setClock,
  type Reply,
  type Venue,
  type VenueSpec,
} from "./kit";

interface Reservation {
  id: string;
  venueId: string;
  date: string;
  time: string;
  service: string;
  partySize: number;
  tables: string[];
  zone: string | null;
  status: "booked" | "seated" | "attended" | "no_show" | "cancelled";
  version: number;
  undoTo: "booked" | "seated" | null;
}

interface Config {
  overbookingCeiling: number;
  slotIntervalMinutes: number;
}

interface AvailabilityReply {
  availability: Record<string, { date: string; time: string; available: boolean; type: string }[]>;
}

const service = { name: "Dinner", openStart: "08:00", openEnd: "23:30" };
type Tables = VenueSpec["tables"];

async function makeVenue(
  overbookingCeiling = 0,
  tables: Tables = [{ id: "t", name: "Table", seats: 4, zone: "main" }],
) {
  return newVenue({ services: [service], tables, config: { overbookingCeiling } });
}

function create(venue: Venue, date: string, time: string, partySize: number, extra: Record<string, unknown> = {}) {
  return venue.post<Reservation>("/reservations", { date, time, partySize, ...extra });
}

function walkIn(venue: Venue, date: string, time: string, partySize: number) {
  return venue.post<Reservation>("/reservations/walk-in", { date, time, partySize });
}

function modify(venue: Venue, id: string, body: Record<string, unknown>) {
  return venue.post<Reservation>(`/reservations/${id}/modify`, body);
}

function reservation(venue: Venue, id: string) {
  return venue.get<Reservation>(`/reservations/${id}`);
}

async function ok<T>(pending: Promise<Reply<T>>): Promise<T> {
  const reply = await pending;
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return reply.body;
}

async function expectError<T>(pending: Promise<Reply<T>>, code: string, status: number) {
  const reply = await pending;
  expect(reply.status, JSON.stringify(reply.body)).toBe(status);
  expect((reply.body as unknown as { code?: string }).code).toBe(code);
}

async function isAvailable(venue: Venue, date: string, time: string, partySize: number) {
  const body = await ok(
    venue.get<AvailabilityReply>(`/availability?date=${date}&partySize=${partySize}`),
  );
  for (const entries of Object.values(body.availability)) {
    const slot = entries.find((entry) => entry.date === date && entry.time === time);
    if (slot) return slot.available;
  }
  throw new Error(`No availability slot for ${date} ${time}`);
}

async function isExplainedAvailable(venue: Venue, date: string, time: string, partySize: number) {
  const body = await ok(
    venue.get<{ available: boolean }>(
      `/availability/explain?date=${date}&time=${time}&partySize=${partySize}`,
    ),
  );
  return body.available;
}

afterEach(() => {
  resetClock();
});

describe("the overbooking ceiling (C24)", () => {
  it("validates the ceiling, preserves config on failure, and restricts writes to admins", async () => {
    const venue = await newVenue({ services: [service], tables: [] });
    const initial = await ok(venue.get<Config>("/config"));
    expect(initial.overbookingCeiling).toBe(0);

    const attempted = { overbookingCeiling: 4, slotIntervalMinutes: 30 };
    await expectError(venue.post("/config", attempted, { method: "PUT" }), "forbidden", 403);
    await expectError(
      request(`/v1/venues/${venue.id}/config`, {
        key: venue.read,
        method: "PUT",
        body: attempted,
      }),
      "forbidden",
      403,
    );
    expect(await ok(venue.get<Config>("/config"))).toMatchObject({
      overbookingCeiling: 0,
      slotIntervalMinutes: initial.slotIntervalMinutes,
    });

    const upper = await venue.asAdmin<Config>("/config", {
      method: "PUT",
      body: { overbookingCeiling: 1000 },
    });
    expect(upper.status, JSON.stringify(upper.body)).toBe(200);
    expect(upper.body.overbookingCeiling).toBe(1000);

    const invalid: unknown[] = [-1, 1001, 1.5, "4", null];
    for (const value of invalid) {
      await expectError(
        venue.asAdmin("/config", {
          method: "PUT",
          body: { overbookingCeiling: value, slotIntervalMinutes: 30 },
        }),
        "invalid_request",
        400,
      );
      const current = await ok(venue.get<Config>("/config"));
      expect(current.overbookingCeiling).toBe(1000);
      expect(current.slotIntervalMinutes).toBe(initial.slotIntervalMinutes);
    }

    const zero = await venue.asAdmin<Config>("/config", {
      method: "PUT",
      body: { overbookingCeiling: 0 },
    });
    expect(zero.status, JSON.stringify(zero.body)).toBe(200);
    expect(zero.body.overbookingCeiling).toBe(0);
  });

  it("is set by an admin key", needsAdminKey, async () => {
    const venue = await makeVenue();
    const saved = await venue.post<Config>("/config", { overbookingCeiling: 5 }, { method: "PUT", key: await venue.adminKey() });
    expect([saved.status, saved.body.overbookingCeiling]).toEqual([200, 5]);
  });

  it("rejects table-less creates and releases when the ceiling is zero", async () => {
    const venue = await makeVenue();
    const date = daysAhead(2);
    const earlier = await ok(create(venue, date, "18:00", 4));
    await ok(create(venue, date, "20:00", 4));

    await expectError(create(venue, date, "20:30", 4), "no_suitable_table", 409);
    await expectError(modify(venue, earlier.id, { tables: [] }), "no_suitable_table", 409);

    const unchanged = await ok(reservation(venue, earlier.id));
    expect(unchanged.tables).toEqual(["t"]);
    expect(unchanged.time).toBe("18:00");
  });

  it("admits an exact-ceiling create as version-one booked state without an allocation", async () => {
    const venue = await makeVenue(4);
    const date = daysAhead(2);
    const blocker = await ok(create(venue, date, "20:00", 2));
    const overbooked = await ok(create(venue, date, "20:30", 4));

    expect(overbooked.status).toBe("booked");
    expect(overbooked.version).toBe(1);
    expect(overbooked.tables).toEqual([]);
    await expectError(create(venue, date, "20:45", 1), "no_suitable_table", 409);

    await ok(venue.post<Reservation>(`/reservations/${blocker.id}/cancel`, {}));
    const allocated = await ok(create(venue, date, "20:45", 4, { tables: ["t"] }));
    expect(allocated.tables).toEqual(["t"]);
    expect((await ok(reservation(venue, overbooked.id))).tables).toEqual([]);
  });

  it("ignores non-overlapping windows and sums every overlapping table-less booking", async () => {
    const venue = await makeVenue(4);
    const date = daysAhead(2);
    await ok(create(venue, date, "18:00", 4));
    const first = await ok(create(venue, date, "18:15", 4));
    expect(first.tables).toEqual([]);

    await ok(create(venue, date, "20:30", 4));
    const second = await ok(create(venue, date, "20:30", 4));
    expect(second.tables).toEqual([]);

    await venue.configure({ overbookingCeiling: 8 });
    await expectError(create(venue, date, "20:00", 4), "no_suitable_table", 409);
  });

  it("stops counting a cancelled booking and reports invalid_transition before table_required", async () => {
    const venue = await makeVenue(4);
    const date = daysAhead(2);
    await ok(create(venue, date, "20:00", 4));
    const overbooked = await ok(create(venue, date, "20:30", 4));
    const cancelled = await ok(venue.post<Reservation>(`/reservations/${overbooked.id}/cancel`, {}));
    expect(cancelled.status).toBe("cancelled");

    await expectError(
      venue.post(`/reservations/${overbooked.id}/status`, { status: "seated" }),
      "invalid_transition",
      409,
    );
    expect((await ok(reservation(venue, overbooked.id))).version).toBe(cancelled.version);

    const replacement = await ok(create(venue, date, "20:45", 4));
    expect(replacement.tables).toEqual([]);
  });

  it("counts a seated booking left without tables and stops counting it at attended", needsClock, async () => {
    const venue = await makeVenue(4, [
      { id: "a", name: "A", seats: 4, zone: "A" },
      { id: "b", name: "B", seats: 4, zone: "B" },
    ]);
    const date = daysAhead(2);
    await setClock(instantAt(date, "20:00"));

    const seatedBooking = await ok(create(venue, date, "20:00", 4, { tables: ["a"] }));
    await ok(create(venue, date, "20:00", 4, { tables: ["b"] }));
    const seated = await ok(
      venue.post<Reservation>(`/reservations/${seatedBooking.id}/status`, { status: "seated" }),
    );
    await ok(venue.asAdmin("/tables/a", { method: "DELETE" }));

    const withoutTable = await ok(reservation(venue, seatedBooking.id));
    expect(withoutTable.status).toBe("seated");
    expect(withoutTable.tables).toEqual([]);
    expect(withoutTable.version).toBe(seated.version);

    expect(await isAvailable(venue, date, "20:30", 4)).toBe(false);
    expect(await isExplainedAvailable(venue, date, "20:30", 4)).toBe(false);
    await expectError(create(venue, date, "20:30", 4), "no_suitable_table", 409);

    await ok(
      venue.post<Reservation>(`/reservations/${seatedBooking.id}/status`, { status: "attended" }),
    );
    expect(await isAvailable(venue, date, "20:30", 4)).toBe(true);
    expect(await isExplainedAvailable(venue, date, "20:30", 4)).toBe(true);
    const admitted = await ok(create(venue, date, "20:30", 4));
    expect(admitted.tables).toEqual([]);
  });

  it("preserves party_size_too_large and slot_taken above zero", async () => {
    const venue = await makeVenue(1000);
    const date = daysAhead(2);

    await expectError(create(venue, date, "20:00", 5), "party_size_too_large", 400);
    await ok(create(venue, date, "20:00", 4));
    await expectError(
      create(venue, date, "20:30", 2, { tables: ["t"] }),
      "slot_taken",
      409,
    );
  });

  it("never uses the ceiling to admit a walk-in without a table", needsClock, async () => {
    const venue = await makeVenue(1000);
    const date = daysAhead(2);
    await setClock(instantAt(date, "20:00"));

    const seated = await ok(walkIn(venue, date, "20:00", 4));
    expect(seated.status).toBe("seated");
    expect(seated.tables).toEqual(["t"]);
    await expectError(walkIn(venue, date, "20:30", 4), "no_suitable_table", 409);
  });

  it("makes availability and its explanation agree with creates", async () => {
    const venue = await makeVenue();
    const date = daysAhead(2);
    const blocker = await ok(create(venue, date, "20:00", 4));

    expect(await isAvailable(venue, date, "20:00", 4)).toBe(false);
    expect(await isExplainedAvailable(venue, date, "20:00", 4)).toBe(false);

    await venue.configure({ overbookingCeiling: 4 });
    expect(await isAvailable(venue, date, "20:00", 4)).toBe(true);
    expect(await isExplainedAvailable(venue, date, "20:00", 4)).toBe(true);
    const overbooked = await ok(create(venue, date, "20:00", 4));
    expect(overbooked.tables).toEqual([]);

    expect(await isAvailable(venue, date, "20:00", 1)).toBe(false);
    expect(await isExplainedAvailable(venue, date, "20:00", 1)).toBe(false);

    await ok(venue.post<Reservation>(`/reservations/${blocker.id}/cancel`, {}));
    expect(await isAvailable(venue, date, "20:00", 1)).toBe(true);
    expect(await isExplainedAvailable(venue, date, "20:00", 1)).toBe(true);
    const placed = await ok(create(venue, date, "20:00", 1));
    expect(placed.tables).toEqual(["t"]);
  });

  it("gives an overbooked booking a free table, which ends its count, and refuses a held one", async () => {
    const venue = await makeVenue(4);
    const date = daysAhead(2);
    const blocker = await ok(create(venue, date, "20:00", 4));
    const overbooked = await ok(create(venue, date, "20:30", 4));
    await expectError(modify(venue, overbooked.id, { tables: ["t"] }), "slot_taken", 409);
    expect(await ok(reservation(venue, overbooked.id))).toMatchObject({ tables: [], version: overbooked.version });

    await ok(venue.post<Reservation>(`/reservations/${blocker.id}/cancel`, {}));
    expect((await ok(modify(venue, overbooked.id, { tables: ["t"] }))).tables).toEqual(["t"]);
    expect((await ok(create(venue, date, "20:30", 4))).tables).toEqual([]);
  });

  it("seats an overbooked booking with the same key once it has a table (C26)", needsClock, async () => {
    const venue = await makeVenue(4);
    const date = daysAhead(2);
    const blocker = await ok(create(venue, date, "20:00", 4));
    const overbooked = await ok(create(venue, date, "20:30", 4));
    await setClock(instantAt(date, "20:30"));

    const key = randomUUID();
    await expectError(
      venue.post(
        `/reservations/${overbooked.id}/status`,
        { status: "seated" },
        { idempotencyKey: key },
      ),
      "table_required",
      409,
    );
    const afterRefusal = await ok(reservation(venue, overbooked.id));
    expect(afterRefusal.status).toBe("booked");
    expect(afterRefusal.version).toBe(overbooked.version);
    expect(afterRefusal.tables).toEqual([]);

    await ok(venue.post<Reservation>(`/reservations/${blocker.id}/cancel`, {}));
    const assigned = await ok(modify(venue, overbooked.id, { tables: ["t"] }));
    expect(assigned.tables).toEqual(["t"]);

    const seated = await ok(
      venue.post<Reservation>(
        `/reservations/${overbooked.id}/status`,
        { status: "seated" },
        { idempotencyKey: key },
      ),
    );
    expect(seated.status).toBe("seated");
    const replay = await ok(
      venue.post<Reservation>(
        `/reservations/${overbooked.id}/status`,
        { status: "seated" },
        { idempotencyKey: key },
      ),
    );
    expect(replay.version).toBe(seated.version);
    expect((await ok(reservation(venue, overbooked.id))).version).toBe(seated.version);
  });

  it("applies the same ceiling when a booked booking releases its tables", async () => {
    const venue = await makeVenue(4);
    const date = daysAhead(2);
    const held = await ok(create(venue, date, "20:00", 4));
    const overbooked = await ok(create(venue, date, "20:30", 4));

    await expectError(modify(venue, held.id, { tables: [] }), "no_suitable_table", 409);
    expect((await ok(reservation(venue, held.id))).tables).toEqual(["t"]);

    await ok(venue.post<Reservation>(`/reservations/${overbooked.id}/cancel`, {}));
    const released = await ok(modify(venue, held.id, { tables: [] }));
    expect(released.tables).toEqual([]);

    await ok(create(venue, date, "20:15", 4, { tables: ["t"] }));
    await expectError(create(venue, date, "20:30", 1), "no_suitable_table", 409);
  });

  it("keeps zone and venue capacity limits when tables are released", async () => {
    const venue = await makeVenue(1000, [
      { id: "a", name: "A", seats: 4, zone: "main" },
      { id: "b", name: "B", seats: 8, zone: "other" },
    ]);
    const date = daysAhead(2);
    const booked = await ok(create(venue, date, "20:00", 4, { zone: "main" }));

    await expectError(
      modify(venue, booked.id, { partySize: 6, tables: [] }),
      "party_size_too_large",
      400,
    );
    const unchanged = await ok(reservation(venue, booked.id));
    expect(unchanged.partySize).toBe(4);
    expect(unchanged.date).toBe(date);
    expect(unchanged.time).toBe("20:00");
    expect(unchanged.tables).toEqual(["a"]);

    const released = await ok(modify(venue, booked.id, { tables: [] }));
    expect(released.tables).toEqual([]);

    const zoned = await ok(create(venue, date, "18:00", 2, { zone: "other" }));
    await expectError(
      modify(venue, zoned.id, { zone: "empty", tables: [] }),
      "party_size_too_large",
      400,
    );
  });

  it("checks growth of a seated table-less booking without allowing seated release", needsClock, async () => {
    const venue = await makeVenue(4, [
      { id: "a", name: "A", seats: 4, zone: "A" },
      { id: "b", name: "B", seats: 4, zone: "B" },
    ]);
    const date = daysAhead(2);
    await setClock(instantAt(date, "20:00"));

    const booked = await ok(create(venue, date, "20:00", 2, { tables: ["a"] }));
    await ok(create(venue, date, "20:00", 4, { tables: ["b"] }));
    const seated = await ok(
      venue.post<Reservation>(`/reservations/${booked.id}/status`, { status: "seated" }),
    );

    await expectError(modify(venue, booked.id, { tables: [] }), "table_required", 409);
    const afterRelease = await ok(reservation(venue, booked.id));
    expect(afterRelease.status).toBe("seated");
    expect(afterRelease.tables).toEqual(["a"]);
    expect(afterRelease.version).toBe(seated.version);

    const other = await ok(create(venue, date, "20:30", 2));
    expect(other.tables).toEqual([]);
    await ok(venue.asAdmin("/tables/a", { method: "DELETE" }));
    expect((await ok(reservation(venue, booked.id))).tables).toEqual([]);

    await expectError(modify(venue, booked.id, { partySize: 3 }), "no_suitable_table", 409);
    expect((await ok(reservation(venue, booked.id))).partySize).toBe(2);

    await ok(venue.post<Reservation>(`/reservations/${other.id}/cancel`, {}));
    const grown = await ok(modify(venue, booked.id, { partySize: 4 }));
    expect(grown.status).toBe("seated");
    expect(grown.partySize).toBe(4);
    expect(grown.tables).toEqual([]);

    await expectError(create(venue, date, "20:45", 1), "no_suitable_table", 409);
  });

  it("does not count a table-less booking twice when it moves or changes party", async () => {
    const venue = await makeVenue(4);
    const date = daysAhead(2);
    await ok(create(venue, date, "18:00", 4));
    const overbooked = await ok(create(venue, date, "18:00", 4));

    const moved = await ok(
      modify(venue, overbooked.id, { version: overbooked.version, time: "18:30" }),
    );
    expect(moved.partySize).toBe(4);
    expect(moved.tables).toEqual([]);

    const resized = await ok(modify(venue, overbooked.id, { partySize: 2 }));
    expect(resized.partySize).toBe(2);
    expect(resized.tables).toEqual([]);

    const other = await ok(create(venue, date, "18:30", 2));
    expect(other.tables).toEqual([]);
    await expectError(modify(venue, overbooked.id, { partySize: 3 }), "no_suitable_table", 409);
    expect(await ok(reservation(venue, overbooked.id))).toMatchObject({ partySize: 2, tables: [], version: resized.version });

    const placed = await ok(
      modify(venue, overbooked.id, { version: resized.version, time: "20:00" }),
    );
    expect(placed.partySize).toBe(2);
    expect(placed.tables).toEqual(["t"]);
  });

  it("never admits more than the ceiling across concurrent creates", async () => {
    const venue = await makeVenue(4);
    const date = daysAhead(2);
    await ok(create(venue, date, "20:00", 4));

    const replies = await Promise.all(
      Array.from({ length: 6 }, () => create(venue, date, "20:30", 2)),
    );
    const successes = replies.filter((reply) => reply.status === 200);
    for (const reply of replies) {
      if (reply.status !== 200) {
        expect(reply.status, JSON.stringify(reply.body)).toBe(409);
        expect((reply.body as unknown as { code?: string }).code).toBe("no_suitable_table");
      }
    }

    expect(successes).toHaveLength(2);
    expect(successes.reduce((total, reply) => total + reply.body.partySize, 0)).toBe(4);
    for (const reply of successes) {
      expect(reply.body.tables).toEqual([]);
      expect(reply.body.status).toBe("booked");
    }
  });

  it("keeps ceilings independent between venues", async () => {
    const first = await makeVenue(4);
    const second = await makeVenue();
    const date = daysAhead(2);

    await ok(create(first, date, "20:00", 4));
    expect((await ok(create(first, date, "20:30", 4))).tables).toEqual([]);

    await ok(create(second, date, "20:00", 4));
    expect((await ok(second.get<Config>("/config"))).overbookingCeiling).toBe(0);
    await expectError(create(second, date, "20:30", 4), "no_suitable_table", 409);

    await second.configure({ overbookingCeiling: 8 });
    const admitted = await ok(create(second, date, "20:30", 4));
    expect(admitted.tables).toEqual([]);
  });

  it("retains bookings when lowering the ceiling and applies the new value to later writes", async () => {
    const venue = await makeVenue(8, [{ id: "t", name: "Table", seats: 8, zone: "main" }]);
    const date = daysAhead(2);
    await ok(create(venue, date, "20:00", 8));
    const existing = await ok(create(venue, date, "20:30", 8));

    const lowered = await venue.configure({ overbookingCeiling: 0 });
    expect(lowered.overbookingCeiling).toBe(0);
    const retained = await ok(reservation(venue, existing.id));
    expect(retained.status).toBe("booked");
    expect(retained.partySize).toBe(8);
    expect(retained.tables).toEqual([]);

    await expectError(create(venue, date, "20:45", 1), "no_suitable_table", 409);
  });
});
