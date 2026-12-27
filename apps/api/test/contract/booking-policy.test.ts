import { afterEach, describe, expect, it } from "vitest";
import { addDays, daysAhead, instantAt, needsAdminKey, needsClock, newVenue, nextClockChange, type Reply, request, resetClock, setClock, type Venue } from "./kit";

// The cases that count from today freeze the server there. The rest only need their days to be ahead.
const TODAY = daysAhead(3);
const NOON = instantAt(TODAY, "13:00");
const BLOCKED = daysAhead(40);
const GUEST = "ana@example.com";
/** A year wholly ahead, for the dates that are stored or refused as settings. */
const YEAR = Number(daysAhead(0).slice(0, 4)) + 1;

type Policy = {
  maxAdvanceDays?: number | null;
  maxActivePerGuestPerDay?: number | null;
  blockedDates?: { from: string; to: string }[];
};

const seedVenue = (policy: Policy = {}) =>
  newVenue({
    services: [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }],
    tables: Array.from({ length: 8 }, (_, i) => ({ id: String(i + 1), name: `T${i + 1}`, seats: 4 })),
    config: policy,
  });

const book = (venue: Venue, date: string, body: Record<string, unknown> = {}) =>
  venue.post("/reservations", { date, time: "21:00", partySize: 2, ...body });

const bookFor = (venue: Venue, date: string, contact = GUEST, time = "21:00") =>
  book(venue, date, { time, guest: { name: "Ana", contact } });

const walkIn = (venue: Venue, body: Record<string, unknown>) => venue.post("/reservations/walk-in", { partySize: 2, ...body });

function expectRefused(res: Reply, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(res.body).toMatchObject({ code, retryable: false });
}

const setConfig = (venue: Venue, body: Record<string, unknown>, key?: string) =>
  key
    ? venue.post("/config", body, { method: "PUT", key })
    : venue.asAdmin("/config", { method: "PUT", body });

const getConfig = async (venue: Venue) => (await venue.get("/config")).body as Record<string, unknown>;

async function explain(venue: Venue, date: string, time: string, partySize = 2) {
  const res = await venue.get(`/availability/explain?date=${date}&time=${time}&partySize=${partySize}`);
  expect(res.status).toBe(200);
  return res.body as { available: boolean; reasons: { code: string; details: unknown }[] };
}

async function listed(venue: Venue, date: string, time: string, partySize = 2) {
  const { availability } = (await venue.get(`/availability?date=${date}&partySize=${partySize}`)).body as {
    availability: Record<string, { time: string; available: boolean }[]>;
  };
  return Object.values(availability)
    .flat()
    .find((s) => s.time === time)?.available;
}

afterEach(resetClock);

describe("defaults", () => {
  it("leave every rule off and the behavior unchanged", needsClock, async () => {
    const venue = await seedVenue();
    await setClock(NOON);
    expect(await getConfig(venue)).toMatchObject({
      maxAdvanceDays: null,
      maxActivePerGuestPerDay: null,
      blockedDates: [],
    });
    for (const date of [TODAY, addDays(TODAY, 200), addDays(TODAY, 1870)]) {
      expect((await bookFor(venue, date, GUEST, "19:00")).status).toBe(200);
      expect((await bookFor(venue, date, GUEST, "20:00")).status).toBe(200);
      expect((await bookFor(venue, date, GUEST, "21:00")).status).toBe(200);
      expect((await explain(venue, date, "21:00")).available).toBe(true);
    }
  });

  it("keeps the policy when another setting changes, and clears it on request", async () => {
    const venue = await seedVenue();
    await setConfig(venue, { maxAdvanceDays: 5, maxActivePerGuestPerDay: 2, blockedDates: [`${YEAR}-12-25`] });
    const other = (await setConfig(venue, { leadTimeMinutes: 10 })).body;
    expect(other).toMatchObject({
      maxAdvanceDays: 5,
      maxActivePerGuestPerDay: 2,
      blockedDates: [{ from: `${YEAR}-12-25`, to: `${YEAR}-12-25` }],
    });
    const cleared = (await setConfig(venue, { maxAdvanceDays: null, maxActivePerGuestPerDay: null, blockedDates: [] })).body;
    expect(cleared).toMatchObject({ maxAdvanceDays: null, maxActivePerGuestPerDay: null, blockedDates: [] });
  });
});

