// The demo restaurant at any hour (ADR-0022, ADR-0031): the night running, its bookings after midnight and the
// evenings around it. `Date` is faked at fixed instants, so nothing here depends on when the tests run.
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.PUBLIC_CHALLENGE_SECRET = "test-secret-for-the-public-form-challenge";
  // `dietaryField` refuses a value with the switch off.
  process.env.DIETARY = "on";
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { user } from "../src/db/schema";
import { provisionSandbox } from "../src/demo/provision";
import { DEMO_TEMPLATE, planReservations, settle } from "../src/demo/template";
import { dietaryField } from "../src/lib/dietary";
import { challengeConfigFromEnv, issueChallenge, solve } from "../src/lib/public-challenge";
import { getAvailability, listByNights } from "../src/lib/reservations";
import { addDays, toTimestamp } from "../src/lib/time";

const { timezone } = DEMO_TEMPLATE.venue;
const challengeConfig = challengeConfigFromEnv();
const LATE = DEMO_TEMPLATE.lateTonight.map((b) => b.name);

// `late` is the status of the 23:30, 00:15 and 00:30 bookings of the night. A booking starting this minute has not
// started yet. `walkIn` says whether a service is open.
const INSTANTS = [
  { at: "00:30 on a winter night", now: "2026-12-04T23:30:00Z", night: "2026-12-04", late: ["seated", "seated", "booked"], walkIn: true },
  { at: "04:59, a minute before the day change", now: "2026-12-05T03:59:00Z", night: "2026-12-04", late: ["seated", "seated", "seated"], walkIn: false },
  { at: "05:00, the day change", now: "2026-12-05T04:00:00Z", night: "2026-12-05", late: ["booked", "booked", "booked"], walkIn: false },
  { at: "12:00", now: "2026-12-05T11:00:00Z", night: "2026-12-05", late: ["booked", "booked", "booked"], walkIn: false },
  { at: "23:45", now: "2026-12-05T22:45:00Z", night: "2026-12-05", late: ["seated", "booked", "booked"], walkIn: true },
  { at: "00:30 before the clock goes back", now: "2026-10-24T22:30:00Z", night: "2026-10-24", late: ["seated", "seated", "booked"], walkIn: true },
  { at: "the second 02:30 as the clock goes back", now: "2026-10-25T01:30:00Z", night: "2026-10-24", late: ["seated", "seated", "seated"], walkIn: false },
  { at: "04:59 after the clock went forward", now: "2027-03-28T02:59:00Z", night: "2027-03-27", late: ["seated", "seated", "seated"], walkIn: false },
  { at: "23:45 on the evening before the clock goes forward", now: "2027-03-27T22:45:00Z", night: "2027-03-27", late: ["seated", "booked", "booked"], walkIn: true },
];

beforeAll(async () => {
  await migrateDb();
});

