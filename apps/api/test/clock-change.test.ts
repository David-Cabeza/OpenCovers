// C8: how a date and a wall-clock time become an instant, on the days the clock changes.
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { reservations, services, tables, venues } from "../src/db/schema";
import { DEMO_TEMPLATE, nightAhead } from "../src/demo/template";
import { addKey } from "../src/lib/api-keys";
import { linkExpiry } from "../src/lib/public-waitlist";
import { addDays, localDateTime, toTimestamp } from "../src/lib/time";

const QUARTER = 15 * 60_000;
/** Every day of 2026 and 2027 on which one of these zones changes its clock. Santiago changes at midnight. */
const CHANGE_DAYS = {
  "Europe/Madrid": ["2026-03-29", "2026-10-25", "2027-03-28", "2027-10-31"],
  "America/New_York": ["2026-03-08", "2026-11-01", "2027-03-14", "2027-11-07"],
  "Australia/Lord_Howe": ["2026-04-05", "2026-10-04", "2027-04-04", "2027-10-03"],
  "America/Santiago": ["2026-04-05", "2026-09-06", "2027-04-04", "2027-09-05"],
};
const ZONES = [...Object.keys(CHANGE_DAYS), "Asia/Kathmandu"];
const DAYS = [...new Set(Object.values(CHANGE_DAYS).flat())].sort();

const wall = (instant: number, zone: string) => {
  const { date, time } = localDateTime(new Date(instant), zone);
  return `${date}T${time}`;
};
/** A wall-clock time counted as if it were UTC, to measure the distance between two of them. */
const flat = (local: string) => Date.parse(`${local}:00Z`);

/**
 * What the compatible rule of Temporal and RFC 5545 asks for, worked out from the formatter alone: the instants that
 * read as each wall-clock time, the first of them, and for a time no instant reads as, the instant as far after the
 * last time before the gap as the clock says, which is the time moved forward by the length of the gap.
 */
function expectations(day: string, zone: string) {
  const first = Date.parse(`${addDays(day, -2)}T00:00:00Z`);
  const readings = new Map<string, number[]>();
  for (let t = first; t < first + 5 * 24 * 3_600_000; t += QUARTER) {
    const local = wall(t, zone);
    readings.set(local, [...(readings.get(local) ?? []), t]);
  }
  const out: { date: string; time: string; count: number; instant: number }[] = [];
  let before = { local: "", instant: 0 };
  for (let at = flat(`${addDays(day, -1)}T00:00`); at < flat(`${addDays(day, 2)}T00:00`); at += QUARTER) {
    const local = new Date(at).toISOString().slice(0, 16);
    const instants = readings.get(local) ?? [];
    if (instants.length > 0) before = { local, instant: instants[0]! };
    const instant = instants[0] ?? before.instant + (at - flat(before.local));
    out.push({ date: local.slice(0, 10), time: local.slice(11), count: instants.length, instant });
  }
  return out;
}