describe("the config", () => {
  it("round-trips the three settings", async () => {
    const venue = await seedVenue();
    const res = await setConfig(venue, {
      maxAdvanceDays: 90,
      maxActivePerGuestPerDay: 2,
      blockedDates: [`${YEAR}-12-25`, { from: `${YEAR}-08-01`, to: `${YEAR}-08-31` }],
    });
    expect(res.status).toBe(200);
    const expected = {
      maxAdvanceDays: 90,
      maxActivePerGuestPerDay: 2,
      blockedDates: [
        { from: `${YEAR}-08-01`, to: `${YEAR}-08-31` },
        { from: `${YEAR}-12-25`, to: `${YEAR}-12-25` },
      ],
    };
    expect(res.body).toMatchObject(expected);
    expect(await getConfig(venue)).toMatchObject(expected);
  });

  it("merges duplicate, overlapping and adjacent entries", async () => {
    const venue = await seedVenue();
    const res = await setConfig(venue, {
      blockedDates: [
        `${YEAR}-12-24`,
        `${YEAR}-12-24`,
        { from: `${YEAR}-12-20`, to: `${YEAR}-12-23` },
        { from: `${YEAR}-12-22`, to: `${YEAR}-12-25` },
        `${YEAR}-12-30`,
      ],
    });
    expect(res.body.blockedDates).toEqual([
      { from: `${YEAR}-12-20`, to: `${YEAR}-12-25` },
      { from: `${YEAR}-12-30`, to: `${YEAR}-12-30` },
    ]);
  });

  it("accepts the largest allowed list and values at the bounds", async () => {
    const venue = await seedVenue();
    const dates = Array.from({ length: 366 }, (_, i) => addDays(`${YEAR}-01-01`, 2 * i));
    expect((await setConfig(venue, { blockedDates: dates })).status).toBe(200);
    expect((await setConfig(venue, { maxAdvanceDays: 0, maxActivePerGuestPerDay: 1 })).status).toBe(200);
    expect((await setConfig(venue, { maxAdvanceDays: 1000, maxActivePerGuestPerDay: 100 })).status).toBe(200);
  });

  it("rejects invalid values with invalid_request and changes nothing", async () => {
    const christmas = { from: `${YEAR}-12-25`, to: `${YEAR}-12-25` };
    const venue = await seedVenue({ maxAdvanceDays: 30, maxActivePerGuestPerDay: 3, blockedDates: [christmas] });
    const tooMany = Array.from({ length: 367 }, (_, i) => addDays(`${YEAR}-01-01`, i));
    const bad: Record<string, unknown>[] = [
      { maxAdvanceDays: -1 },
      { maxAdvanceDays: 1001 },
      { maxAdvanceDays: 1.5 },
      { maxAdvanceDays: "7" },
      { maxActivePerGuestPerDay: 0 },
      { maxActivePerGuestPerDay: 101 },
      { maxActivePerGuestPerDay: 2.5 },
      { maxActivePerGuestPerDay: true },
      { blockedDates: null },
      { blockedDates: `${YEAR}-12-25` },
      { blockedDates: tooMany },
      { blockedDates: [`${YEAR}-02-30`] },
      { blockedDates: [`${YEAR}-13-01`] },
      { blockedDates: [`${YEAR}-12-32`] },
      { blockedDates: [{ from: `${YEAR}-13-01`, to: `${YEAR}-13-02` }] },
      { blockedDates: [`${YEAR}-12-5`] },
      { blockedDates: [`25/12/${YEAR}`] },
      { blockedDates: [Number(`${YEAR}1225`)] },
      { blockedDates: [{ from: `${YEAR}-12-26`, to: `${YEAR}-12-25` }] },
      { blockedDates: [{ from: `${YEAR}-12-25` }] },
      { blockedDates: [{ from: `${YEAR}-12-25`, to: `${YEAR}-12-26`, note: "x" }] },
      { blockedDates: [[`${YEAR}-12-25`]] },
      { maxAdvanceDays: 5, blockedDates: ["nope"] },
    ];
    for (const body of bad) {
      const res = await setConfig(venue, body);
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(400);
      expect(res.body.code).toBe("invalid_request");
    }
    expect(await getConfig(venue)).toMatchObject({
      maxAdvanceDays: 30,
      maxActivePerGuestPerDay: 3,
      blockedDates: [christmas],
    });
  });

  it("needs an admin key", async () => {
    const venue = await seedVenue();
    for (const key of [venue.read, venue.write]) {
      const res = await setConfig(venue, { maxAdvanceDays: 3, blockedDates: [`${YEAR}-12-25`] }, key);
      expect(res.status).toBe(403);
    }
    expect(await getConfig(venue)).toMatchObject({ maxAdvanceDays: null, blockedDates: [] });
  });

  it("stays in its venue with an admin key", needsAdminKey, async () => {
    const venue = await seedVenue();
    const other = await seedVenue();
    const foreign = await setConfig(other, { maxAdvanceDays: 3 }, await venue.adminKey());
    expect(foreign.status).toBe(404);
    expect((await getConfig(other)).maxAdvanceDays).toBeNull();
  });
});

