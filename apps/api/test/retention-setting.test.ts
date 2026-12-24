// C111 (ADR-0037): an admin's staff session sets how long a venue keeps guest data, within 30 to 1095 days.
import pg from "pg";
import { count, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { events, guests, membershipAudit, reservations, services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { auth } from "../src/lib/auth";
import { addMembership } from "../src/lib/memberships";
import { createReservation } from "../src/lib/reservations";
import { runRetention } from "../src/lib/retention";
import { createVenue } from "../src/lib/venue";
import { invalidBodyError } from "../src/lib/errors";
import { waitUntil } from "./event-park";

const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE account, session, verification, "user", venue_memberships, events, tombstones, idempotency_keys, table_allocations, reservations, guests, guest_audit, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
});

type Headers = Record<string, string>;
let seq = 0;

async function account() {
  const n = ++seq;
  const res = await auth.api.signUpEmail({
    body: { name: `Staff ${n}`, email: `retention-${n}@example.com`, password: "password123" },
    asResponse: true,
  });
  return { userId: (await res.json()).user.id as string, headers: { cookie: res.headers.get("set-cookie")! } };
}

async function makeVenue() {
  const owner = await account();
  const { id } = await createVenue(db, owner.userId, { id: `keep-${++seq}`, name: "Casa", timezone: "Europe/Madrid" });
  const keys = {} as Record<"admin" | "write" | "read", Headers>;
  const sessions = {} as Record<"write" | "read", Headers>;
  for (const role of ["admin", "write", "read"] as const) {
    await addKey(db, `${role}-${id}`, `${role}-${id}`, [id], role);
    keys[role] = { apikey: `${role}-${id}` };
  }
  for (const role of ["write", "read"] as const) {
    const member = await account();
    await addMembership(db, member.userId, id, role);
    sessions[role] = member.headers;
  }
  return { id, keys, sessions, staff: owner.headers, staffId: owner.userId };
}

type Venue = Awaited<ReturnType<typeof makeVenue>>;

const config = (v: Venue, who: Headers) => app.request(`/v1/venues/${v.id}/config`, { headers: who });