describe("toTimestamp around a clock change", () => {
  it.each(ZONES)("%s: every quarter hour of every change day", (zone) => {
    const wrong: string[] = [];
    for (const day of DAYS) {
      for (const { date, time, count, instant } of expectations(day, zone)) {
        const got = toTimestamp(date, time, zone).getTime();
        if (got !== instant) wrong.push(`${date} ${time} (read ${count} times): ${wall(got, zone)}`);
        else if (count > 0) expect(wall(got, zone)).toBe(`${date}T${time}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it.each(Object.entries(CHANGE_DAYS))("%s: the days above do hold skipped and repeated times", (zone, days) => {
    const counts = new Set(days.flatMap((day) => expectations(day, zone).map((e) => e.count)));
    expect([...counts].sort()).toEqual([0, 1, 2]);
  });

  it("takes the next day when the next midnight is skipped, and the first midnight when it repeats", () => {
    const midnight = (night: string, timezone: string) => linkExpiry(night, { timezone, dayChangeTime: "00:00" });
    expect(wall(midnight("2026-09-05", "America/Santiago").getTime(), "America/Santiago")).toBe("2026-09-06T01:00");
    expect(midnight("2026-10-31", "America/Havana").toISOString()).toBe("2026-11-01T04:00:00.000Z");
  });

  it("moves a date by calendar days, not by 24 hours, for the demo agenda", () => {
    // 23:30 on 27 March in Madrid. 24 hours later is 00:30 on the 29th.
    const now = new Date("2027-03-27T22:30:00Z");
    expect(nightAhead(DEMO_TEMPLATE, 1, now)).toBe("2027-03-28");
  });
});

const ZONE = "Europe/Madrid";
const VENUE = "clock";
const KEY = "clock-writer";

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guests, guest_blocklist, grants, api_keys, services, tables, venue_online_booking, venues RESTART IDENTITY CASCADE`,
  );
  await db.insert(venues).values({
    enabled: true,
    id: VENUE,
    name: "Casa Reloj",
    timezone: ZONE,
    slotIntervalMinutes: 30,
    turnTimes: [
      { maxPartySize: 2, minutes: 60 },
      { maxPartySize: 20, minutes: 300 },
    ],
  });
  await db.insert(services).values({ venueId: VENUE, name: "night", openStart: "20:00", openEnd: "05:00" });
  await db.insert(tables).values(["a", "b", "c", "d"].map((id) => ({ id, venueId: VENUE, name: id, seats: 2 })));
  await addKey(db, KEY, "writer", [VENUE], "write");
});
afterEach(() => vi.useRealTimers());

async function call(path: string, body?: unknown) {
  const res = await app.request(`/v1/venues/${VENUE}${path}`, {
    method: body ? "POST" : "GET",
    headers: { apikey: KEY, "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    body: body ? JSON.stringify(body) : undefined,
  });
  expect(res.status).toBeLessThan(300);
  return (await res.json()) as any;
}

async function startsAt(id: string) {
  const [row] = await db.select().from(reservations).where(eq(reservations.id, id));
  return row!.startsAt.toISOString();
}

const clockAt = (instant: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(instant));
};

describe("bookings on a clock-change night (C8)", () => {
  it.each([
    ["a time that exists once", "2027-03-28", "01:30", "01:30", "2027-03-28T00:30:00.000Z"],
    ["a skipped time", "2027-03-28", "02:30", "03:30", "2027-03-28T01:30:00.000Z"],
    ["a repeated time", "2027-10-31", "02:30", "02:30", "2027-10-31T00:30:00.000Z"],
    ["the time after the repeat", "2027-10-31", "03:00", "03:00", "2027-10-31T02:00:00.000Z"],
  ])("books %s", async (_, date, time, read, instant) => {
    const created = await call("/reservations", { date, time, partySize: 2 });
    expect(created).toMatchObject({ date, time: read });
    expect(await startsAt(created.id)).toBe(instant);
  });

  // Five hours from 23:00 on 24 October 2026 end at 03:00, the clock having gone back once.
  it("reads the pacing slots after midnight at their own wall-clock time", async () => {
    await call("/reservations", { date: "2026-10-24", time: "23:00", partySize: 4 });
    const { pacing } = await call("/pacing?date=2026-10-24");
    const covers = Object.fromEntries(pacing[0].slots.map((s: any) => [s.time, s.covers]));
    expect([covers["02:30"], covers["03:00"], covers["03:30"]]).toEqual([4, 0, 0]);
  });

  // 01:30Z on 31 October 2027 is the second 02:30 in Madrid. Its date and time read back as the first one, an hour ago.
  it("seats a walk-in at the instant it arrives, in the repeated hour too", async () => {
    clockAt("2027-10-31T01:30:20Z");
    const seated = await call("/reservations/walk-in", { partySize: 2, tables: ["d"] });
    expect(seated).toMatchObject({ date: "2027-10-31", time: "02:30", status: "seated" });
    expect(await startsAt(seated.id)).toBe("2027-10-31T01:30:00.000Z");

    const { tables: plan } = await call("/floor");
    expect(plan.find((t: any) => t.id === "d")).toMatchObject({ occupied: true, reservationId: seated.id });
  });
});
