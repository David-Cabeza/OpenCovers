// Property 3 (plan 4.5): for every date and party size, availability says "free" if and only if a create in that slot
// succeeds, and the same holds for the staff read with a `reservationId` against the modify, and for the public read
// against the public create.
//
// Kills B221 (public availability offered party sizes the create refuses; staff availability took a party below 1),
// B181 (the read for a reservation refused changes the modify accepts), B174 (overlapping services were picked by their
// stored order) and B265 (the grid answered from several snapshots).
//
// Each probe asks first and then acts: a slot that availability calls free must be booked by the create, and one it
// calls taken must be refused. A refused create writes nothing, so the free slot is tried after the taken one. The
// venue has no per-guest cap and every guest is new, so the only thing that can refuse a create is the slot itself.
import fc from "fast-check";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.PUBLIC_CHALLENGE_SECRET = "test-secret-for-the-public-form-challenge";
  process.env.PUBLIC_POW_DIFFICULTY = "4";
});

import app from "../../src/app";
import { db } from "../../src/db/client";
import { migrateDb } from "../../src/db/migrate";
import { services, tables, venues } from "../../src/db/schema";
import { addKey } from "../../src/lib/api-keys";
import { challengeConfigFromEnv, issueChallenge, solve } from "../../src/lib/public-challenge";
import { addDays, localDateTime } from "../../src/lib/time";
import { check } from "./config";
import { timeOf } from "./generators";
import { type Probe, type Scenario, scenarioArb } from "./generators-availability";

