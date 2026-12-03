// C98: a guest books online the starts after midnight of a service that opens on the chosen day.
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const mail = vi.hoisted(() => {
  process.env.PUBLIC_CHALLENGE_SECRET = "test-secret-for-the-public-form-challenge";
  process.env.PUBLIC_POW_DIFFICULTY = "4";
  return [] as unknown[][];
});

vi.mock("../src/lib/mailer", async (original) => ({
  ...(await original<typeof import("../src/lib/mailer")>()),
  sendEmail: async (...message: unknown[]) => {
    mail.push(message);
  },
}));

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { reservations, services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { formatEmailDay } from "../src/lib/email-messages";
import { icsInstant } from "../src/lib/ics";
import { challengeConfigFromEnv, issueChallenge, solve } from "../src/lib/public-challenge";
import { addDays, isoWeekday, nightOf, toTimestamp } from "../src/lib/time";
import { saturdayAhead } from "./dates";

const ZONE = "Europe/Madrid";
const SATURDAY = saturdayAhead();
const SUNDAY = addDays(SATURDAY, 1);
const FRIDAY = addDays(SATURDAY, -1);
const LATE = ["00:00", "00:30"];
const EVENING = ["22:00", "22:30", "23:00", "23:30"];

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guests, guest_blocklist, grants, api_keys, services, tables, venue_online_booking, venues RESTART IDENTITY CASCADE`,
  );
});
afterEach(() => vi.useRealTimers());

interface Venue {
  id: string;
  admin: string;
  key: string;
}

let venueCount = 0;
/** One table for four and a night from 22:00 to 01:00, with a 30-minute grid and 30-minute turns. */
async function makeVenue(
  opts: { venue?: Partial<typeof venues.$inferInsert>; settings?: Record<string, unknown>; zones?: string[] } = {},
): Promise<Venue> {
  venueCount += 1;
  const id = `night-${venueCount}`;
  const admin = `${id}-admin`;
  await db.insert(venues).values({
    enabled: true,
    id,
    name: `Casa ${venueCount}`,
    timezone: ZONE,
    slotIntervalMinutes: 30,
    lastSeatingOffsetMinutes: 30,
    turnTimes: [{ maxPartySize: 20, minutes: 30 }],
    ...opts.venue,
  });
  await db.insert(services).values({ venueId: id, name: "night", openStart: "22:00", openEnd: "01:00" });
  const zones = opts.zones ?? [""];
  await db
    .insert(tables)
    .values(zones.map((zone, i) => ({ id: `${id}-t${i}`, venueId: id, name: `T${i}`, seats: 4, zone })));
  await addKey(db, admin, `admin-${id}`, [id], "admin");
  const res = await app.request(`/v1/venues/${id}/online-booking`, {
    method: "PUT",
    headers: { apikey: admin, "content-type": "application/json" },
    body: JSON.stringify({ enabled: true, privacyNoticeUrl: "https://casa.example.com/privacy", ...opts.settings }),
  });
  if (res.status !== 200) throw new Error(`enable failed: ${await res.text()}`);
  return { id, admin, key: (await res.json()).bookingKey };
}

interface After {
  date: string;
  times: string[];
  slots?: { time: string; zones?: string[]; service?: string }[];
}

async function availability(v: Venue, date: string, query = "") {
  const res = await app.request(`/v1/public/${v.key}/availability?date=${date}&partySize=2${query}`);
  expect(res.status).toBe(200);
  return (await res.json()) as {
    date: string;
    times: string[];
    reason: string | null;
    slots?: After["slots"];
    afterMidnight?: After;
  };
}

async function day(v: Venue, date: string) {
  const res = await app.request(`/v1/public/${v.key}/days?from=${date}&days=1&partySize=2`);
  expect(res.status).toBe(200);
  return (await res.json()).days[0] as Record<string, unknown>;
}

let contacts = 0;
async function book(v: Venue, date: string, time: string, contact = `guest${++contacts}@example.com`) {
  const challenge = issueChallenge(challengeConfigFromEnv(), v.key, Date.now() - 10_000);
  const res = await app.request(`/v1/public/${v.key}/reservations`, {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({
      date,
      time,
      partySize: 2,
      locale: "en",
      guest: { name: "Guest", contact },
      challenge,
      solution: await solve(challenge),
    }),
  });
  return { status: res.status, body: await res.json() };
}

const stored = (v: Venue) => db.select().from(reservations).where(eq(reservations.venueId, v.id));

function clockAt(date: string, time: string) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(toTimestamp(date, time, ZONE));
}

describe("public availability after midnight (C98)", () => {
  it("lists them apart, with their own date, and leaves `times` to the date asked", async () => {
    const v = await makeVenue();
    const answer = await availability(v, SATURDAY);
    expect(answer).toEqual({
      date: SATURDAY,
      partySize: 2,
      times: EVENING,
      reason: null,
      afterMidnight: { date: SUNDAY, times: LATE },
    });
    expect(await day(v, SATURDAY)).toEqual({
      date: SATURDAY,
      status: "available",
      firstTime: "22:00",
      afterMidnight: { date: SUNDAY, firstTime: "00:00" },
    });
  });

  it("says nothing new for a service that closes before midnight", async () => {
    const v = await makeVenue();
    await db.update(services).set({ openEnd: "23:30" }).where(eq(services.venueId, v.id));
    expect(Object.keys(await availability(v, SATURDAY)).sort()).toEqual(["date", "partySize", "reason", "times"]);
    expect(Object.keys(await day(v, SATURDAY)).sort()).toEqual(["date", "firstTime", "status"]);
  });

  it("books the night that was listed, on the date given with the time", async () => {
    const v = await makeVenue();
    const { afterMidnight } = await availability(v, SATURDAY);
    const created = await book(v, afterMidnight!.date, "00:30");
    expect(created.status).toBe(200);
    expect(created.body.reservation).toMatchObject({ date: SUNDAY, time: "00:30" });
    const [row] = await stored(v);
    expect(row).toMatchObject({ date: SUNDAY, service: "night", startsAt: toTimestamp(SUNDAY, "00:30", ZONE) });
    expect((await availability(v, SATURDAY)).afterMidnight).toEqual({ date: SUNDAY, times: ["00:00"] });
    // The next night's list is another night: it keeps its own 00:30.
    expect((await availability(v, SUNDAY)).afterMidnight!.times).toEqual(LATE);

    const view = await app.request("/v1/public/self-service", {
      headers: { "X-Self-Service-Token": created.body.selfServiceToken },
    });
    expect(await view.json()).toMatchObject({ date: SUNDAY, time: "00:30" });
  });

  it("keeps `full` and a null `firstTime` for a day free only after midnight, and gives the way in", async () => {
    const v = await makeVenue();
    for (const time of EVENING) expect((await book(v, SATURDAY, time)).status).toBe(200);
    expect(await availability(v, SATURDAY)).toEqual({
      date: SATURDAY,
      partySize: 2,
      times: [],
      reason: null,
      afterMidnight: { date: SUNDAY, times: LATE },
    });
    expect(await day(v, SATURDAY)).toEqual({
      date: SATURDAY,
      status: "full",
      firstTime: null,
      afterMidnight: { date: SUNDAY, firstTime: "00:00" },
    });
  });

  it("filters by zone and names the service, like `slots`", async () => {
    const v = await makeVenue({ zones: ["Sala", "Terraza"], settings: { publicZones: ["Sala", "Terraza"], showServiceNames: true } });
    expect((await book(v, SUNDAY, "00:00")).status).toBe(200);
    const [taken] = await stored(v);
    expect(taken!.date).toBe(SUNDAY);
    const all = await availability(v, SATURDAY);
    const free = all.afterMidnight!.slots!;
    expect(free.map((s) => s.time)).toEqual(LATE);
    expect(all.afterMidnight!.times).toEqual(LATE);
    expect(free[0]!.zones).toHaveLength(1);
    expect(free[1]).toEqual({ time: "00:30", zones: ["Sala", "Terraza"], service: "night" });
    const busyZone = ["Sala", "Terraza"].find((z) => !free[0]!.zones!.includes(z))!;
    const narrowed = await availability(v, SATURDAY, `&zone=${busyZone}`);
    expect(narrowed.afterMidnight!.times).toEqual(["00:30"]);
    expect(narrowed.afterMidnight!.slots!.map((s) => s.time)).toEqual(["00:30"]);
  });

  it("follows the online weekdays by the day the service opens", async () => {
    const v = await makeVenue({ settings: { weekdays: [isoWeekday(SATURDAY)] } });
    expect((await availability(v, SATURDAY)).afterMidnight).toEqual({ date: SUNDAY, times: LATE });
    expect(await availability(v, SUNDAY)).not.toHaveProperty("afterMidnight");
    expect((await book(v, SUNDAY, "00:30")).status).toBe(200);
  });
});

describe("the date rules apply to the night of the time, as on a create (C98, C103)", () => {
  async function offersWhatItCreates(v: Venue, opening: string, offered: boolean, code?: string) {
    const answer = await availability(v, opening);
    expect(answer.afterMidnight?.times).toEqual(offered ? LATE : undefined);
    expect("afterMidnight" in (await day(v, opening))).toBe(offered);
    const created = await book(v, addDays(opening, 1), "00:30");
    if (offered) expect(created.status).toBe(200);
    else expect(created.body).toMatchObject({ code });
    return answer;
  }

  it("a blocked next date leaves them", async () => {
    const v = await makeVenue({ venue: { blockedDates: [{ from: SUNDAY, to: SUNDAY }] } });
    const answer = await offersWhatItCreates(v, SATURDAY, true);
    expect(answer.times).toEqual(EVENING);
  });

  it("a blocked opening date takes them away", async () => {
    const v = await makeVenue({ venue: { blockedDates: [{ from: SATURDAY, to: SATURDAY }] } });
    expect(await day(v, SATURDAY)).toMatchObject({ status: "closed", firstTime: null });
    const answer = await offersWhatItCreates(v, SATURDAY, false, "date_blocked");
    expect(answer.times).toEqual([]);
  });

  it("the last night of the horizon keeps them", async () => {
    const v = await makeVenue({ settings: { maxAdvanceDays: 10 } });
    const tonight = nightOf(new Date(), "05:00", ZONE);
    await offersWhatItCreates(v, addDays(tonight, 11), false, "beyond_booking_horizon");
    await offersWhatItCreates(v, addDays(tonight, 10), true);
  });

  it("the guest's daily cap counts on the night", async () => {
    const v = await makeVenue({ venue: { maxActivePerGuestPerDay: 1 } });
    const contact = "cap@example.com";
    expect((await book(v, SUNDAY, "00:30", contact)).status).toBe(200);
    expect((await book(v, SATURDAY, "22:00", contact)).body).toMatchObject({ code: "guest_booking_limit" });
    expect((await book(v, SUNDAY, "22:00", contact)).status).toBe(200);
  });

  it("late in the evening today reads `closed` and still offers the night", async () => {
    clockAt(FRIDAY, "23:45");
    const v = await makeVenue();
    expect(await day(v, FRIDAY)).toEqual({
      date: FRIDAY,
      status: "closed",
      firstTime: null,
      afterMidnight: { date: SATURDAY, firstTime: "00:00" },
    });
  });

  it("offers the rest of the current night, and nothing of a night that is over", async () => {
    clockAt(SATURDAY, "00:10");
    const v = await makeVenue();
    expect(await availability(v, FRIDAY)).toEqual({
      date: FRIDAY,
      partySize: 2,
      times: [],
      reason: null,
      afterMidnight: { date: SATURDAY, times: ["00:30"] },
    });
    expect(await day(v, FRIDAY)).toEqual({
      date: FRIDAY,
      status: "closed",
      firstTime: null,
      afterMidnight: { date: SATURDAY, firstTime: "00:30" },
    });
    const thursday = addDays(FRIDAY, -1);
    expect(await availability(v, thursday)).toEqual({ date: thursday, partySize: 2, times: [], reason: "past_date" });
    expect(await day(v, thursday)).toEqual({ date: thursday, status: "outside_window", firstTime: null });
  });
});

describe("the emails of a booking after midnight (C98)", () => {
  it("name the calendar date, and the calendar file starts on it", async () => {
    const v = await makeVenue({ venue: { notificationsEnabled: true, resendApiKey: "re_test", fromEmail: "venue@example.invalid" } });
    mail.length = 0;
    expect((await book(v, SUNDAY, "00:30", "night@example.com")).status).toBe(200);
    await vi.waitFor(() => expect(mail.some((m) => m[2] === "night@example.com")).toBe(true));
    const [, , , subject, text, , attachments] = mail.find((m) => m[2] === "night@example.com") as [
      string,
      string,
      string,
      string,
      string,
      string,
      { content: string }[],
    ];
    expect(`${subject}\n${text}`).toContain(formatEmailDay(SUNDAY, "es"));
    expect(`${subject}\n${text}`).not.toContain(formatEmailDay(SATURDAY, "es"));
    const ics = Buffer.from(attachments[0]!.content, "base64").toString("utf8");
    expect(ics).toContain(`DTSTART:${icsInstant(toTimestamp(SUNDAY, "00:30", ZONE))}`);
  });
});