describe.each(INSTANTS)("the demo restaurant built at $at", ({ now, night, late, walkIn }) => {
  const instant = new Date(now);

  it("gives each invented allergy or diet to one booking, none of them halal or kosher", () => {
    const given = planReservations(DEMO_TEMPLATE, instant).filter((p) => p.dietary);
    expect(given.map((p) => [p.day, p.time, p.dietary])).toEqual(
      expect.arrayContaining(DEMO_TEMPLATE.dietary.map((d) => [d.day, d.time, d.value])),
    );
    expect(given).toHaveLength(DEMO_TEMPLATE.dietary.length);
    for (const p of given) {
      expect(dietaryField({ ...p.dietary, consented: true })).toEqual({ ...p.dietary, consentVersion: null });
      expect(p.dietary!.diets.filter((d) => d === "halal" || d === "kosher")).toEqual([]);
    }
  });

  it("plans every time on its night, and settles nothing that has not started", () => {
    const plan = planReservations(DEMO_TEMPLATE, instant);
    for (const p of plan) expect(p.date).toBe(addDays(night, p.time < "05:00" ? p.day + 1 : p.day));
    expect(plan.filter((p) => LATE.includes(p.guestName)).map((p) => [p.day, p.time])).toEqual([
      [0, "23:30"],
      [0, "00:15"],
      [0, "00:30"],
    ]);
    const full = plan.filter((p) => p.commentary === DEMO_TEMPLATE.fullService.commentary);
    expect(full.length).toBe(DEMO_TEMPLATE.tables.length);
    expect(full.every((p) => p.date === addDays(night, 1))).toBe(true);
    expect(plan.filter((p) => p.day < 0).map((p) => p.date)).toEqual(Array(3).fill(addDays(night, -1)));
    for (const s of settle(DEMO_TEMPLATE, plan, instant)) {
      if (s.action === "modify") continue;
      const { date, time } = plan[s.index]!;
      expect(toTimestamp(date, time, timezone).getTime()).toBeLessThan(instant.getTime());
    }
  });

  it("puts a booking to arrive first in this night and in the next when there is one service all day", () => {
    const plan = planReservations(DEMO_TEMPLATE, instant, true);
    const settled = new Set(settle(DEMO_TEMPLATE, plan, instant).map((s) => s.index));
    const { name, partySize } = DEMO_TEMPLATE.allDayArrival;
    for (const day of [0, 1]) {
      const [first] = plan.filter((p) => p.day === day).sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
      expect([first!.guestName, first!.partySize]).toEqual([name, partySize]);
      if (day === 0) expect(settled.has(plan.indexOf(first!))).toBe(false);
      // Inside the all-day service, or the API would refuse to take it.
      expect(first!.time >= DEMO_TEMPLATE.allDayService.openStart).toBe(true);
    }
    expect(DEMO_TEMPLATE.tables.some((t) => t.seats >= partySize)).toBe(true);
    expect(plan.length).toBe(planReservations(DEMO_TEMPLATE, instant).length + 2);
  });

  describe("provisioned", () => {
    let venueId: string;
    let bookingKey: string;

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(instant);
      vi.stubEnv("DEMO_MODE", "1");
      await db.execute(
        sql`TRUNCATE TABLE demo_sandbox, account, session, verification, "user", venue_memberships, sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guests, guest_audit, self_service_links, grants, api_keys, services, tables, floor_items, webhook_endpoints, venue_online_booking, venues, invitations, guest_blocklist RESTART IDENTITY CASCADE`,
      );
      const id = crypto.randomUUID();
      const email = `night-${id}@example.com`;
      await db.insert(user).values({ id, name: "V", email, emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
      const sandbox = await provisionSandbox(db, id);
      venueId = sandbox.venueId;
      bookingKey = sandbox.bookingKey!;
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    });

    it("holds every planned booking, the late ones by what the clock says", async () => {
      const plan = planReservations(DEMO_TEMPLATE, instant);
      const all = await listByNights(db, venueId, addDays(night, -2), addDays(night, 10));
      const walkIns = all.filter((r) => r.guestName === DEMO_TEMPLATE.walkIn.name);
      expect(walkIns.length).toBe(walkIn ? 1 : 0);
      expect(all.length).toBe(plan.length + walkIns.length);

      const mine = LATE.map((name) => all.find((r) => r.guestName === name)!);
      expect(mine.map((r) => r.status)).toEqual(late);
      expect(mine.map((r) => [r.serviceDate, r.date, r.time, r.service])).toEqual([
        [night, night, "23:30", "Cenas"],
        [night, addDays(night, 1), "00:15", "Cenas"],
        [night, addDays(night, 1), "00:30", "Cenas"],
      ]);
      expect(mine.every((r) => r.tableIds.length > 0)).toBe(true);

      for (const r of all.filter((x) => x.status !== "booked" && x.status !== "cancelled")) {
        expect(toTimestamp(r.date, r.time, timezone).getTime(), `${r.guestName} ${r.status}`).toBeLessThanOrEqual(
          instant.getTime(),
        );
      }
      const before = all.filter((r) => r.serviceDate === addDays(night, -1));
      expect(before.map((r) => r.status).sort()).toEqual(["booked", "booked", "seated"]);

      for (const partySize of [1, 8]) {
        const grid = await getAvailability(db, venueId, addDays(night, 1), partySize);
        if (typeof grid === "string") throw new Error(grid);
        expect(grid["Cenas"]!.find((s) => s.time === DEMO_TEMPLATE.fullService.time)!.available).toBe(false);
      }
    });

    it("reads the day after tomorrow as full, so the widget offers the waitlist", async () => {
      const day = addDays(night, DEMO_TEMPLATE.fullDay.day);
      const { minPartySize, maxPartySize } = DEMO_TEMPLATE.onlineBooking as { minPartySize: number; maxPartySize: number };
      const statusOf = async (partySize: number) => {
        const res = await app.request(`/v1/public/${bookingKey}/days?from=${day}&count=1&partySize=${partySize}`);
        expect(res.status).toBe(200);
        return ((await res.json()) as { days: unknown[] }).days[0];
      };
      const full = { date: day, status: "full", firstTime: null };
      // A day with no table for the smallest party has none for a larger one.
      for (const party of [minPartySize, maxPartySize]) expect(await statusOf(party), `party of ${party}`).toEqual(full);
      // And it stays so as the visitor comes back, into the evening of that day itself.
      vi.setSystemTime(toTimestamp(day, "22:30", timezone));
      expect(await statusOf(minPartySize)).toEqual(full);
    });

    it("offers the diner the next evening around the full time, and its times after midnight", async () => {
      const read = async (path: string) => {
        const res = await app.request(`/v1/public/${bookingKey}${path}`);
        expect(res.status).toBe(200);
        return res.json() as Promise<any>;
      };
      expect((await read("")).currentNight).toBe(night);

      const tomorrow = await read(`/availability?date=${addDays(night, 1)}&partySize=2`);
      expect(tomorrow.times).toContain("13:00");
      // The full dinner holds every table from 21:00 to 23:00, and a turn is two hours.
      expect(tomorrow.times.filter((time: string) => time >= "20:00")).toEqual(["23:00", "23:15", "23:30", "23:45"]);
      expect(tomorrow.afterMidnight.date).toBe(addDays(night, 2));
      expect(tomorrow.afterMidnight.times).toEqual(["00:00", "00:15", "00:30", "00:45"]);

      // The form check reads the real clock, whatever `Date` says.
      const challenge = issueChallenge(challengeConfig, bookingKey, vi.getRealSystemTime() - 10_000);
      const booked = await app.request(`/v1/public/${bookingKey}/reservations`, {
        method: "POST",
        headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          date: tomorrow.afterMidnight.date,
          time: "00:30",
          partySize: 2,
          guest: { name: "Visitante", contact: "visitante@example.com" },
          challenge,
          solution: solve(challenge),
        }),
      });
      expect(booked.status).toBe(200);
      const next = await listByNights(db, venueId, addDays(night, 1), addDays(night, 2));
      expect(next.find((r) => r.guestName === "Visitante")).toMatchObject({ time: "00:30", date: addDays(night, 2) });

      // Tonight offers what has not passed yet, on either side of midnight.
      const tonight = await read(`/availability?date=${night}&partySize=2`);
      const offered = [
        ...tonight.times.map((time: string) => toTimestamp(night, time, timezone)),
        ...(tonight.afterMidnight?.times ?? []).map((time: string) => toTimestamp(addDays(night, 1), time, timezone)),
      ];
      expect(offered.every((at: Date) => at.getTime() >= instant.getTime())).toBe(true);
      expect(offered.length > 0).toBe(instant < toTimestamp(addDays(night, 1), "00:45", timezone));
    });
  });
});
