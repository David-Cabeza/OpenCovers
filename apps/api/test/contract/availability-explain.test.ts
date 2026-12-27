import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { daysAhead, needsAdminKey, needsClock, newVenue, request, resetClock, setClock, type Venue } from "./kit";

// A case that only needs its day to be ahead uses DATE and runs against any server. One whose answer depends on the
// present sets the clock and uses CLOCKED_DATE.
const DATE = daysAhead(10);
const CLOCKED_DATE = "2026-11-12";

const seedVenue = (config: { leadTimeMinutes?: number; lastSeatingOffsetMinutes?: number } = {}) =>
  newVenue({
    services: [
      { name: "lunch", openStart: "12:00", openEnd: "16:00" },
      { name: "dinner", openStart: "19:00", openEnd: "23:00" },
    ],
    tables: [
      { id: "1", name: "T1", seats: 2, zone: "Terrace" },
      { id: "2", name: "T2", seats: 4, zone: "Terrace" },
      { id: "3", name: "T3", seats: 6, zone: "Lounge" },
    ],
    config,
  });

async function explain(venue: Venue, time: string, partySize: number, extra = "", date = DATE) {
  const res = await venue.get(`/availability/explain?date=${date}&time=${time}&partySize=${partySize}${extra}`);
  expect(res.status).toBe(200);
  return res.body as {
    date: string;
    time: string;
    partySize: number;
    zone?: string;
    available: boolean;
    reasons: { code: string; message: string; details: Record<string, unknown> }[];
    nearest: string[];
  };
}

async function availableTimes(venue: Venue, partySize: number, date = DATE) {
  const res = await venue.get(`/availability?date=${date}&partySize=${partySize}`);
  expect(res.status).toBe(200);
  const { availability } = res.body as { availability: Record<string, { time: string; available: boolean }[]> };
  return new Set(
    Object.values(availability)
      .flat()
      .filter((s) => s.available)
      .map((s) => s.time),
  );
}

const book = (venue: Venue, body: Record<string, unknown>, date = DATE) =>
  venue.post("/reservations", { date, partySize: 2, ...body });

afterEach(resetClock);