describe("the booking horizon", () => {
  it("allows exactly maxAdvanceDays ahead and refuses the next day", needsClock, async () => {
    const venue = await seedVenue({ maxAdvanceDays: 7 });
    await setClock(NOON);
    expect((await book(venue, addDays(TODAY, 7))).status).toBe(200);
    expectRefused(await book(venue, addDays(TODAY, 8)), 400, "beyond_booking_horizon");
    expectRefused(await book(venue, addDays(TODAY, 373)), 400, "beyond_booking_horizon");
  });

  it("allows today at 0 days and nothing later", needsClock, async () => {
    const venue = await seedVenue({ maxAdvanceDays: 0 });
    await setClock(NOON);
    expect((await book(venue, TODAY)).status).toBe(200);
    expectRefused(await book(venue, addDays(TODAY, 1)), 400, "beyond_booking_horizon");
  });

  it("counts nights from the current night in the venue time zone, not in UTC", needsClock, async () => {
    const venue = await seedVenue({ maxAdvanceDays: 1 });
    const [first, second] = [addDays(TODAY, 1), addDays(TODAY, 2)];
    // 05:30 in Madrid, past the day change there and not yet in UTC.
    await setClock(instantAt(first, "05:30"));
    expect((await book(venue, second)).status).toBe(200);
    expectRefused(await book(venue, addDays(TODAY, 3)), 400, "beyond_booking_horizon");
    const reason = (await explain(venue, addDays(TODAY, 3), "21:00")).reasons[0];
    expect(reason).toMatchObject({ code: "beyond_booking_horizon", details: { maxAdvanceDays: 1, latest: second } });
    // One hour earlier it is 04:30 in Madrid, still the night of TODAY, so the second day is a night too far.
    await setClock(instantAt(first, "04:30"));
    expect((await book(venue, first)).status).toBe(200);
    expectRefused(await book(venue, second), 400, "beyond_booking_horizon");
  });

  describe.each([
    // 7 times 24 hours from here is a night too many: the clock goes forward and the hour passes the day change.
    ["March", nextClockChange("march"), "04:30", -4],
    // And here a night too few: the clock goes back and the hour falls before the day change.
    ["October", nextClockChange("october"), "05:30", -3],
  ])("across the clock change of %s", (_, change, time, fromChange) => {
    const now = instantAt(addDays(change, -3), time);
    const last = addDays(change, fromChange + 7);
    const tooFar = addDays(last, 1);

    it("counts nights, not 24 hours each", needsClock, async () => {
      const venue = await seedVenue({ maxAdvanceDays: 7 });
      await setClock(now);
      expect((await book(venue, last)).status).toBe(200);
      expectRefused(await book(venue, tooFar), 400, "beyond_booking_horizon");
      const { reasons } = await explain(venue, tooFar, "21:00");
      expect(reasons[0]).toMatchObject({ code: "beyond_booking_horizon", details: { maxAdvanceDays: 7, latest: last } });
      expect([await listed(venue, last, "21:00"), await listed(venue, tooFar, "21:00")]).toEqual([true, false]);
    });

    // The last night is blocked, so neither date has a time and only the horizon tells them apart.
    it("tells a guest which night is past it", needsClock, async () => {
      const venue = await seedVenue({ maxAdvanceDays: 7, blockedDates: [{ from: last, to: last }] });
      const online = await venue.asAdmin("/online-booking", {
        method: "PUT",
        body: { enabled: true, privacyNoticeUrl: "https://example.com/privacy" },
      });
      await setClock(now);
      const read = async (date: string) =>
        (await request(`/v1/public/${online.body.bookingKey}/availability?date=${date}&partySize=2`)).body;
      expect(await read(last)).toMatchObject({ times: [], reason: null });
      expect(await read(tooFar)).toMatchObject({ times: [], reason: "beyond_horizon" });
    });
  });

  it("is not what refuses a walk-in of a later day, which nobody can seat now", needsClock, async () => {
    const venue = await seedVenue({ maxAdvanceDays: 1 });
    await setClock(NOON);
    expectRefused(await walkIn(venue, { date: addDays(TODAY, 21), time: "21:00" }), 409, "not_today");
  });

  it("shows the days past the horizon as unavailable", needsClock, async () => {
    const venue = await seedVenue({ maxAdvanceDays: 2 });
    await setClock(NOON);
    expect(await listed(venue, addDays(TODAY, 2), "21:00")).toBe(true);
    expect(await listed(venue, addDays(TODAY, 3), "21:00")).toBe(false);
    expect((await explain(venue, addDays(TODAY, 3), "21:00")).available).toBe(false);
  });
});

