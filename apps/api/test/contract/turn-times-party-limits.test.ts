import { afterEach, describe, expect, it } from "vitest";
import { daysAhead, instantAt, needsAdminKey, needsClock, newVenue, resetClock, setClock, type Venue } from "./kit";

// Near enough that the cases which freeze the server on this day keep their staff session.
const DATE = daysAhead(3);
const TURN_TIMES = [
  { upTo: 2, minutes: 90 },
  { upTo: 4, minutes: 120 },
  { upTo: 8, minutes: 150 },
];

type Reason = { code: string; message: string; details: Record<string, unknown> };

const seedVenue = (seats: number[], config: { leadTimeMinutes?: number; lastSeatingOffsetMinutes?: number } = {}) =>
  newVenue({
    services: [
      { name: "lunch", openStart: "12:00", openEnd: "16:00" },
      { name: "dinner", openStart: "19:00", openEnd: "23:00" },
    ],
    tables: seats.map((s, i) => ({ id: String(i + 1), name: `T${i + 1}`, seats: s })),
    config,
  });

const setConfig = (venue: Venue, body: Record<string, unknown>, key?: string) =>
  key ? venue.post("/config", body, { method: "PUT", key }) : venue.asAdmin("/config", { method: "PUT", body });

async function getConfig(venue: Venue) {
  const res = await venue.get("/config");
  expect(res.status).toBe(200);
  return res.body as Record<string, unknown>;
}

function setService(venue: Venue, fields: Record<string, unknown>, key?: string) {
  const body = { name: "dinner", openStart: "19:00", openEnd: "23:00", ...fields };
  return key ? venue.post("/services", body, { key }) : venue.asAdmin("/services", { method: "POST", body });
}

async function listServices(venue: Venue) {
  const res = await venue.get("/services");
  expect(res.status).toBe(200);
  return res.body.services as Record<string, unknown>[];
}

async function book(venue: Venue, time: string, partySize: number) {
  const res = await venue.post("/reservations", { date: DATE, time, partySize });
  return { status: res.status, body: res.body as { id?: string; code?: string } };
}

async function walkIn(venue: Venue, time: string, partySize: number) {
  const res = await venue.post("/reservations/walk-in", { date: DATE, time, partySize });
  return { status: res.status, body: res.body as { id?: string; code?: string; status?: string } };
}

async function cancel(venue: Venue, id: string | undefined) {
  expect((await venue.post(`/reservations/${id}/cancel`, undefined)).status).toBe(200);
}

async function availableTimes(venue: Venue, partySize: number) {
  const res = await venue.get(`/availability?date=${DATE}&partySize=${partySize}`);
  expect(res.status).toBe(200);
  const { availability } = res.body as { availability: Record<string, { time: string; available: boolean }[]> };
  return Object.values(availability)
    .flat()
    .filter((s) => s.available)
    .map((s) => s.time);
}

async function explain(venue: Venue, time: string, partySize: number) {
  const res = await venue.get(`/availability/explain?date=${DATE}&time=${time}&partySize=${partySize}`);
  expect(res.status).toBe(200);
  return res.body as { available: boolean; reasons: Reason[]; nearest: string[] };
}

async function firstFreeAfter(venue: Venue, time: string) {
  return (await availableTimes(venue, 1)).filter((t) => t > time).sort()[0];
}

afterEach(resetClock);