describe("availability explanation reasons", () => {
  it("explains a time outside every service", async () => {
    const venue = await seedVenue();
    const body = await explain(venue, "17:00", 2);
    expect(body).toEqual({
      date: DATE,
      time: "17:00",
      partySize: 2,
      available: false,
      reasons: [
        {
          code: "outside_hours",
          message: expect.any(String),
          details: {
            rule: "hours",
            services: [
              { name: "lunch", openStart: "12:00", openEnd: "16:00" },
              { name: "dinner", openStart: "19:00", openEnd: "23:00" },
            ],
          },
        },
      ],
      nearest: ["15:45", "15:30", "15:15"],
    });
  });

  it("explains a time off the slot grid with the neighbouring grid times", async () => {
    const venue = await seedVenue();
    const body = await explain(venue, "19:10", 2);
    expect(body.available).toBe(false);
    expect(body.reasons).toEqual([
      {
        code: "outside_hours",
        message: expect.any(String),
        details: {
          rule: "slot_grid",
          service: "dinner",
          openStart: "19:00",
          openEnd: "23:00",
          slotIntervalMinutes: 15,
          previous: "19:00",
          next: "19:15",
        },
      },
    ]);
    expect(body.nearest).toEqual(["19:15", "19:00", "19:30"]);
  });

  it("explains a time after the last seating", async () => {
    const venue = await seedVenue({ lastSeatingOffsetMinutes: 30 });
    const body = await explain(venue, "22:45", 2);
    expect(body.reasons).toEqual([
      {
        code: "outside_hours",
        message: expect.any(String),
        details: {
          rule: "last_seating",
          service: "dinner",
          openEnd: "23:00",
          lastSeatingOffsetMinutes: 30,
          lastSeating: "22:30",
        },
      },
    ]);
    expect(body.nearest).toEqual(["22:30", "22:15", "22:00"]);
  });

  it("explains a time within the lead time with the earliest bookable time", needsClock, async () => {
    await setClock("2026-11-12T18:00:00Z");
    const venue = await seedVenue({ leadTimeMinutes: 90 });
    const body = await explain(venue, "19:30", 2, "", CLOCKED_DATE);
    expect(body.reasons).toEqual([
      {
        code: "lead_time_violation",
        message: expect.any(String),
        details: { leadTimeMinutes: 90, earliest: { date: CLOCKED_DATE, time: "20:30" } },
      },
    ]);
    expect(body.nearest).toEqual(["20:30", "20:45", "21:00"]);
  });

  it("explains a party larger than the venue and than a zone", async () => {
    const venue = await seedVenue();
    const venueWide = await explain(venue, "21:00", 13);
    expect(venueWide.reasons).toEqual([
      {
        code: "party_size_too_large",
        message: expect.any(String),
        details: { partySize: 13, largestParty: 12 },
      },
    ]);
    expect(venueWide.nearest).toEqual([]);

    const zoned = await explain(venue, "21:00", 7, "&zone=Terrace");
    expect(zoned.zone).toBe("Terrace");
    expect(zoned.reasons).toEqual([
      {
        code: "party_size_too_large",
        message: expect.any(String),
        details: { partySize: 7, largestParty: 6, zone: "Terrace" },
      },
    ]);
  });

  it("explains a slot whose free tables cannot seat the party", async () => {
    const venue = await seedVenue();
    expect((await book(venue, { time: "21:00", partySize: 8, tables: ["1", "3"] })).status).toBe(200);
    const body = await explain(venue, "21:00", 6);
    expect(body.reasons).toEqual([
      {
        code: "no_suitable_table",
        message: expect.any(String),
        details: { partySize: 6, tablesFree: 1, tablesTotal: 3, seatsFree: 4, largestFreeTable: 4 },
      },
    ]);
    expect(body.nearest).toEqual(["19:00", "15:45", "15:30"]);
  });

  it("returns every reason in priority order and create reports the first", needsClock, async () => {
    await setClock("2026-11-12T21:00:00Z");
    const venue = await seedVenue({ leadTimeMinutes: 90, lastSeatingOffsetMinutes: 30 });
    const body = await explain(venue, "22:50", 13, "", CLOCKED_DATE);
    expect(body.available).toBe(false);
    expect(body.reasons.map((r) => [r.code, r.details.rule])).toEqual([
      ["outside_hours", "slot_grid"],
      ["outside_hours", "last_seating"],
      ["lead_time_violation", undefined],
      ["party_size_too_large", undefined],
    ]);
    expect(body.reasons[0].details).toMatchObject({ previous: "22:45", next: null });
    expect(body.reasons[2].details).toEqual({ leadTimeMinutes: 90, earliest: { date: CLOCKED_DATE, time: "23:30" } });

    const created = await book(venue, { time: "22:50", partySize: 13 }, CLOCKED_DATE);
    expect(created.status).toBe(400);
    expect(created.body.code).toBe("outside_hours");
  });

  it("reports an available slot with no reasons", async () => {
    const venue = await seedVenue();
    expect(await explain(venue, "20:00", 4)).toEqual({
      date: DATE,
      time: "20:00",
      partySize: 4,
      available: true,
      reasons: [],
      nearest: [],
    });
  });
});

describe("availability explanation agrees with booking", () => {
  it("matches create and the availability list over a grid of times and party sizes", { ...needsClock, timeout: 120000 }, async () => {
    await setClock("2026-11-12T11:00:00Z");
    const venue = await seedVenue({ leadTimeMinutes: 60, lastSeatingOffsetMinutes: 30 });
    expect((await book(venue, { time: "20:00", partySize: 6, tables: ["3"] }, CLOCKED_DATE)).status).toBe(200);

    const times = [
      "11:45", "12:00", "12:10", "12:30", "13:00", "15:30", "15:45", "16:00", "18:45",
      "19:00", "19:15", "19:30", "20:00", "20:15", "21:00", "22:00", "22:30", "22:45", "23:00",
    ];
    const parties = [2, 6, 7, 13];
    const seen = { available: 0, unavailable: 0 };
    for (const partySize of parties) {
      const listed = await availableTimes(venue, partySize, CLOCKED_DATE);
      for (const time of times) {
        const explained = await explain(venue, time, partySize, "", CLOCKED_DATE);
        const created = await book(venue, { time, partySize }, CLOCKED_DATE);
        const label = `${time} party ${partySize}`;
        expect(created.status === 200, label).toBe(explained.available);
        expect(listed.has(time), label).toBe(explained.available);
        if (explained.available) {
          seen.available++;
          expect((await venue.post(`/reservations/${created.body.id}/cancel`, undefined)).status).toBe(200);
        } else {
          seen.unavailable++;
          expect(created.body.code, label).toBe(explained.reasons[0].code);
        }
      }
    }
    expect(seen.available).toBeGreaterThan(10);
    expect(seen.unavailable).toBeGreaterThan(10);
  });

  it("offers nearest times that are themselves available", async () => {
    const venue = await seedVenue();
    expect((await book(venue, { time: "20:00", partySize: 8, tables: ["1", "3"] })).status).toBe(200);
    const body = await explain(venue, "20:30", 6);
    expect(body.available).toBe(false);
    expect(body.nearest.length).toBe(3);
    const listed = await availableTimes(venue, 6);
    for (const time of body.nearest) {
      expect((await explain(venue, time, 6)).available, time).toBe(true);
      expect(listed.has(time), time).toBe(true);
    }
  });
});