describe("blocked dates", () => {
  const range = { from: BLOCKED, to: addDays(BLOCKED, 2) };
  const single = addDays(BLOCKED, 7);
  const policy = { blockedDates: [range, { from: single, to: single }] };

  it("refuses a blocked single date and each end of a range, and allows the dates around them", async () => {
    const venue = await seedVenue(policy);
    for (const date of [BLOCKED, addDays(BLOCKED, 1), range.to, single]) {
      expectRefused(await book(venue, date), 400, "date_blocked");
    }
    for (const date of [addDays(BLOCKED, -1), addDays(BLOCKED, 3), addDays(single, -1), addDays(single, 1)]) {
      expect((await book(venue, date)).status, date).toBe(200);
    }
  });

  it("reports the blocked range in the explanation and lists no time that day", async () => {
    const venue = await seedVenue(policy);
    const answer = await explain(venue, addDays(BLOCKED, 1), "21:00");
    expect(answer.available).toBe(false);
    expect(answer.reasons[0]).toMatchObject({ code: "date_blocked", details: range });
    expect(await listed(venue, addDays(BLOCKED, 1), "21:00")).toBe(false);
    expect(await listed(venue, addDays(BLOCKED, 3), "21:00")).toBe(true);
  });

  it("does not hold a walk-in", needsClock, async () => {
    const venue = await seedVenue(policy);
    await setClock(instantAt(addDays(BLOCKED, 1), "21:00"));
    expect((await walkIn(venue, { date: addDays(BLOCKED, 1), time: "21:00" })).status).toBe(200);
  });

  it("leaves a booking made before the block alone, and lets other fields change", async () => {
    const venue = await seedVenue();
    const { id } = (await book(venue, BLOCKED)).body;
    await setConfig(venue, { blockedDates: [BLOCKED] });
    const res = await venue.post(`/reservations/${id}/modify`, { partySize: 3, commentary: "window" });
    expect(res.status).toBe(200);
    expect((await venue.get(`/reservations/${id}`)).body).toMatchObject({ status: "booked", date: BLOCKED, partySize: 3 });
  });

  it("applies a date set through the config route and stops applying it once cleared", async () => {
    const venue = await seedVenue();
    await setConfig(venue, { blockedDates: [BLOCKED] });
    expectRefused(await book(venue, BLOCKED), 400, "date_blocked");
    await setConfig(venue, { blockedDates: [] });
    expect((await book(venue, BLOCKED)).status).toBe(200);
  });
});