describe("turn time by party size", () => {
  it("holds the table for the turn time of the party size at each boundary", async () => {
    const venue = await seedVenue([10]);
    expect((await setConfig(venue, { turnTimes: TURN_TIMES })).status).toBe(200);

    const expected: [number, string][] = [
      [1, "21:30"],
      [2, "21:30"],
      [3, "22:00"],
      [4, "22:00"],
      [5, "22:30"],
      [8, "22:30"],
      [9, "22:30"],
      [10, "22:30"],
    ];
    for (const [partySize, freeAt] of expected) {
      const created = await book(venue, "20:00", partySize);
      expect(created.status, `party ${partySize}`).toBe(200);
      expect(await firstFreeAfter(venue, "20:00"), `party ${partySize}`).toBe(freeAt);
      const [hh, mm] = freeAt.split(":").map(Number);
      const justBefore = `${String(mm === 0 ? hh - 1 : hh).padStart(2, "0")}:${mm === 0 ? "45" : String(mm - 15).padStart(2, "0")}`;
      expect((await book(venue, justBefore, 1)).body.code, `party ${partySize}`).toBe("no_suitable_table");
      const after = await book(venue, freeAt, 1);
      expect(after.status, `party ${partySize}`).toBe(200);
      await cancel(venue, after.body.id);
      await cancel(venue, created.body.id);
    }
  });

  it("keeps the fixed duration of 120 minutes for a venue with no turn times", async () => {
    const venue = await seedVenue([10]);
    expect(await getConfig(venue)).not.toHaveProperty("turnTimes");
    for (const partySize of [1, 4, 10]) {
      const created = await book(venue, "20:00", partySize);
      expect(created.status).toBe(200);
      expect(await firstFreeAfter(venue, "20:00"), `party ${partySize}`).toBe("22:00");
      await cancel(venue, created.body.id);
    }
  });

  it("sizes the requested booking by its own party, so a big party needs the longer gap", async () => {
    const venue = await seedVenue([10]);
    expect((await setConfig(venue, { turnTimes: TURN_TIMES })).status).toBe(200);
    expect((await book(venue, "22:00", 2)).status).toBe(200);

    expect((await explain(venue, "20:30", 2)).available).toBe(true);
    expect((await explain(venue, "20:00", 8)).available).toBe(false);
    expect((await explain(venue, "19:30", 8)).available).toBe(true);
    const listedBig = await availableTimes(venue, 8);
    expect(listedBig).toContain("19:30");
    expect(listedBig).not.toContain("19:45");
    const listedSmall = await availableTimes(venue, 2);
    expect(listedSmall).toContain("20:30");
    expect(listedSmall).not.toContain("20:45");

    expect((await book(venue, "19:45", 8)).body.code).toBe("no_suitable_table");
    expect((await book(venue, "20:30", 2)).status).toBe(200);
  });

  it("gives a walk-in the turn time of its party size", needsClock, async () => {
    const venue = await seedVenue([10]);
    await setClock(instantAt(DATE, "20:00"));
    expect((await setConfig(venue, { turnTimes: TURN_TIMES })).status).toBe(200);
    for (const [partySize, freeAt] of [
      [2, "21:30"],
      [6, "22:30"],
    ] as [number, string][]) {
      const seated = await walkIn(venue, "20:00", partySize);
      expect(seated.status).toBe(200);
      expect(seated.body.status).toBe("seated");
      expect(await firstFreeAfter(venue, "20:00"), `party ${partySize}`).toBe(freeAt);
      await cancel(venue, seated.body.id);
    }
  });

  it("returns to the fixed duration once the turn times are cleared", async () => {
    const venue = await seedVenue([10]);
    const set = await setConfig(venue, { turnTimes: TURN_TIMES });
    expect(set.body.turnTimes).toEqual(TURN_TIMES);
    expect((await getConfig(venue)).turnTimes).toEqual(TURN_TIMES);
    expect((await setConfig(venue, { leadTimeMinutes: 0 })).status).toBe(200);
    expect((await getConfig(venue)).turnTimes).toEqual(TURN_TIMES);

    const cleared = await setConfig(venue, { turnTimes: [] });
    expect(cleared.status).toBe(200);
    expect(cleared.body).not.toHaveProperty("turnTimes");
    expect(await getConfig(venue)).not.toHaveProperty("turnTimes");
    expect((await book(venue, "20:00", 2)).status).toBe(200);
    expect(await firstFreeAfter(venue, "20:00")).toBe("22:00");
  });
});