const VENUE = "avail";
const KEY = "avail-admin";
const HEADERS = { apikey: KEY, "content-type": "application/json" };
const CLEAR = sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, guest_blocklist, grants, api_keys, services, tables, venue_online_booking, venues RESTART IDENTITY CASCADE`;
const challenge = challengeConfigFromEnv();

beforeAll(async () => {
  await migrateDb();
  await db.execute(CLEAR);
});
afterAll(async () => {
  await db.execute(CLEAR);
});

type Slot = { date: string; time: string; available: boolean };
type Made = { id: string; date: string; time: string; version: number; party?: number };
let guests = 0;
const newGuest = () => ({ name: "Guest", contact: `avail${++guests}@example.com` });

async function staffPost(path: string, body: unknown) {
  const res = await app.request(`/v1/venues/${VENUE}${path}`, {
    method: "POST",
    headers: { ...HEADERS, "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status >= 500) throw new Error(`5xx on ${path}: ${text.slice(0, 300)}`);
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as any };
}

async function setup(s: Scenario, online: boolean) {
  await db.execute(CLEAR);
  // The public run always has a table that seats the edge party of 9, which the online limit (8) must still refuse.
  const config = online ? { ...s.config, tables: [...s.config.tables, { id: "big", seats: 10, zone: "" }] } : s.config;
  await db.insert(venues).values({
    enabled: true,
    id: VENUE,
    name: "Casa Avail",
    timezone: config.timezone,
    overbookingCeiling: config.overbookingCeiling,
    maxActivePerGuestPerDay: config.maxActivePerGuestPerDay,
    slotIntervalMinutes: config.slotIntervalMinutes,
  });
  await db.insert(services).values(config.services.map((x) => ({ venueId: VENUE, ...x })));
  if (config.tables.length > 0) await db.insert(tables).values(config.tables.map((t) => ({ venueId: VENUE, name: t.id, ...t })));
  await addKey(db, KEY, "avail", [VENUE], "admin");
  let bookingKey = "";
  if (online) {
    const res = await app.request(`/v1/venues/${VENUE}/online-booking`, {
      method: "PUT",
      headers: HEADERS,
      body: JSON.stringify({ enabled: true, privacyNoticeUrl: "https://casa.example.com/privacy" }),
    });
    if (res.status !== 200) throw new Error(`online booking not enabled: ${await res.text()}`);
    bookingKey = ((await res.json()) as { bookingKey: string }).bookingKey;
  }
  const day = addDays(localDateTime(new Date(), config.timezone).date, 5);
  const ids = config.tables.map((t) => t.id);
  const named = (picks: number[]) => (picks.length === 0 || ids.length === 0 ? {} : { tables: [...new Set(picks.map((p) => ids[p % ids.length]!))] });
  // The bookings already there. Some are refused (a party the venue cannot seat); that is part of the state to probe.
  const made: Made[] = [];
  for (const p of s.prior) {
    const res = await staffPost("/reservations", { date: addDays(day, p.dayOffset), time: timeOf(p.minute), partySize: p.partySize, guest: newGuest(), ...named(p.tables) });
    if (res.status === 200) made.push({ id: res.body.id, date: res.body.date, time: res.body.time, version: res.body.version, party: res.body.partySize });
  }
  return { day, made, bookingKey };
}

/** The slots to try: one the read calls taken and one it calls free, each picked by the generated index. */
function pickSlots(slots: Slot[], probe: Probe): (Slot | undefined)[] {
  const free = slots.filter((x) => x.available);
  const taken = slots.filter((x) => !x.available);
  // The taken one first: a refused write leaves the books as they were.
  return [taken[probe.slotUnavailable % Math.max(taken.length, 1)], free[probe.slot % Math.max(free.length, 1)]];
}

/** Every run also reads a party of 0 and a party of 9 (the online limit is 8): the edges B221 left open. */
const withEdges = (probes: Probe[]): Probe[] => [...[0, 9].map((partySize) => ({ ...probes[0]!, partySize })), ...probes];

const fail = (what: string, detail: unknown): never => {
  throw new Error(`${what}\n${JSON.stringify(detail)}`);
};

async function publicCreate(bookingKey: string, date: string, time: string, partySize: number) {
  const issued = issueChallenge(challenge, bookingKey, Date.now() - 10_000);
  const res = await app.request(`/v1/public/${bookingKey}/reservations`, {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({ date, time, partySize, guest: newGuest(), challenge: issued, solution: solve(issued) }),
  });
  const text = await res.text();
  if (res.status >= 500) throw new Error(`5xx on the public create: ${text.slice(0, 300)}`);
  return { status: res.status, code: (text ? JSON.parse(text) : {}).code as string | undefined };
}

type PublicRead = { status: number; times: string[]; afterMidnight?: { date: string; times: string[] }; json: unknown };
async function publicRead(bookingKey: string, date: string, partySize: number): Promise<PublicRead> {
  const res = await app.request(`/v1/public/${bookingKey}/availability?date=${date}&partySize=${partySize}`);
  const json = (await res.json()) as { times?: string[]; afterMidnight?: { date: string; times: string[] } };
  return { status: res.status, times: json.times ?? [], afterMidnight: json.afterMidnight, json };
}

async function staffGrid(date: string, partySize: number, extra: Record<string, string>) {
  const query = new URLSearchParams({ date, partySize: String(partySize), ...extra });
  const res = await app.request(`/v1/venues/${VENUE}/availability?${query}`, { headers: HEADERS });
  const json = (await res.json()) as any;
  return { status: res.status, slots: res.status === 200 ? (Object.values(json.availability).flat() as Slot[]) : [], json };
}

describe("availability agrees with the write it describes (property)", () => {
  it("staff availability and create: free if and only if the create succeeds", async () => {
    await check(
      fc.asyncProperty(scenarioArb, async (s) => {
        const { day } = await setup(s, false);
        for (const probe of withEdges(s.probes)) {
          const date = addDays(day, probe.dayOffset);
          // `zone` is read only with a `reservationId` (the contract), so the plain read and the create take none.
          const grid = await staffGrid(date, probe.partySize, {});
          if (probe.partySize < 1) {
            if (grid.status !== 400) fail("availability took a party below 1", { partySize: probe.partySize, status: grid.status });
            const res = await staffPost("/reservations", { date, time: "20:00", partySize: probe.partySize });
            if (res.status === 200) fail("create booked a party below 1", probe);
            continue;
          }
          if (grid.status !== 200) fail("availability refused a valid read", { status: grid.status, body: grid.json });
          for (const slot of pickSlots(grid.slots, probe)) {
            if (!slot) continue;
            const res = await staffPost("/reservations", {
              date: slot.date,
              time: slot.time,
              partySize: probe.partySize,
              guest: newGuest(),
            });
            if (slot.available !== (res.status === 200)) fail("availability disagrees with create", { slot, partySize: probe.partySize, create: res.status, code: res.body?.code });
          }
        }
      }),
      4,
    );
    expect(true).toBe(true);
  }, 120_000);

  it("staff availability with a reservationId and modify: free if and only if the modify succeeds", async () => {
    await check(
      fc.asyncProperty(scenarioArb, async (s) => {
        const { day, made } = await setup(s, false);
        if (made.length === 0) return;
        const target = made[s.target % made.length]!;
        // The edge of B181: the booking's own slot with a party that grows or shrinks. A modify that keeps its slot runs
        // no time or service rule, so the read must not either.
        const own: Probe[] = [1, 3, -1].map((grow) => ({ ...s.probes[0]!, dayOffset: -1, partySize: Math.max(1, (target.party ?? 2) + grow), own: true }));
        for (const probe of [...own, ...withEdges(s.probes)]) {
          const date = probe.own ? target.date : addDays(day, probe.dayOffset);
          const query: Record<string, string> = { reservationId: target.id };
          if (probe.zone !== undefined) query.zone = probe.zone;
          const grid = await staffGrid(date, probe.partySize, query);
          if (probe.partySize < 1) {
            if (grid.status !== 400) fail("availability took a party below 1", { partySize: probe.partySize, status: grid.status });
            continue;
          }
          if (grid.status !== 200) fail("availability for a reservation refused a valid read", { status: grid.status, body: grid.json });
          const slotsToTry = probe.own ? [grid.slots.find((x) => x.date === target.date && x.time === target.time)] : pickSlots(grid.slots, probe);
          for (const slot of slotsToTry) {
            if (!slot) continue;
            const res = await staffPost(`/reservations/${target.id}/modify`, {
              date: slot.date,
              time: slot.time,
              partySize: probe.partySize,
              ...(probe.zone === undefined ? {} : { zone: probe.zone }),
              version: target.version,
            });
            if (slot.available !== (res.status === 200)) fail("availability disagrees with modify", { slot, partySize: probe.partySize, zone: probe.zone, modify: res.status, code: res.body?.code, target });
            if (res.status === 200) {
              target.date = res.body.date;
              target.time = res.body.time;
              target.version = res.body.version;
              target.party = res.body.partySize;
            }
          }
        }
      }),
      4,
      // B181: a party that grows past the service limit at the booking's own slot. Found with the fix reverted.
      [{ seed: 20261214, path: "10:0:0:0:2:3:1:1:4:5:5:5:5:6:5:7:6:8:0:0:0:0:1:7:0:0:0:0:5:5:5:5:7:8:8:8:8:8:8:7:7:7:7:7:7" }],
    );
    expect(true).toBe(true);
  }, 120_000);

  it("public availability and public create: listed if and only if the create succeeds", async () => {
    await check(
      fc.asyncProperty(scenarioArb, async (s) => {
        const { day, bookingKey } = await setup(s, true);
        for (const probe of withEdges(s.probes)) {
          const date = addDays(day, probe.dayOffset);
          const res = await publicRead(bookingKey, date, probe.partySize);
          if (res.status === 400) {
            // A party the venue does not take online: the create must refuse it too (B221).
            const { status } = await publicCreate(bookingKey, date, "20:00", probe.partySize);
            if (status === 200) fail("public create booked a party that public availability refuses", { partySize: probe.partySize });
            continue;
          }
          if (res.status !== 200) fail("public availability answered neither 200 nor 400", { status: res.status, json: res.json });
          // Candidates: a start of the staff grid that the public read does not list, a listed one and a late one. Each
          // is chosen from a read made just before its create: a booking holds its table past the next start (and past
          // midnight), so a slot listed in an earlier read can be legitimately taken by the time it is tried.
          for (const kind of ["unlisted", "listed", "late"] as const) {
            const now = kind === "unlisted" ? res : await publicRead(bookingKey, date, probe.partySize);
            if (now.status !== 200) fail("public availability refused a read it answered a moment ago", { status: now.status, json: now.json });
            let c: { date: string; time: string; listed: boolean } | undefined;
            if (kind === "unlisted") {
              const listed = new Set(now.times);
              const staff = await staffGrid(date, probe.partySize, {});
              const unlisted = staff.slots.filter((x) => x.date === date && !listed.has(x.time));
              if (unlisted.length > 0) c = { date, time: unlisted[probe.slotUnavailable % unlisted.length]!.time, listed: false };
            } else if (kind === "listed") {
              if (now.times.length > 0) c = { date, time: now.times[probe.slot % now.times.length]!, listed: true };
            } else {
              const late = now.afterMidnight?.times ?? [];
              if (late.length > 0) c = { date: now.afterMidnight!.date, time: late[probe.slot % late.length]!, listed: true };
            }
            if (!c) continue;
            const { status } = await publicCreate(bookingKey, c.date, c.time, probe.partySize);
            if (c.listed !== (status === 200)) fail("public availability disagrees with the public create", { candidate: c, partySize: probe.partySize, create: status });
          }
        }
      }),
      4,
    );
    expect(true).toBe(true);
  }, 120_000);

  it("two listed slots on one table: book one, the other becomes taken (the read is stale, the create is right)", async () => {
    // An evening that closes shortly after midnight on a single table: 23:00 holds the table until 00:30, so the
    // listed late start 00:00 of the next day, taken from the same read, is legitimately refused. Found by the
    // nightly run (seeds 852425175 and 504758816) as a "counterexample" that was the property's own mistake.
    const s: Scenario = {
      config: {
        timezone: "UTC",
        overbookingCeiling: 0,
        maxActivePerGuestPerDay: null,
        slotIntervalMinutes: 15,
        services: [{ name: "s0", openStart: "21:00", openEnd: "00:15", days: [1, 2, 3, 4, 5, 6, 7], minPartySize: null, maxPartySize: null }],
        tables: [],
      },
      prior: [],
      probes: [],
      target: 0,
    };
    const { day, bookingKey } = await setup(s, true);
    const before = await publicRead(bookingKey, day, 2);
    expect(before.times).toContain("23:00");
    expect(before.afterMidnight?.times).toContain("00:00");
    const late = { date: before.afterMidnight!.date, time: "00:00" };

    expect((await publicCreate(bookingKey, day, "23:00", 2)).status).toBe(200);
    // The stale read still lists 00:00, and the create refuses it: the slot is taken, not mis-listed.
    expect(await publicCreate(bookingKey, late.date, late.time, 2)).toEqual({ status: 409, code: "slot_taken" });
    // A read made after the booking agrees with the create.
    const after = await publicRead(bookingKey, day, 2);
    expect(after.afterMidnight?.times ?? []).not.toContain("00:00");
  }, 30_000);
});