const put = async (v: Venue, who: Headers, body: unknown) => {
  const res = await app.request(`/v1/venues/${v.id}/config`, {
    method: "PUT",
    headers: { ...who, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

const stored = async (venueId: string) => (await db.select().from(venues).where(eq(venues.id, venueId)))[0];

const changes = async (venueId: string) =>
  (await db.select().from(membershipAudit).where(eq(membershipAudit.venueId, venueId)).orderBy(membershipAudit.id))
    .filter((r) => r.action === "retention_changed")
    .map((r) => [r.actorUserId, r.retentionDaysFrom, r.retentionDaysTo]);

const refusal = (status: number, code: string) => ({ status, body: { code, message: code, retryable: false } });
const invalidField = (path: string) => ({ status: 400, body: invalidBodyError([{ path, problem: "invalid" }]) });

describe("retentionDays in the venue config (C111)", () => {
  it("reads 400 for a new venue, takes 30 and 1095 from a staff admin and keeps the value when omitted", async () => {
    const v = await makeVenue();
    for (const who of [v.staff, v.keys.admin, v.keys.write, v.keys.read]) {
      expect(await (await config(v, who)).json()).toMatchObject({ retentionDays: 400 });
    }
    for (const retentionDays of [30, 1095]) {
      expect(await put(v, v.staff, { retentionDays })).toMatchObject({ status: 200, body: { retentionDays } });
      expect((await stored(v.id)).retentionDays).toBe(retentionDays);
    }
    expect(await put(v, v.staff, { leadTimeMinutes: 20 })).toMatchObject({ status: 200, body: { retentionDays: 1095 } });
    expect(await (await config(v, v.keys.read)).json()).toMatchObject({ retentionDays: 1095, leadTimeMinutes: 20 });
  });

  it("refuses a value out of range or not an integer, and saves nothing of that body", async () => {
    const v = await makeVenue();
    for (const retentionDays of [29, 1096, 0, -400, 30.5, "90", null, true, [90]]) {
      for (const who of [v.staff, v.keys.admin]) {
        expect(await put(v, who, { retentionDays, leadTimeMinutes: 45 }), JSON.stringify(retentionDays)).toEqual(
          invalidField("retentionDays"),
        );
      }
    }
    expect(await stored(v.id)).toMatchObject({ retentionDays: 400, leadTimeMinutes: 0 });
    expect(await changes(v.id)).toEqual([]);
  });

  it("refuses a change by an admin key and saves nothing, and lets any key echo the stored value", async () => {
    const v = await makeVenue();
    for (const retentionDays of [30, 399, 401, 1095]) {
      expect(await put(v, v.keys.admin, { retentionDays, leadTimeMinutes: 45 })).toEqual(refusal(403, "forbidden"));
    }
    expect(await stored(v.id)).toMatchObject({ retentionDays: 400, leadTimeMinutes: 0 });
    const read = await (await config(v, v.keys.admin)).json();
    expect(await put(v, v.keys.admin, { ...read, leadTimeMinutes: 45 })).toMatchObject({
      status: 200,
      body: { retentionDays: 400, leadTimeMinutes: 45 },
    });
    // The echo of a value read before staff replaced it is a change, so it does not put the old value back.
    expect((await put(v, v.staff, { retentionDays: 730 })).status).toBe(200);
    expect(await put(v, v.keys.admin, { ...read })).toEqual(refusal(403, "forbidden"));
    expect((await stored(v.id)).retentionDays).toBe(730);
    expect(await changes(v.id)).toEqual([[v.staffId, 400, 730]]);
  });

  it("refuses write and read keys and sessions, an echo included", async () => {
    const v = await makeVenue();
    for (const who of [v.keys.write, v.keys.read, v.sessions.write, v.sessions.read]) {
      for (const retentionDays of [400, 30]) {
        expect(await put(v, who, { retentionDays })).toEqual(refusal(403, "forbidden"));
      }
    }
    expect((await stored(v.id)).retentionDays).toBe(400);
  });

  it("accepts the echo of a value stored outside the range, and holds a new value to it", async () => {
    const v = await makeVenue();
    await db.update(venues).set({ retentionDays: 3650 }).where(eq(venues.id, v.id));
    expect(await put(v, v.keys.admin, { retentionDays: 3650, leadTimeMinutes: 5 })).toMatchObject({
      status: 200,
      body: { retentionDays: 3650 },
    });
    expect(await put(v, v.staff, { retentionDays: 3649 })).toEqual(invalidField("retentionDays"));
    expect(await put(v, v.staff, { retentionDays: 1095 })).toMatchObject({ status: 200 });
    expect(await changes(v.id)).toEqual([[v.staffId, 3650, 1095]]);
  });

  it("writes one audit row for each change and none for an echo or a refused save, in that venue only", async () => {
    const v = await makeVenue();
    const other = await makeVenue();
    await put(v, v.staff, { retentionDays: 400 });
    await put(v, v.staff, { retentionDays: 60 });
    await put(v, v.staff, { retentionDays: 60 });
    // Refused for another field: the retention value in the same body changes nothing and leaves no row.
    expect(await put(v, v.staff, { retentionDays: 90, enabled: true })).toEqual(refusal(409, "notice_address_required"));
    await put(v, v.staff, { retentionDays: 90 });
    expect(await changes(v.id)).toEqual([
      [v.staffId, 400, 60],
      [v.staffId, 60, 90],
    ]);
    expect(await changes(other.id)).toEqual([]);
    expect((await stored(other.id)).retentionDays).toBe(400);

    const audit = await (await app.request(`/v1/venues/${v.id}/audit`, { headers: v.keys.admin })).json();
    expect(audit.entries[0]).toEqual({
      id: expect.any(String),
      action: "retention_changed",
      actorUserId: v.staffId,
      targetUserId: null,
      invitationId: null,
      role: null,
      blocklistEntryId: null,
      retentionDaysFrom: 60,
      retentionDaysTo: 90,
      occurredAt: expect.any(String),
    });
  });
});

async function venueWithGuests(guestCount: number, retentionDays: number) {
  const v = await makeVenue();
  await db.update(venues).set({ retentionDays }).where(eq(venues.id, v.id));
  await db.insert(guests).values(
    Array.from({ length: guestCount }, (_, i) => ({
      id: `${v.id}-g${i}`,
      venueId: v.id,
      email: `guest${i}@example.com`,
      name: `Guest ${i}`,
      lastVisitAt: daysAgo(100),
    })),
  );
  return v;
}

const kept = async (venueId: string) =>
  (await db.select().from(guests).where(eq(guests.venueId, venueId))).filter((g) => g.email !== null).length;

/** Holds every retention step that expires a guest just before it commits, until `release`. */
async function holdGuestExpiry() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query("begin");
  await client.query("lock table guest_audit in share mode");
  return {
    release: async () => {
      await client.query("rollback");
      await client.end();
    },
  };
}

const lockWaiters = async () => {
  const { rows } = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
  );
  return rows[0].n;
};

describe("a change while retention runs (C111)", () => {
  it("makes a raise wait for the step in flight, and deletes nothing by the old period once it has answered", async () => {
    const v = await venueWithGuests(40, 30);
    const hold = await holdGuestExpiry();
    let released = false;
    try {
      const run = runRetention(db, new Date(), { size: 1, perRun: 100 });
      await waitUntil(async () => (await lockWaiters()) >= 1, "the first guest step to be held");
      let answered = false;
      const raise = put(v, v.staff, { retentionDays: 1095 }).then((res) => {
        answered = true;
        return res;
      });
      await waitUntil(async () => answered || (await lockWaiters()) >= 2, "the save to wait or answer");
      expect(answered).toBe(false);
      await hold.release();
      released = true;
      expect((await raise).status).toBe(200);
      const atAnswer = await kept(v.id);
      await run;
      expect(await kept(v.id)).toBe(atAnswer);
      expect(atAnswer).toBeGreaterThan(0);
      expect(atAnswer).toBeLessThan(40);
    } finally {
      if (!released) await hold.release();
    }
  });

  it("holds a venue the run has not reached to the period saved after the run started", async () => {
    await db.execute(sql`TRUNCATE TABLE idempotency_keys, venues CASCADE`);
    const first = await venueWithGuests(1, 30);
    const later = await venueWithGuests(1, 30);
    // A number above any the helper hands this venue in the test (ADR-0044).
    await db.insert(membershipAudit).values({ venueId: later.id, seq: 1000, action: "invited", occurredAt: daysAgo(500) });
    const hold = await holdGuestExpiry();
    let released = false;
    try {
      const run = runRetention(db);
      await waitUntil(async () => (await lockWaiters()) >= 1, "the first venue to be held");
      expect((await put(later, later.staff, { retentionDays: 1095 })).status).toBe(200);
      await hold.release();
      released = true;
      await run;
      expect(await kept(first.id)).toBe(0);
      expect(await kept(later.id)).toBe(1);
      const audit = await db.select().from(membershipAudit).where(eq(membershipAudit.venueId, later.id));
      expect(audit.map((r) => r.action).sort()).toEqual(["invited", "retention_changed"]);
    } finally {
      if (!released) await hold.release();
    }
  });
});

describe("a lowered period", () => {
  it("applies on the next run and lets bookings through while a retention step is held", async () => {
    await db.execute(sql`TRUNCATE TABLE idempotency_keys, venues CASCADE`);
    const v = await venueWithGuests(1, 400);
    await db.insert(services).values({ venueId: v.id, name: "all", openStart: "00:00", openEnd: "24:00" });
    await db.insert(tables).values({ id: "1", venueId: v.id, name: "T1", seats: 4 });
    await runRetention(db);
    expect(await kept(v.id)).toBe(1);
    expect((await put(v, v.staff, { retentionDays: 30 })).status).toBe(200);
    const hold = await holdGuestExpiry();
    let released = false;
    try {
      const run = runRetention(db);
      await waitUntil(async () => (await lockWaiters()) >= 1, "the guest step to be held");
      const date = new Date(Date.now() + 10 * DAY).toISOString().slice(0, 10);
      const booked = await createReservation(db, v.id, { date, time: "21:00", partySize: 2 }, `booked-during-${v.id}`);
      expect(booked.ok).toBe(true);
      await hold.release();
      released = true;
      await run;
      expect(await kept(v.id)).toBe(0);
      expect((await db.select({ n: count() }).from(reservations).where(eq(reservations.venueId, v.id)))[0].n).toBe(1);
    } finally {
      if (!released) await hold.release();
    }
  });

  it("prunes an event backlog larger than a function call takes arguments", async () => {
    await db.execute(sql`TRUNCATE TABLE idempotency_keys, venues, events CASCADE`);
    const v = await makeVenue();
    await db.execute(sql`
      insert into events (venue_id, seq, type, reservation_id, version, occurred_at)
      select ${v.id}, n, 'created', 'r', 1, now() - interval '100 days' from generate_series(1, 200000) as n`);
    expect((await put(v, v.staff, { retentionDays: 30 })).status).toBe(200);
    await runRetention(db);
    expect((await db.select({ n: count() }).from(events).where(eq(events.venueId, v.id)))[0].n).toBe(0);
    expect((await stored(v.id)).eventsWatermark).toBeGreaterThanOrEqual(200000);
  });
});