describe("availability explanation access and privacy", () => {
  it("never returns personal data of the booking that blocks the slot", async () => {
    const venue = await seedVenue();
    const created = await book(venue, {
      time: "21:00",
      partySize: 12,
      tables: ["1", "2", "3"],
      guest: { name: "Zelda Quixote", contact: "Zelda.Private@Example.com" },
    });
    expect(created.status).toBe(200);
    const reservation = created.body as { id: string; guest: { guestId: string } };

    const res = await venue.get(`/availability/explain?date=${DATE}&time=21:00&partySize=2`);
    const text = JSON.stringify(res.body);
    const body = res.body as { available: boolean; reasons: { code: string }[] };
    expect(body.available).toBe(false);
    expect(body.reasons.map((r) => r.code)).toEqual(["no_suitable_table"]);
    for (const secret of ["Zelda", "Quixote", "zelda.private@example.com", "Example.com", reservation.id, reservation.guest.guestId]) {
      expect(text.toLowerCase()).not.toContain(secret.toLowerCase());
    }
    const keys: string[] = [];
    (function collect(value: unknown) {
      if (Array.isArray(value)) value.forEach(collect);
      else if (value && typeof value === "object") {
        for (const [k, v] of Object.entries(value)) {
          keys.push(k);
          collect(v);
        }
      }
    })(body);
    expect(keys.filter((k) => /id$|ids$|guest|name|contact/i.test(k))).toEqual([]);
  });

  it("reports another venue as not found", async () => {
    const mine = await seedVenue();
    const theirs = await seedVenue();
    const other = await theirs.get(`/availability/explain?date=${DATE}&time=20:00&partySize=2`, mine.read);
    expect(other.status).toBe(404);
    expect(other.body.code).toBe("venue_not_found");
  });

  it("reports an unknown venue as not found to a key that reaches every venue", needsAdminKey, async () => {
    const key = randomUUID();
    const added = await request("/v1/auth/keys", {
      key: process.env.OPENCOVERS_TEST_ADMIN_KEY,
      body: { key, principal: "reader", role: "read" },
    });
    expect(added.status).toBe(200);
    const unknown = await request(`/v1/venues/${randomUUID()}/availability/explain?date=${DATE}&time=20:00&partySize=2`, { key });
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe("venue_not_found");
  });

  it("answers a write key too", async () => {
    const venue = await seedVenue();
    expect((await venue.get(`/availability?date=${DATE}&partySize=2`, venue.write)).status).toBe(200);
    expect((await venue.get(`/availability/explain?date=${DATE}&time=20:00&partySize=2`, venue.write)).status).toBe(200);
  });

  it("answers a read key and rejects malformed queries", async () => {
    const venue = await seedVenue();
    const ok = await venue.get(`/availability/explain?date=${DATE}&time=20:00&partySize=2`, venue.read);
    expect(ok.status).toBe(200);
    for (const query of [
      `date=${DATE}&time=20:00`,
      `date=${DATE}&time=20:00&partySize=0`,
      `date=${DATE}&time=20:00&partySize=two`,
      `date=${DATE}&time=8pm&partySize=2`,
      `date=2026-13-40&time=20:00&partySize=2`,
      `time=20:00&partySize=2`,
    ]) {
      const res = await venue.get(`/availability/explain?${query}`);
      expect(res.status, query).toBe(400);
      expect(res.body.code, query).toBe("invalid_request");
    }
  });
});

describe("availability explanation and venue config", () => {
  it("follows a changed slot interval", async () => {
    const venue = await seedVenue();
    await venue.configure({ slotIntervalMinutes: 30 });
    const body = await explain(venue, "19:15", 2);
    expect(body.reasons[0].details).toMatchObject({ rule: "slot_grid", slotIntervalMinutes: 30, previous: "19:00", next: "19:30" });
  });
});