describe("party size limits per service", () => {
  it("rejects a party below the minimum and clears the limit with null", async () => {
    const venue = await seedVenue([2, 4, 6]);
    expect((await setService(venue, { minPartySize: 2 })).status).toBe(200);
    expect(await listServices(venue)).toEqual([
      { name: "lunch", openStart: "12:00", openEnd: "16:00", days: [1, 2, 3, 4, 5, 6, 7] },
      { name: "dinner", openStart: "19:00", openEnd: "23:00", minPartySize: 2, days: [1, 2, 3, 4, 5, 6, 7] },
    ]);

    const rejected = await book(venue, "20:00", 1);
    expect(rejected.status).toBe(400);
    expect(rejected.body.code).toBe("party_size_too_small");
    expect(await availableTimes(venue, 1)).not.toContain("20:00");
    expect((await explain(venue, "20:00", 1)).reasons).toEqual([
      {
        code: "party_size_too_small",
        message: expect.any(String),
        details: { rule: "service_limit", service: "dinner", partySize: 1, minPartySize: 2 },
      },
    ]);
    expect((await book(venue, "13:00", 1)).status).toBe(200);
    expect((await book(venue, "20:00", 2)).status).toBe(200);

    expect((await setService(venue, { minPartySize: null })).status).toBe(200);
    expect((await listServices(venue))[1]).toEqual({ name: "dinner", openStart: "19:00", openEnd: "23:00", days: [1, 2, 3, 4, 5, 6, 7] });
    expect((await book(venue, "20:15", 1)).status).toBe(200);
  });

  it("rejects a party above the maximum and clears the limit with null", async () => {
    const venue = await seedVenue([2, 4, 6]);
    expect((await setService(venue, { maxPartySize: 6 })).status).toBe(200);

    const rejected = await book(venue, "20:00", 7);
    expect(rejected.status).toBe(400);
    expect(rejected.body.code).toBe("party_size_too_large");
    expect(await availableTimes(venue, 7)).not.toContain("20:00");
    expect(await availableTimes(venue, 7)).toContain("13:00");
    expect((await explain(venue, "20:00", 7)).reasons).toEqual([
      {
        code: "party_size_too_large",
        message: expect.any(String),
        details: { rule: "service_limit", service: "dinner", partySize: 7, maxPartySize: 6 },
      },
    ]);

    expect((await setService(venue, { maxPartySize: null })).status).toBe(200);
    expect((await book(venue, "20:00", 7)).status).toBe(200);
  });

  it("keeps the limits when the service is updated without them", async () => {
    const venue = await seedVenue([2, 4, 6]);
    expect((await setService(venue, { minPartySize: 2, maxPartySize: 6 })).status).toBe(200);
    expect((await setService(venue, { openEnd: "23:30" })).status).toBe(200);
    expect((await listServices(venue))[1]).toEqual({
      name: "dinner",
      openStart: "19:00",
      openEnd: "23:30",
      minPartySize: 2,
      maxPartySize: 6,
      days: [1, 2, 3, 4, 5, 6, 7],
    });
    expect((await setService(venue, { maxPartySize: 2 })).status).toBe(200);
    expect((await listServices(venue))[1]).toMatchObject({ minPartySize: 2, maxPartySize: 2 });
  });

  it("rejects a minimum above the maximum, also against a stored limit", async () => {
    const venue = await seedVenue([2, 4, 6]);
    const both = await setService(venue, { minPartySize: 6, maxPartySize: 4 });
    expect(both.status).toBe(400);
    expect(both.body.code).toBe("invalid_request");

    expect((await setService(venue, { maxPartySize: 4 })).status).toBe(200);
    expect((await setService(venue, { minPartySize: 5 })).status).toBe(400);
    expect((await setService(venue, { minPartySize: 4 })).status).toBe(200);
    expect((await setService(venue, { maxPartySize: 3 })).status).toBe(400);
    expect((await listServices(venue))[1]).toMatchObject({ minPartySize: 4, maxPartySize: 4 });
  });

  it("lets a walk-in bypass the service limits, as it bypasses the slot grid and lead time", needsClock, async () => {
    const venue = await seedVenue([2, 4, 6]);
    await setClock(instantAt(DATE, "20:05"));
    expect((await setService(venue, { minPartySize: 2, maxPartySize: 6 })).status).toBe(200);
    expect((await walkIn(venue, "20:05", 1)).status).toBe(200);
    expect((await walkIn(venue, "20:05", 7)).status).toBe(200);
    expect((await walkIn(venue, "17:00", 2)).body.code).toBe("outside_hours");
  });

  it("orders the service limit after lead time and before capacity", needsClock, async () => {
    const venue = await seedVenue([2, 4, 6], { leadTimeMinutes: 90, lastSeatingOffsetMinutes: 30 });
    await setClock(instantAt(DATE, "22:00"));
    expect((await setService(venue, { maxPartySize: 6 })).status).toBe(200);
    const body = await explain(venue, "22:50", 13);
    expect(body.reasons.map((r) => [r.code, r.details.rule])).toEqual([
      ["outside_hours", "slot_grid"],
      ["outside_hours", "last_seating"],
      ["lead_time_violation", undefined],
      ["party_size_too_large", "service_limit"],
      ["party_size_too_large", undefined],
    ]);
    expect(body.reasons[4].details).toEqual({ partySize: 13, largestParty: 12 });
    expect((await book(venue, "22:50", 13)).body.code).toBe("outside_hours");
  });

  it("leaves a service without limits as before", async () => {
    const venue = await seedVenue([2, 4, 6]);
    expect(await listServices(venue)).toEqual([
      { name: "lunch", openStart: "12:00", openEnd: "16:00", days: [1, 2, 3, 4, 5, 6, 7] },
      { name: "dinner", openStart: "19:00", openEnd: "23:00", days: [1, 2, 3, 4, 5, 6, 7] },
    ]);
    expect((await book(venue, "20:00", 1)).status).toBe(200);
    expect((await book(venue, "20:00", 13)).body.code).toBe("party_size_too_large");
    expect((await explain(venue, "20:00", 13)).reasons).toEqual([
      { code: "party_size_too_large", message: expect.any(String), details: { partySize: 13, largestParty: 12 } },
    ]);
  });
});

