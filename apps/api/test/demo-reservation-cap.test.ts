// What a sandbox may hold in reservations and guests (ADR-0022, amendment of 2026-12-05), as a caller of the HTTP API
// sees it. `Date` is faked, so nothing depends on when this runs.
import { count, eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.PUBLIC_CHALLENGE_SECRET = "test-secret-for-the-demo-reservation-cap";
  process.env.PUBLIC_POW_DIFFICULTY = "0";
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { guests, reservations, user, venues, waitlist } from "../src/db/schema";
import { provisionSandbox } from "../src/demo/provision";
import { sandboxLimits } from "../src/demo/settings";
import { DEMO_TEMPLATE, nightAhead } from "../src/demo/template";
import { addKey } from "../src/lib/api-keys";
import { solve } from "../src/lib/public-challenge";
import { challengeFor } from "./waitlist-helpers";

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // 21:00 in Madrid: a service is open, so a walk-in can be seated.
  vi.setSystemTime(new Date("2027-01-12T20:00:00Z"));
  vi.stubEnv("DEMO_MODE", "1");
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
  await db.execute(
    sql`TRUNCATE TABLE demo_sandbox, account, session, verification, "user", venue_memberships, sent_emails, waitlist, waitlist_links, events, tombstones, idempotency_keys, table_allocations, reservations, guests, guest_audit, self_service_links, grants, api_keys, services, tables, floor_items, webhook_endpoints, venue_online_booking, venues, invitations, guest_blocklist RESTART IDENTITY CASCADE`,
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function sandbox() {
  const id = crypto.randomUUID();
  await db.insert(user).values({ id, name: "V", email: "owner@example.com", emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
  const { venueId, bookingKey } = await provisionSandbox(db, id);
  const apikey = `demo-cap-${id}`;
  await addKey(db, apikey, "demo-cap", [venueId], "admin");
  const post = async (path: string, body?: unknown, key: string = crypto.randomUUID()) => {
    const res = await app.request(`/v1/venues/${venueId}${path}`, {
      method: "POST",
      headers: { apikey, "content-type": "application/json", "Idempotency-Key": key },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  // Days past the sample data, one booking per slot, so no booking competes for a table.
  let slot = 0;
  const booking = (contact = "integrator@example.com") => {
    const n = slot++;
    return { date: nightAhead(DEMO_TEMPLATE, 10 + n), time: "21:00", partySize: 2, guest: { name: "Integrator", contact } };
  };
  const book = (contact?: string, key?: string) => post("/reservations", booking(contact), key);
  return { venueId, bookingKey: bookingKey!, post, book, booking };
}

async function held(venueId: string) {
  const rows = await db.select({ status: reservations.status }).from(reservations).where(eq(reservations.venueId, venueId));
  return { rows: rows.length, active: rows.filter((r) => r.status === "booked" || r.status === "seated").length };
}

/** Room for `more` active reservations beside the sample data. */
async function roomFor(venueId: string, more: number) {
  vi.stubEnv("DEMO_MAX_RESERVATIONS", String((await held(venueId)).active + more));
}

const refused = (kind: string) => ({
  status: 409,
  body: { code: "demo_limit_reached", message: "demo_limit_reached", kind, retryable: false },
});

describe("the reservation cap of a sandbox counts active reservations", () => {
  it("leaves room for new bookings when the sample data has finished and cancelled ones", async () => {
    const s = await sandbox();
    const sample = await held(s.venueId);
    expect(sample.rows).toBeGreaterThan(sample.active);
    await roomFor(s.venueId, 1);
    expect((await s.book()).status).toBe(200);
    expect(await s.book()).toMatchObject(refused("reservations"));
  });

  it("frees a place when a booking is cancelled, is a no-show or has left", async () => {
    const s = await sandbox();
    await roomFor(s.venueId, 1);
    const cancelled = await s.book();
    expect(cancelled.status).toBe(200);
    expect(await s.book()).toMatchObject(refused("reservations"));
    expect((await s.post(`/reservations/${cancelled.body.id}/cancel`)).status).toBe(200);

    // Of a night that is over: a no-show is marked once its hour has come (C157).
    const noShow = await s.post("/reservations", { ...s.booking(), date: nightAhead(DEMO_TEMPLATE, -31) });
    expect(noShow.status).toBe(200);
    expect(await s.book()).toMatchObject(refused("reservations"));
    expect((await s.post(`/reservations/${noShow.body.id}/status`, { status: "no_show" })).status).toBe(200);

    // Of a night that is over: one of a night to come cannot be seated (C156).
    const left = await s.post("/reservations", { ...s.booking(), date: nightAhead(DEMO_TEMPLATE, -30) });
    expect(left.status).toBe(200);
    expect((await s.post(`/reservations/${left.body.id}/status`, { status: "seated" })).status).toBe(200);
    // A seated party still holds its place.
    expect(await s.book()).toMatchObject(refused("reservations"));
    expect((await s.post(`/reservations/${left.body.id}/status`, { status: "attended" })).status).toBe(200);
    expect((await s.book()).status).toBe(200);
  });

  it("asks for a place again to undo a no-show (C158)", async () => {
    const s = await sandbox();
    const missed = await s.post("/reservations", { ...s.booking(), date: nightAhead(DEMO_TEMPLATE, -31) });
    const marked = await s.post(`/reservations/${missed.body.id}/status`, { status: "no_show" });
    expect(marked.status).toBe(200);
    const undo = () => s.post(`/reservations/${missed.body.id}/status/undo`, { version: marked.body.version });
    await roomFor(s.venueId, 0);
    expect(await undo()).toMatchObject(refused("reservations"));
    await roomFor(s.venueId, 1);
    expect(await undo()).toMatchObject({ status: 200, body: { status: "booked" } });
  });

  it("never lets a cancelled booking turn active again", async () => {
    const s = await sandbox();
    const made = await s.book();
    await s.post(`/reservations/${made.body.id}/cancel`);
    for (const status of ["seated", "no_show", "attended"]) {
      expect(await s.post(`/reservations/${made.body.id}/status`, { status })).toMatchObject({ status: 409, body: { code: "invalid_transition" } });
    }
  });

  it("replays the answer of a key whose create succeeded", async () => {
    const s = await sandbox();
    await roomFor(s.venueId, 1);
    const input = s.booking();
    const first = await s.post("/reservations", input, "replayed-key");
    expect(first.status).toBe(200);
    const again = await s.post("/reservations", input, "replayed-key");
    expect(again).toEqual(first);
  });

  it("refuses the walk-in, the waitlist seat and the widget with the same code", async () => {
    const s = await sandbox();
    const tonight = nightAhead(DEMO_TEMPLATE, 0);
    const [entry] = await db.select().from(waitlist).where(eq(waitlist.venueId, s.venueId)).limit(1);
    await roomFor(s.venueId, 0);

    expect(await s.post("/reservations/walk-in", { partySize: 2 })).toMatchObject(refused("reservations"));

    expect(entry!.date === null || entry!.date === tonight).toBe(true);
    expect(await s.post(`/waitlist/${entry!.id}/seat`)).toMatchObject(refused("reservations"));
    const [after] = await db.select().from(waitlist).where(eq(waitlist.id, entry!.id));
    expect(after!.status).toBe("waiting");

    const challenge = challengeFor(s.bookingKey, vi.getRealSystemTime() - 10_000);
    const res = await app.request(`/v1/public/${s.bookingKey}/reservations`, {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        date: nightAhead(DEMO_TEMPLATE, 20),
        time: "21:00",
        partySize: 2,
        locale: "en",
        guest: { name: "Diner", contact: "diner@example.com" },
        challenge,
        solution: solve(challenge),
      }),
    });
    expect({ status: res.status, body: await res.json() }).toMatchObject(refused("reservations"));
  });

  it("keeps guest_booking_limit for the guest's own daily cap", async () => {
    const s = await sandbox();
    await db.update(venues).set({ maxActivePerGuestPerDay: 1 }).where(eq(venues.id, s.venueId));
    const input = s.booking();
    expect((await s.post("/reservations", input)).status).toBe(200);
    expect(await s.post("/reservations", { ...input, time: "14:00" })).toMatchObject({ status: 409, body: { code: "guest_booking_limit" } });
  });

  it("answers the demo code when the sandbox holds its most guests", async () => {
    const s = await sandbox();
    const [{ n }] = await db.select({ n: count() }).from(guests).where(eq(guests.venueId, s.venueId));
    vi.stubEnv("DEMO_MAX_GUESTS", String(n));
    expect(await s.book("one.too.many@example.com")).toMatchObject(refused("guests"));
    expect((await db.select({ n: count() }).from(guests).where(eq(guests.venueId, s.venueId)))[0]!.n).toBe(n);
  });
});

describe("the ceiling on all the reservation rows of a sandbox", () => {
  it("defaults far above the active cap, and takes DEMO_MAX_RESERVATION_ROWS", () => {
    expect(sandboxLimits({}).reservationRows).toBe(2000);
    expect(sandboxLimits({ DEMO_MAX_RESERVATION_ROWS: "9" }).reservationRows).toBe(9);
  });

  it("stops a create and cancel loop", async () => {
    const s = await sandbox();
    const start = (await held(s.venueId)).rows;
    vi.stubEnv("DEMO_MAX_RESERVATION_ROWS", String(start + 3));
    for (let i = 0; i < 3; i++) {
      const made = await s.book();
      expect(made.status).toBe(200);
      expect((await s.post(`/reservations/${made.body.id}/cancel`)).status).toBe(200);
    }
    expect(await s.book()).toMatchObject(refused("reservationRows"));
    expect((await held(s.venueId)).rows).toBe(start + 3);
  });

  it("holds under concurrent bookings, as the active cap does", async () => {
    const s = await sandbox();
    const start = await held(s.venueId);
    vi.stubEnv("DEMO_MAX_RESERVATION_ROWS", String(start.rows + 4));
    const results = await Promise.all(Array.from({ length: 20 }, () => s.book()));
    expect(results.filter((r) => r.status === 200)).toHaveLength(4);
    expect(results.filter((r) => r.body.kind === "reservationRows")).toHaveLength(16);
    expect((await held(s.venueId)).rows).toBe(start.rows + 4);
  });

  it("does not bind a venue that is not a sandbox", async () => {
    const s = await sandbox();
    vi.stubEnv("DEMO_MAX_RESERVATION_ROWS", "1");
    vi.stubEnv("DEMO_MAX_RESERVATIONS", "1");
    await db.execute(sql`DELETE FROM demo_sandbox`);
    expect((await s.book()).status).toBe(200);
  });
});
