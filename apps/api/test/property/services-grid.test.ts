// Property 10 (plan 4.5): for every permutation of the rows of services and every saved configuration, the availability
// grid is finite and the service a time is given to is the same; and a venue's event ids become visible in order.
//
// Kills B174 (overlapping services were picked by their stored order), B222 (a stored service time or slot interval
// looped or gave a huge grid), B003 (a service crossing midnight gave no slots) and B064 (a later event id could commit
// before an earlier one, so a feed cursor skipped it).
//
// Services are stored in a generated order, read, and stored again in other orders: the grid and the answer of a create
// at each probed time must not change. The configuration is whatever the database accepts (any HH:MM, 24:00, a 24-hour
// window, an interval from 1 to 240, overlaps), not only what the API would save.
//
// The last tests pin H3 (C100, the repeated hour of the autumn clock change) as known behaviour: `nightOf` can read an
// earlier night for a later instant when `dayChangeTime` falls in the hour the clock repeats, and in no other case.
import fc from "fast-check";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../../src/app";
import { db } from "../../src/db/client";
import { migrateDb } from "../../src/db/migrate";
import { events, services, tables, venues } from "../../src/db/schema";
import { addKey } from "../../src/lib/api-keys";
import { cancelReservation, createReservation, getEvents, modifyReservation } from "../../src/lib/reservations";
import { addDays, nightOf } from "../../src/lib/time";
import { JITTER, dropParkTrigger, installParkTrigger } from "../event-park";
import { SEED, runsOf } from "./config";
import { ZONES, offsetAt, timeOf, transitionsOf } from "./generators";
import { type ServiceScenario, intervalArb, oneServiceArb, orderedBy, serviceScenarioArb, writePlanArb } from "./generators-services";

const VENUE = "svc";
const KEY = "svc-admin";
const HEADERS = { apikey: KEY, "content-type": "application/json" };
const CLEAR = sql`TRUNCATE TABLE sent_emails, waitlist, events, venue_sequences, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`;
/** A Monday far enough ahead that no read is about the past, and clear of the March clock changes. */
const MONDAY = "2030-03-11";
/** The most starts a read evaluates for a date across all services (MAX_GRID_STARTS_PER_DATE, C8). */
const GRID_BOUND = 480;
const MINUTE_MS = 60_000;

beforeAll(async () => {
  await migrateDb();
  await db.execute(CLEAR);
  await installParkTrigger();
});
afterAll(async () => {
  await dropParkTrigger();
  await db.execute(CLEAR);
});

/**
 * `check` of config.ts, with a time limit: a run here is a database round trip, so shrinking a failure could outlast the
 * test's timeout and hide the counterexample. The limit stops the shrinking and reports the best one so far.
 */
async function check<T>(property: fc.IAsyncPropertyWithHooks<T> | fc.IPropertyWithHooks<T>, defaultRuns: number) {
  const details = await fc.check(property as fc.IAsyncProperty<T>, { numRuns: runsOf(defaultRuns), seed: SEED, interruptAfterTimeLimit: 80_000 });
  if (details.failed) {
    console.error(`property failed: pin it with { seed: ${details.seed}, path: "${details.counterexamplePath}" }`);
    throw new Error(`${fc.defaultReportMessage(details)}\n\nFailure: ${String((details.errorInstance as Error | null)?.message ?? details.errorInstance)}`);
  }
}

const fail = (what: string, detail: unknown): never => {
  throw new Error(`${what}\n${JSON.stringify(detail)}`);
};

type Row = { name: string; openStart: string; openEnd: string; days: number[] };
type Slot = { date: string; time: string; available: boolean };

async function seed(timezone: string, interval: number, rows: Row[], tableCount = 6) {
  await db.execute(CLEAR);
  await db.insert(venues).values({ enabled: true, id: VENUE, name: "Casa Svc", timezone, slotIntervalMinutes: interval });
  await db.insert(services).values(rows.map((r) => ({ venueId: VENUE, ...r })));
  await db.insert(tables).values(Array.from({ length: tableCount }, (_, i) => ({ venueId: VENUE, id: `t${i}`, name: `t${i}`, seats: 8 })));
  await addKey(db, KEY, "svc", [VENUE], "admin");
}

async function readGrid(date: string): Promise<Record<string, Slot[]>> {
  const res = await app.request(`/v1/venues/${VENUE}/availability?date=${date}&partySize=2`, { headers: HEADERS });
  const text = await res.text();
  if (res.status !== 200) return fail("availability refused a stored configuration", { status: res.status, body: text.slice(0, 300) });
  return (JSON.parse(text) as { availability: Record<string, Slot[]> }).availability;
}

