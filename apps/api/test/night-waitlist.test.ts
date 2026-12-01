// C105 (ADR-0031 phase 5): the waitlist goes by service night.
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.PUBLIC_CHALLENGE_SECRET = "test-secret-for-the-night-waitlist";
  process.env.PUBLIC_POW_DIFFICULTY = "0";
});

vi.mock("../src/lib/mailer", async (original) => ({
  ...(await original<typeof import("../src/lib/mailer")>()),
  sendEmail: async () => {},
}));

import { migrateDb } from "../src/db/migrate";
import { waitlist } from "../src/db/schema";
import { solve } from "../src/lib/public-challenge";
import { runRetention } from "../src/lib/retention";
import { addDays, localDateTime, toTimestamp } from "../src/lib/time";
import { app, challengeFor, db, join, joinBody, joined, leave, makeVenue, readEntry, staff, staffList, type Venue } from "./waitlist-helpers";

const MADRID = "Europe/Madrid";
// A Friday. The tests at a fixed instant do not depend on the real clock.
const D = "2027-01-15";
const NEXT = addDays(D, 1);
const DINNER = [{ name: "dinner", openStart: "19:00", openEnd: "01:00" }];
// The challenge verifier keeps the real clock, so a challenge is issued on it even under a fake one.
const realNow = Date.now;

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE events, tombstones, idempotency_keys, table_allocations, reservations, guests, guest_audit, guest_blocklist, grants, api_keys, services, tables, venue_online_booking, sent_emails, waitlist, waitlist_links, self_service_links, venues RESTART IDENTITY CASCADE`,
  );
});

afterEach(() => vi.useRealTimers());

const clock = (date: string, time: string, zone = MADRID) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(toTimestamp(date, time, zone));
};

// The retention period is long, so the C18 rule takes no entry at any instant these tests pretend it is.
const venue = (options: Parameters<typeof makeVenue>[0] = {}) =>
  makeVenue({ prefix: "nw", services: DINNER, ...options, venue: { retentionDays: 3650, ...options.venue } });

/** A public entry as the join stores it, for any date, the ones a join refuses included. */
async function entry(v: Venue, date: string | null, contact = `${crypto.randomUUID()}@example.com`) {
  const id = crypto.randomUUID();
  await db.insert(waitlist).values({
    id,
    venueId: v.id,
    partySize: 2,
    zone: "",
    guestName: "Ana",
    guestContact: contact,
    ...(date === null ? {} : { date, source: "widget", consentAt: sql`now()` }),
  });
  return id;
}

const ids = async (v: Venue, date?: string) => (await staffList(v, date)).body.entries.map((e: { id: string }) => e.id).sort();
const stored = async (id: string) => (await db.select().from(waitlist).where(eq(waitlist.id, id)))[0];
const seat = (v: Venue, id: string) => staff(v, "POST", `/waitlist/${id}/seat`);

async function joinAt(v: Venue, date: string, contact: string) {
  const challenge = challengeFor(v.key, realNow() - 10_000);
  const guest = { name: "Ana", contact };
  return join(v.key, joinBody(v, { date, guest, challenge, solution: solve(challenge) }));
}

describe("C105 the staff queue and the seat", () => {
  it.each([
    ["23:00 on D", D, "23:00", D],
    ["00:30 on D+1", NEXT, "00:30", D],
    ["04:59 on D+1", NEXT, "04:59", D],
    ["05:00 on D+1", NEXT, "05:00", NEXT],
  ])("lists the current night at %s", async (_label, date, time, night) => {
    const v = await venue();
    const queue = await entry(v, null);
    const forD = await entry(v, D);
    const forNext = await entry(v, NEXT);
    const current = night === D ? forD : forNext;
    const other = night === D ? NEXT : D;
    clock(date, time);
    expect(await ids(v)).toEqual([queue, current].sort());
    expect(await ids(v, night)).toEqual([queue, current].sort());
    expect(await ids(v, other)).toEqual([night === D ? forNext : forD]);
  });

  it("seats tonight's entry after midnight as a walk-in now, and refuses the next night's", async () => {
    const v = await venue();
    const forD = await entry(v, D);
    const forNext = await entry(v, NEXT);
    clock(NEXT, "00:30");
    const refused = await seat(v, forNext);
    expect(refused.status).toBe(409);
    expect((await refused.json()).code).toBe("invalid_transition");
    expect((await stored(forNext))!.status).toBe("waiting");
    const seated = await seat(v, forD);
    expect(seated.status).toBe(200);
    expect(await seated.json()).toMatchObject({ date: NEXT, serviceDate: D });
    expect((await stored(forD))!.status).toBe("seated");
  });

  it("refuses last night's entry from the day change on", async () => {
    const v = await venue({ services: [{ name: "allday", openStart: "00:00", openEnd: "23:59" }] });
    const forD = await entry(v, D);
    clock(NEXT, "05:00");
    const res = await seat(v, forD);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("invalid_transition");
  });
});

describe("C105 the public join", () => {
  it.each([
    [D, "18:00"],
    [D, "23:50"],
    [NEXT, "00:30"],
    [NEXT, "04:59"],
    [NEXT, "05:00"],
  ])("takes exactly the dates /days gives as available or full, at %s %s", async (date, time) => {
    // One table, so a party of 6 reads `full` on every date with a start still open.
    const v = await venue({ tables: 1 });
    clock(date, time);
    for (const partySize of [2, 6]) {
      const res = await app.request(`/v1/public/${v.key}/days?from=${addDays(D, -1)}&days=4&partySize=${partySize}`);
      const { days } = (await res.json()) as { days: { date: string; status: string }[] };
      for (const day of days) {
        const challenge = challengeFor(v.key, realNow() - 10_000);
        const answer = await join(v.key, joinBody(v, { date: day.date, partySize, challenge, solution: solve(challenge) }));
        const open = day.status === "available" || day.status === "full";
        expect(answer.status, `${day.date} for ${partySize} is ${day.status}`).toBe(open ? 200 : 409);
      }
    }
  });

  it("refuses a date before the current night", async () => {
    const v = await venue();
    clock(NEXT, "00:30");
    const res = await joinAt(v, addDays(D, -1), "before@example.com");
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("waitlist_unavailable");
  });

  it.each([
    ["00:30", 409],
    ["04:59", 409],
    ["05:00", 200],
  ])("counts the current night's entry toward the contact cap at %s", async (time, status) => {
    const v = await venue();
    const contact = `cap-${time.replace(":", "")}@example.com`;
    await entry(v, D, contact);
    await entry(v, addDays(D, 3), contact);
    clock(NEXT, time);
    expect((await joinAt(v, addDays(D, 5), contact)).status).toBe(status);
  });
});

describe("C105 retention", () => {
  it.each([
    ["05:00", "04:59", "05:00"],
    ["02:00", "01:59", "02:00"],
  ])("with a day change at %s keeps a public entry at %s and deletes it at %s", async (dayChangeTime, before, after) => {
    const v = await venue({ venue: { dayChangeTime } });
    const forD = await entry(v, D);
    const forNext = await entry(v, NEXT);
    await runRetention(db, toTimestamp(NEXT, before, MADRID));
    expect(await stored(forD)).toBeDefined();
    await runRetention(db, toTimestamp(NEXT, after, MADRID));
    expect(await stored(forD)).toBeUndefined();
    expect(await stored(forNext)).toBeDefined();
  });

  it("with a day change at 00:00 deletes it at midnight", async () => {
    const v = await venue({ venue: { dayChangeTime: "00:00" } });
    const forD = await entry(v, D);
    await runRetention(db, toTimestamp(D, "23:59", MADRID));
    expect(await stored(forD)).toBeDefined();
    await runRetention(db, toTimestamp(NEXT, "00:00", MADRID));
    expect(await stored(forD)).toBeUndefined();
  });
});

// The link expires by the database clock, which a test cannot set. So the venue is put in the zone where it is now
// between 03:00 and 04:00, whatever the hour of the run, and the day change is moved around that time.
describe("C105 the leave link, by the database clock", () => {
  function beforeDawn() {
    const now = new Date();
    let offset = 3 - now.getUTCHours();
    if (offset < -12) offset += 24;
    if (offset > 14) offset -= 24;
    // The sign of an `Etc/GMT` name is the reverse of its offset.
    const zone = offset === 0 ? "UTC" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
    const at = (minutes: number) => localDateTime(new Date(now.getTime() + minutes * 60_000), zone).time;
    return { zone, at, yesterday: addDays(localDateTime(now, zone).date, -1) };
  }

  const changeAt = async (v: Venue, dayChangeTime: string) =>
    expect((await staff(v, "PUT", "/config", { dayChangeTime })).status).toBe(200);

  it("works until the end of the entry's night, following a day change moved after the join", async () => {
    const { zone, at, yesterday } = beforeDawn();
    const v = await venue({ venue: { timezone: zone, dayChangeTime: "00:00" }, services: [{ name: "allday", openStart: "00:00", openEnd: "23:59" }] });
    const { token, entryId } = await joined(v, { date: addDays(yesterday, 3) });
    await db.update(waitlist).set({ date: yesterday }).where(eq(waitlist.id, entryId));
    // With 00:00 the night ended at the last midnight.
    expect((await readEntry(token)).status).toBe(404);

    // The night now runs until two minutes from now: it is still the current one.
    const end = at(2);
    await changeAt(v, end);
    const res = await readEntry(token);
    expect(res.status).toBe(200);
    expect((await res.json()).linkExpiresAt).toBe(toTimestamp(addDays(yesterday, 1), end, zone).toISOString());
    expect(await ids(v)).toEqual([entryId]);

    // It ended a minute ago.
    await changeAt(v, at(-1));
    expect((await readEntry(token)).status).toBe(404);
    expect((await leave(token)).status).toBe(404);
    expect(await ids(v)).toEqual([]);

    await changeAt(v, end);
    expect((await leave(token)).status).toBe(200);
  });
});