describe("availability, create, and explain agree with turn times and limits", () => {
  it("matches over a grid of times and party sizes", { ...needsClock, timeout: 120000 }, async () => {
    const venue = await seedVenue([2, 4, 6], { leadTimeMinutes: 60, lastSeatingOffsetMinutes: 30 });
    await setClock(instantAt(DATE, "12:00"));
    expect((await setConfig(venue, { turnTimes: TURN_TIMES })).status).toBe(200);
    expect((await setService(venue, { minPartySize: 2, maxPartySize: 6 })).status).toBe(200);
    expect((await setService(venue, { name: "lunch", openStart: "12:00", openEnd: "16:00", maxPartySize: 10 })).status).toBe(200);
    const held = await venue.post("/reservations", { date: DATE, time: "20:00", partySize: 6, tables: ["3"] });
    expect(held.status).toBe(200);

    const times = [
      "11:45", "12:00", "12:10", "13:00", "15:30", "15:45", "16:00", "19:00", "19:30",
      "20:00", "20:30", "21:15", "21:30", "22:00", "22:15", "22:30", "22:45",
    ];
    const parties = [1, 2, 4, 6, 7, 11, 13];
    const seen = new Map<string, number>();
    for (const partySize of parties) {
      const listed = new Set(await availableTimes(venue, partySize));
      for (const time of times) {
        const explained = await explain(venue, time, partySize);
        const created = await book(venue, time, partySize);
        const label = `${time} party ${partySize}`;
        expect(created.status === 200, label).toBe(explained.available);
        expect(listed.has(time), label).toBe(explained.available);
        for (const r of explained.reasons) {
          const key = `${r.code}/${r.details.rule ?? ""}`;
          seen.set(key, (seen.get(key) ?? 0) + 1);
        }
        if (explained.available) {
          seen.set("available", (seen.get("available") ?? 0) + 1);
          await cancel(venue, created.body.id);
        } else {
          expect(created.body.code, label).toBe(explained.reasons[0].code);
        }
      }
    }
    expect(seen.get("available")).toBeGreaterThan(10);
    for (const key of [
      "party_size_too_small/service_limit",
      "party_size_too_large/service_limit",
      "party_size_too_large/",
      "no_suitable_table/",
      "lead_time_violation/",
    ]) {
      expect(seen.get(key), key).toBeGreaterThan(0);
    }
  });
});