let guests = 0;
/** What a create at a time answers: the service it gives the booking to, or the code that refuses it. */
async function answerOf(date: string, time: string): Promise<string> {
  const res = await app.request(`/v1/venues/${VENUE}/reservations`, {
    method: "POST",
    headers: { ...HEADERS, "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({ date, time, partySize: 2, guest: { name: "Guest", contact: `svc${++guests}@example.com` } }),
  });
  const text = await res.text();
  if (res.status >= 500) throw new Error(`5xx on a create: ${text.slice(0, 300)}`);
  const body = text ? (JSON.parse(text) as { service?: string; code?: string }) : {};
  return `${res.status}:${body.service ?? body.code}`;
}

const canonical = (grid: Record<string, Slot[]>) => JSON.stringify(Object.entries(grid).sort(([a], [b]) => a.localeCompare(b)));
const minutesOf = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

describe("services and the availability grid (property)", () => {
  it("the grid is finite and the same, and a time goes to the same service, whatever order the rows are stored in", async () => {
    await check(
      fc.asyncProperty(serviceScenarioArb, async (s: ServiceScenario) => {
        const date = addDays(MONDAY, s.dayOffset);
        const generated = s.services.map((x) => ({ name: x.name, openStart: x.openStart, openEnd: x.openEnd, days: x.days }));
        const orderings = [generated, orderedBy(generated, s.orders[0]!), orderedBy(generated, s.orders[1]!), [...generated].reverse()];
        let first: { grid: string; answers: string[]; order: string[] } | undefined;
        let probes: { date: string; time: string }[] = [];
        for (const rows of orderings) {
          await seed(s.timezone, s.interval, rows);
          // The read comes before the creates: they leave bookings the other orderings do not have yet.
          const grid = await readGrid(date);
          // Finite (B222): the bound across the services, and no start listed twice.
          const all = Object.values(grid).flat();
          if (all.length > GRID_BOUND) fail("the grid is not bounded", { starts: all.length, services: rows, interval: s.interval });
          for (const [name, slots] of Object.entries(grid)) {
            if (new Set(slots.map((x) => `${x.date} ${x.time}`)).size !== slots.length) fail("a service lists a start twice", { name, rows, interval: s.interval });
          }
          if (!first) {
            // The probes: starts the grid lists, and raw minutes (on the grid or not, inside a service or not).
            const starts = all.length === 0 ? [] : s.picks.map((p) => all[p % all.length]!);
            probes = [...starts.map((x) => ({ date: x.date, time: x.time })), ...s.minutes.map((m) => ({ date, time: timeOf(m) }))].slice(0, 5);
          }
          const answers: string[] = [];
          for (const p of probes) answers.push(await answerOf(p.date, p.time));
          const current = { grid: canonical(grid), answers, order: rows.map((r) => r.name) };
          if (!first) first = current;
          else {
            if (current.grid !== first.grid) fail("the grid depends on the order of the rows", { interval: s.interval, date, first: first.order, then: current.order, services: rows });
            if (JSON.stringify(current.answers) !== JSON.stringify(first.answers)) {
              fail("a time goes to another service when the rows are stored in another order", { probes, interval: s.interval, services: rows, first: first.answers, then: current.answers, firstOrder: first.order, thenOrder: current.order });
            }
          }
        }
      }),
      3,
    );
    expect(true).toBe(true);
  }, 120_000);

  // The worst stored configuration (B222): five 24-hour services on a 1-minute interval, 7200 starts if nothing bounded
  // the grid. The property above reaches it only by luck, so it is pinned here.
  it("the worst configuration the database takes still gives a bounded grid", async () => {
    const rows = ["alpha", "bravo", "charlie", "delta", "echo"].map((name) => ({ name, openStart: "00:00", openEnd: "24:00", days: [1, 2, 3, 4, 5, 6, 7] }));
    await seed("UTC", 1, [...rows].reverse());
    const grid = await readGrid(MONDAY);
    expect(Object.values(grid).flat().length).toBeLessThanOrEqual(GRID_BOUND);
    // The bound keeps the earliest services whole, by opening time and then name, whatever order the rows are stored in.
    expect(Object.keys(grid).sort()).toEqual(["alpha", "bravo", "charlie", "delta", "echo"]);
    expect(grid.alpha).toHaveLength(GRID_BOUND);
  }, 60_000);

  it("a service's window is covered by its grid, midnight crossings included, and nothing else is listed", async () => {
    await check(
      fc.asyncProperty(oneServiceArb, intervalArb, async (service, interval) => {
        await seed("UTC", interval, [service]);
        const grid = await readGrid(MONDAY);
        const start = minutesOf(service.openStart);
        const end0 = minutesOf(service.openEnd);
        const end = end0 <= start ? end0 + 1440 : end0;
        // The window is [start, end); the grid holds a start every `interval` minutes from `start`, at most the bound.
        const expected = Array.from({ length: Math.min(GRID_BOUND, Math.ceil((end - start) / interval)) }, (_, k) => {
          const m = start + k * interval;
          return { date: addDays(MONDAY, Math.floor(m / 1440)), time: timeOf(m % 1440) };
        });
        const listed = (grid.only ?? []).map((x) => ({ date: x.date, time: x.time }));
        if (JSON.stringify(listed) !== JSON.stringify(expected)) {
          fail("the grid does not cover the window", { service, interval, expectedFirst: expected.slice(0, 3), listedFirst: listed.slice(0, 3), expectedCount: expected.length, listedCount: listed.length });
        }
      }),
      3,
    );
    expect(true).toBe(true);
  }, 120_000);

  it("a venue's event ids become visible in order to a cursor that polls during concurrent writes", async () => {
    await check(
      fc.asyncProperty(writePlanArb, async (plan) => {
        await seed("UTC", 15, [{ name: "all", openStart: "00:00", openEnd: "24:00", days: [1, 2, 3, 4, 5, 6, 7] }], plan.writers);
        const origin = { channel: "api" as const, actor: JITTER };
        const seen: number[] = [];
        let cursor = 0;
        const poll = async () => {
          for (;;) {
            const page = await getEvents(db, VENUE, cursor, 50);
            for (const e of page) seen.push(e.id);
            if (page.length === 0) return;
            cursor = page[page.length - 1]!.id;
          }
        };
        let writing = true;
        const polling = (async () => {
          while (writing) await poll();
        })();
        await Promise.all(
          Array.from({ length: plan.writers }, async (_, w) => {
            for (let i = 0; i < plan.rounds; i++) {
              const key = `p-${w}-${i}`;
              const made = await createReservation(
                db,
                VENUE,
                { date: addDays("2031-01-01", plan.nightOffset + i), time: "20:00", durationMinutes: 120, partySize: 2, tableIds: [`t${w}`], origin },
                key,
              );
              if (!made.ok) throw new Error(`create failed: ${made.code}`);
              if (plan.modify) await modifyReservation(db, VENUE, made.id, { commentary: `round ${i}`, origin }, `${key}-m`);
              if (plan.cancel) await cancelReservation(db, VENUE, made.id, `${key}-c`, origin);
            }
          }),
        );
        writing = false;
        await polling;
        await poll();
        const written = (await db.select({ seq: events.seq }).from(events).where(eq(events.venueId, VENUE)).orderBy(events.seq)).map((e) => e.seq);
        if (JSON.stringify(seen) !== JSON.stringify(written)) fail("the feed skipped or reordered an event", { plan, seen, written });
      }),
      3,
    );
    expect(true).toBe(true);
  }, 120_000);
});

// ---- H3: the night in the repeated hour (C100) -------------------------------------------------------------------------

/** The autumn changes of a zone: the instant and how many minutes the clock goes back. */
const fallsOf = (zone: string) =>
  transitionsOf(zone)
    .map((at) => ({ at, back: (offsetAt(zone, at - MINUTE_MS) - offsetAt(zone, at)) / MINUTE_MS }))
    .filter((t) => t.back > 0);

describe("the night across a clock change (H3, C100)", () => {
  it("never reads an earlier night for a later instant, except for a day change inside the repeated hour", async () => {
    const zones = ZONES.filter((z) => fallsOf(z).length > 0);
    await check(
      fc.property(
        fc.constantFrom(...zones),
        fc.nat(),
        fc.integer({ min: 0, max: 8 * 60 }),
        fc.integer({ min: -240, max: 240 }),
        fc.integer({ min: 1, max: 480 }),
        (zone, pick, dayChange, delta, gap) => {
          const falls = fallsOf(zone);
          const { at, back } = falls[pick % falls.length]!;
          const first = new Date(at + delta * MINUTE_MS);
          const second = new Date(first.getTime() + gap * MINUTE_MS);
          const D = timeOf(dayChange);
          // The wall clock repeats the `back` minutes that start at the wall time just after the change.
          const startWall = Math.floor((((at + offsetAt(zone, at)) / MINUTE_MS) % 1440 + 1440) % 1440);
          const inside = (((dayChange - startWall) % 1440) + 1440) % 1440 < back;
          const regressed = nightOf(second, D, zone) < nightOf(first, D, zone);
          if (regressed && !inside) throw new Error(`night went back outside the repeated hour: ${zone} dayChangeTime ${D} ${first.toISOString()} then ${second.toISOString()}`);
        },
      ),
      200,
    );
  });

  it("pins the documented case: Europe/Madrid, 02:30, 2025-10-26 reads the 26th and then the 25th", () => {
    expect(nightOf(new Date("2025-10-26T00:45:00Z"), "02:30", "Europe/Madrid")).toBe("2025-10-26");
    expect(nightOf(new Date("2025-10-26T01:10:00Z"), "02:30", "Europe/Madrid")).toBe("2025-10-25");
  });
});