describe("the per-guest daily cap", () => {
  const DAY = daysAhead(10);

  it("allows exactly the cap and refuses the next booking on that date with a 409", async () => {
    const venue = await seedVenue({ maxActivePerGuestPerDay: 2 });
    expect((await bookFor(venue, DAY, GUEST, "19:00")).status).toBe(200);
    expect((await bookFor(venue, DAY, GUEST, "21:00")).status).toBe(200);
    expectRefused(await bookFor(venue, DAY, GUEST, "22:00"), 409, "guest_booking_limit");
    expect((await bookFor(venue, addDays(DAY, 1), GUEST, "21:00")).status).toBe(200);
  });

  it("refuses the second booking at a cap of 1", async () => {
    const venue = await seedVenue({ maxActivePerGuestPerDay: 1 });
    expect((await bookFor(venue, DAY)).status).toBe(200);
    expectRefused(await bookFor(venue, DAY, GUEST, "19:00"), 409, "guest_booking_limit");
  });

  it("does not count cancelled bookings, and counts a seated one", needsClock, async () => {
    const venue = await seedVenue({ maxActivePerGuestPerDay: 1 });
    const id = (await bookFor(venue, DAY)).body.id;
    expectRefused(await bookFor(venue, DAY, GUEST, "19:00"), 409, "guest_booking_limit");
    expect((await venue.post(`/reservations/${id}/cancel`, undefined)).status).toBe(200);
    const again = await bookFor(venue, DAY, GUEST, "19:00");
    expect(again.status).toBe(200);
    const next = again.body.id;
    await setClock(instantAt(DAY, "19:00"));
    expect((await venue.post(`/reservations/${next}/status`, { status: "seated" })).status).toBe(200);
    expectRefused(await bookFor(venue, DAY, GUEST, "22:00"), 409, "guest_booking_limit");
  });

  it("counts per guest, reading the same email in another case as the same guest", async () => {
    const venue = await seedVenue({ maxActivePerGuestPerDay: 1 });
    expect((await bookFor(venue, DAY, GUEST)).status).toBe(200);
    expectRefused(await bookFor(venue, DAY, "ANA@Example.com", "19:00"), 409, "guest_booking_limit");
    expect((await bookFor(venue, DAY, "bea@example.com", "19:00")).status).toBe(200);
  });

  it("counts per venue", async () => {
    const venue = await seedVenue({ maxActivePerGuestPerDay: 1 });
    const other = await seedVenue({ maxActivePerGuestPerDay: 1 });
    const free = await seedVenue();
    expect((await bookFor(venue, DAY)).status).toBe(200);
    expect((await bookFor(other, DAY)).status).toBe(200);
    expect((await bookFor(free, DAY)).status).toBe(200);
    expect((await bookFor(free, DAY, GUEST, "19:00")).status).toBe(200);
    expectRefused(await bookFor(other, DAY, GUEST, "19:00"), 409, "guest_booking_limit");
  });

  it("does not apply to a booking without a usable contact", async () => {
    const venue = await seedVenue({ maxActivePerGuestPerDay: 1 });
    for (const time of ["19:00", "20:00", "21:00"]) {
      expect((await book(venue, DAY, { time })).status).toBe(200);
    }
    for (const time of ["19:15", "20:15"]) {
      expect((await book(venue, DAY, { time, guest: { name: "Ana", contact: "not a contact" } })).status).toBe(200);
    }
  });

  it("does not hold a walk-in, and a walk-in does not block the guest from booking", needsClock, async () => {
    const venue = await seedVenue({ maxActivePerGuestPerDay: 1 });
    expect((await bookFor(venue, DAY)).status).toBe(200);
    await setClock(instantAt(DAY, "19:00"));
    const walk = await walkIn(venue, { date: DAY, time: "19:00", guest: { contact: GUEST } });
    expect(walk.status).toBe(200);
  });

  it("is not applied by availability and the explanation, which do not know the guest", async () => {
    const venue = await seedVenue({ maxActivePerGuestPerDay: 1 });
    expect((await bookFor(venue, DAY)).status).toBe(200);
    expect((await explain(venue, DAY, "19:00")).available).toBe(true);
    expect(await listed(venue, DAY, "19:00")).toBe(true);
  });

  it("replays an idempotent create without counting it twice", async () => {
    const venue = await seedVenue({ maxActivePerGuestPerDay: 1 });
    const send = () =>
      venue.post("/reservations", { date: DAY, time: "21:00", partySize: 2, guest: { contact: GUEST } }, { idempotencyKey: "bp-replay" });
    const first = await send();
    const second = await send();
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
  });

  it("never exceeds the cap under concurrent creates by one guest", async () => {
    const venue = await seedVenue({ maxActivePerGuestPerDay: 2 });
    const times = ["19:00", "19:15", "19:30", "19:45", "20:00", "20:15", "20:30", "20:45"];
    const results = await Promise.all(times.map((time) => bookFor(venue, DAY, GUEST, time)));
    const bodies = results.map((r) => ({ status: r.status, code: r.body.code }));
    expect(bodies.filter((b) => b.status === 200)).toHaveLength(2);
    expect(bodies.filter((b) => b.code === "guest_booking_limit")).toHaveLength(6);
    // Every create above used the venue's write key, so its own list holds every row one of them could have stored.
    expect((await venue.get("/reservations", venue.write)).body.reservations).toHaveLength(2);
  });
});

describe("create, availability and the explanation agree", () => {
  it("over a grid of dates, times and rules", needsClock, async () => {
    const venue = await seedVenue();
    const blocked = addDays(TODAY, 1);
    const put = await setConfig(venue, {
      maxAdvanceDays: 4,
      blockedDates: [{ from: blocked, to: blocked }, addDays(TODAY, 3)],
    });
    expect(put.status).toBe(200);
    await setClock(NOON);
    const dates = Array.from({ length: 7 }, (_, i) => addDays(TODAY, i));
    const outcomes = new Set<string>();
    for (const date of dates) {
      for (const time of ["19:00", "21:00", "22:45"]) {
        const answer = await explain(venue, date, time);
        const free = await listed(venue, date, time);
        const res = await book(venue, date, { time });
        const created = res.status === 200;
        expect(answer.available, `${date} ${time} explain`).toBe(created);
        expect(free, `${date} ${time} availability`).toBe(created);
        if (!created) expect(res.body.code, `${date} ${time} code`).toBe(answer.reasons[0].code);
        outcomes.add(created ? "created" : answer.reasons[0].code);
      }
    }
    expect([...outcomes].sort()).toEqual(["beyond_booking_horizon", "created", "date_blocked"]);
  });
});