describe("turn time and limit settings", () => {
  it("rejects malformed turn times and leaves the config unchanged", async () => {
    const venue = await seedVenue([10]);
    expect((await setConfig(venue, { turnTimes: TURN_TIMES })).status).toBe(200);
    const tooMany = Array.from({ length: 11 }, (_, i) => ({ upTo: i + 1, minutes: 60 }));
    for (const turnTimes of [
      null,
      "90",
      { upTo: 2, minutes: 90 },
      [null],
      [{ upTo: 0, minutes: 90 }],
      [{ upTo: 2.5, minutes: 90 }],
      [{ upTo: "2", minutes: 90 }],
      [{ upTo: 2, minutes: 14 }],
      [{ upTo: 2, minutes: 481 }],
      [{ upTo: 2, minutes: 90.5 }],
      [{ upTo: 2 }],
      [{ upTo: 2, minutes: 90, zone: "x" }],
      [{ upTo: 4, minutes: 120 }, { upTo: 2, minutes: 90 }],
      [{ upTo: 2, minutes: 90 }, { upTo: 2, minutes: 120 }],
      tooMany,
    ]) {
      const res = await setConfig(venue, { turnTimes });
      const label = JSON.stringify(turnTimes);
      expect(res.status, label).toBe(400);
      expect(res.body.code, label).toBe("invalid_request");
    }
    expect((await getConfig(venue)).turnTimes).toEqual(TURN_TIMES);
    expect(
      (await setConfig(venue, { turnTimes: [{ upTo: 1, minutes: 15 }, { upTo: 100, minutes: 480 }] })).status,
    ).toBe(200);
  });

  it("rejects malformed party limits and leaves the service unchanged", async () => {
    const venue = await seedVenue([2, 4, 6]);
    expect((await setService(venue, { minPartySize: 2, maxPartySize: 6 })).status).toBe(200);
    for (const value of [0, -1, 2.5, "2", true, [], {}]) {
      for (const field of ["minPartySize", "maxPartySize"]) {
        const res = await setService(venue, { [field]: value });
        const label = `${field} ${JSON.stringify(value)}`;
        expect(res.status, label).toBe(400);
        expect(res.body.code, label).toBe("invalid_request");
      }
    }
    expect((await listServices(venue))[1]).toMatchObject({ minPartySize: 2, maxPartySize: 6 });
  });

  it("keeps each venue's settings to itself", async () => {
    const a = await seedVenue([10]);
    const b = await seedVenue([10]);
    expect((await setConfig(a, { turnTimes: [{ upTo: 10, minutes: 60 }] })).status).toBe(200);
    expect((await setService(a, { name: "lunch", openStart: "12:00", openEnd: "16:00", minPartySize: 4 })).status).toBe(200);
    expect((await book(a, "13:00", 2)).body.code).toBe("party_size_too_small");

    expect(await getConfig(b)).not.toHaveProperty("turnTimes");
    expect((await listServices(b))[0]).toEqual({ name: "lunch", openStart: "12:00", openEnd: "16:00", days: [1, 2, 3, 4, 5, 6, 7] });
    expect((await book(b, "13:00", 2)).status).toBe(200);
    expect((await book(b, "20:00", 2)).status).toBe(200);
    expect(await firstFreeAfter(b, "20:00")).toBe("22:00");
    expect((await book(a, "20:00", 4)).status).toBe(200);
    expect(await firstFreeAfter(a, "20:00")).toBe("21:00");
  });

  it("does not let the admin key of one venue change another's", needsAdminKey, async () => {
    const a = await seedVenue([10]);
    const b = await seedVenue([10]);
    const crossConfig = await setConfig(b, { turnTimes: TURN_TIMES }, await a.adminKey());
    expect(crossConfig.status).toBe(404);
    expect(crossConfig.body.code).toBe("venue_not_found");
    const crossService = await setService(b, { maxPartySize: 2 }, await a.adminKey());
    expect(crossService.status).toBe(404);
    expect(await getConfig(b)).not.toHaveProperty("turnTimes");
    expect((await listServices(b))[1]).not.toHaveProperty("maxPartySize");
  });

  it("does not let a read key change turn times or limits", async () => {
    const venue = await seedVenue([10]);
    const config = await setConfig(venue, { turnTimes: TURN_TIMES }, venue.read);
    expect(config.status).toBe(403);
    expect(config.body.code).toBe("forbidden");
    const service = await setService(venue, { minPartySize: 2 }, venue.read);
    expect(service.status).toBe(403);
    expect(await getConfig(venue)).not.toHaveProperty("turnTimes");
    expect((await listServices(venue))[1]).not.toHaveProperty("minPartySize");
  });
});
