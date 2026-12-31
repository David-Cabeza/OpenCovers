// "Reset my demo" (ADR-0022, amendment of 2026-12-05): POST /api/demo/reset swaps the caller's sandbox for a fresh one.
import { and, count, eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { demoSandboxes, events, reservations, session, user, venueMemberships, venues } from "../src/db/schema";
import { CHALLENGE_HEADER, magicLinkChallenges, SOLUTION_HEADER } from "../src/demo/magic-link-challenge";
import { VENUE_TABLES_IN_DELETE_ORDER } from "../src/demo/purge";
import { resetSandbox } from "../src/demo/reset";
import { demoSettings } from "../src/demo/settings";
import { DEMO_TEMPLATE, type DemoTemplate, nightAhead } from "../src/demo/template";
import { createAuth } from "../src/lib/auth";
import { appendEvents } from "../src/lib/events";
import { solve } from "../src/lib/public-challenge";
import { addDays, localDateTime, nightOf, toTimestamp } from "../src/lib/time";
import { createVenue } from "../src/lib/venue";
import { answerOf, counted } from "./counted-body";

const sent: { to: string; text: string }[] = [];
const demoAuth = createAuth(demoSettings({ DEMO_MODE: "1" }), {
  sendMail: async (to, _subject, text) => void sent.push({ to, text }),
});

/**
 * The template with fewer of everything. Built at `lateTonight` it takes every step of a build and makes every kind of
 * change `settle` makes. The lock-order check reads the locks after every statement, so a build of the full template
 * takes about twice as long.
 */
const SMALL_TEMPLATE: DemoTemplate = {
  ...DEMO_TEMPLATE,
  // One per zone: online booking names the three.
  tables: DEMO_TEMPLATE.tables.filter((t) => ["1", "6", "T1"].includes(t.id)),
  floorItems: DEMO_TEMPLATE.floorItems.slice(0, 1),
  // Five of tonight, so that `settle` seats, closes, cancels and marks a no-show, and one of tomorrow for it to change.
  slots: ["13:00", "13:30", "15:00", "20:00", "20:30"],
  parties: [2],
  bookingDays: 2,
  fullDay: { ...DEMO_TEMPLATE.fullDay, times: DEMO_TEMPLATE.fullDay.times.slice(0, 1) },
  lateTonight: DEMO_TEMPLATE.lateTonight.filter((b) => b.time === "00:15"),
  unclosed: DEMO_TEMPLATE.unclosed.filter((u) => u.seated),
  lateNotices: [{ day: DEMO_TEMPLATE.fullService.day, time: DEMO_TEMPLATE.fullService.time, minutes: 10, acknowledged: true }],
  waitlist: DEMO_TEMPLATE.waitlist.slice(0, 1),
};

const REAL_TEMPLATE = { ...DEMO_TEMPLATE };
/** From here to the end of the test the routes build from `template`. */
const buildFrom = (template: DemoTemplate) => Object.assign(DEMO_TEMPLATE, template);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Today at 23:00 in the demo. What a build settles depends on the hour, and by then it settles one of each. */
const lateTonight = () => {
  const { timezone } = DEMO_TEMPLATE.venue;
  return toTimestamp(localDateTime(new Date(), timezone).date, "23:00", timezone);
};
const ORIGIN = "http://localhost:5173";

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  sent.length = 0;
  vi.stubEnv("DEMO_MODE", "1");
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
  await db.execute(
    sql`TRUNCATE TABLE demo_sandbox, account, session, verification, "user", venue_memberships, sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guests, guest_audit, self_service_links, grants, api_keys, services, tables, floor_items, webhook_endpoints, venue_online_booking, venues RESTART IDENTITY CASCADE`,
  );
});

afterEach(() => {
  buildFrom(REAL_TEMPLATE);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function sandboxRow(userId: string) {
  const [row] = await db.select().from(demoSandboxes).where(eq(demoSandboxes.userId, userId));
  return row;
}

let n = 0;
async function visitor() {
  const email = `reset-${++n}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const { challenge } = magicLinkChallenges().issue(email);
  await demoAuth.api.signInMagicLink({
    body: { email },
    headers: new Headers({ [CHALLENGE_HEADER]: JSON.stringify(challenge), [SOLUTION_HEADER]: solve(challenge) }),
  });
  const mail = sent.filter((m) => m.to === email).pop()!;
  const token = new URL(mail.text.match(/https?:\/\/\S+/)![0]).searchParams.get("token")!;
  const res = await demoAuth.api.magicLinkVerify({ query: { token }, headers: new Headers(), asResponse: true });
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const [account] = await db.select().from(user).where(eq(user.email, email));
  return { cookie, userId: account!.id, venueId: (await sandboxRow(account!.id))!.venueId };
}
type Visitor = Awaited<ReturnType<typeof visitor>>;

const staff = (v: Visitor, init: RequestInit = {}) => ({
  ...init,
  headers: { cookie: v.cookie, origin: ORIGIN, "content-type": "application/json", ...(init.headers ?? {}) },
});

const reset = (v: Visitor, venueId: string = v.venueId, headers: Record<string, string> = {}) =>
  app.request("/api/demo/reset", staff(v, { method: "POST", body: JSON.stringify({ venueId }), headers }));

type Status = { venueId: string; bookingKey: string; expiresAt: string };

async function resetOk(v: Visitor): Promise<Status> {
  const res = await reset(v);
  const body = await res.json();
  expect(res.status, JSON.stringify(body)).toBe(200);
  v.venueId = (body as Status).venueId;
  return body as Status;
}

async function status(v: Visitor): Promise<Status> {
  return (await (await app.request("/api/demo/status", staff(v))).json()) as Status;
}

async function makeKey(v: Visitor): Promise<string> {
  const key = `sandbox-key-${v.venueId}-${"x".repeat(32)}`;
  const res = await app.request(
    `/v1/venues/${v.venueId}/keys`,
    staff(v, { method: "POST", body: JSON.stringify({ key, principal: "integrator", role: "write" }) }),
  );
  expect(res.status).toBe(201);
  return key;
}

const withKey = (key: string, venueId: string) => app.request(`/v1/venues/${venueId}/config`, { headers: { apikey: key } });

/** Rows each venue-scoped table holds for `venueId`, plus the venue row, its grants and its memberships. */
async function held(venueId: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const table of [...VENUE_TABLES_IN_DELETE_ORDER, "grants", "venue_memberships", "invitations", "venue_online_booking", "venue_logos"]) {
    const res = await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM ${sql.identifier(table)} WHERE venue_id = ${venueId}`);
    out[table] = Number(res.rows[0]!.n);
  }
  out.venues = (await db.select({ n: count() }).from(venues).where(eq(venues.id, venueId)))[0]!.n;
  return out;
}

/** The tables of `held` that have rows of `venueId`, and the event types and reservation statuses in them. */
async function kinds(venueId: string) {
  const types = await db.selectDistinct({ type: events.type }).from(events).where(eq(events.venueId, venueId));
  const statuses = await db.selectDistinct({ status: reservations.status }).from(reservations).where(eq(reservations.venueId, venueId));
  return {
    tables: Object.entries(await held(venueId)).flatMap(([table, rows]) => (rows > 0 ? [table] : [])),
    events: types.map((e) => e.type).sort(),
    statuses: statuses.map((r) => r.status).sort(),
  };
}

const nothingLeft = async (venueId: string) =>
  expect(Object.entries(await held(venueId)).filter(([, rows]) => rows !== 0)).toEqual([]);

async function venuesOf(userId: string): Promise<string[]> {
  const rows = await db.select().from(venueMemberships).where(eq(venueMemberships.userId, userId));
  return rows.map((r) => r.venueId);
}

const venueCount = async () => (await db.select({ n: count() }).from(venues))[0]!.n;

const age = (userId: string, ms: number) =>
  db.update(demoSandboxes).set({ createdAt: new Date(Date.now() - ms) }).where(eq(demoSandboxes.userId, userId));

describe("POST /api/demo/reset", () => {
  it("swaps the sandbox for a fresh one dated from today, and keeps the account and the session", async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    const v = await visitor();
    const old = { venueId: v.venueId, bookingKey: (await status(v)).bookingKey };
    const key = await makeKey(v);
    expect((await withKey(key, old.venueId)).status).toBe(200);
    expect((await app.request(`/v1/public/${old.bookingKey}`)).status).toBe(200);

    vi.setSystemTime(Date.now() + 5 * DAY);
    const fresh = await resetOk(v);

    expect(fresh.venueId).not.toBe(old.venueId);
    expect(fresh.bookingKey).not.toBe(old.bookingKey);
    expect(await status(v)).toMatchObject({ venueId: fresh.venueId, bookingKey: fresh.bookingKey });
    await nothingLeft(old.venueId);
    expect((await withKey(key, old.venueId)).status).toBe(401);
    expect((await withKey(key, fresh.venueId)).status).toBe(401);
    expect((await app.request(`/v1/public/${old.bookingKey}`)).status).toBe(404);
    expect((await app.request(`/v1/public/${fresh.bookingKey}`)).status).toBe(200);

    const [venue] = await db.select().from(venues).where(eq(venues.id, fresh.venueId));
    expect(venue!.name).toBe(DEMO_TEMPLATE.venue.name);
    expect(await venuesOf(v.userId)).toEqual([fresh.venueId]);
    const tonight = nightOf(new Date(), venue!.dayChangeTime, venue!.timezone);
    const dates = (await db.select().from(reservations).where(eq(reservations.venueId, fresh.venueId))).map((r) => r.date).sort();
    expect(dates).toContain(tonight);
    // The oldest bookings of the template are the ones nobody closed last night.
    expect(dates[0]).toBe(addDays(tonight, -1));
    expect((await db.select().from(session).where(eq(session.userId, v.userId))).length).toBe(1);
    expect((await app.request(`/v1/venues/${fresh.venueId}/config`, staff(v))).status).toBe(200);
  });

  it("seeds one unseen and one acknowledged late notice, on both a fresh sandbox and a reset one (ADR-0043)", async () => {
    const readNotices = async (v: Visitor) => {
      const out: Record<string, unknown>[] = [];
      for (const l of DEMO_TEMPLATE.lateNotices) {
        const res = await app.request(`/v1/venues/${v.venueId}/agenda?night=${nightAhead(DEMO_TEMPLATE, l.day)}`, staff(v));
        expect(res.status).toBe(200);
        const list = ((await res.json()) as { reservations: Record<string, any>[] }).reservations;
        out.push(list.find((r) => r.time === l.time && r.status === "booked")!);
      }
      return out;
    };
    const check = async (v: Visitor) => {
      const [unseen, acknowledged] = await readNotices(v);
      expect(unseen).toMatchObject({ lateMinutes: 15, lateAcknowledgedAt: null });
      expect(typeof unseen!.lateReportedAt).toBe("string");
      expect(acknowledged).toMatchObject({ lateMinutes: 10 });
      expect(typeof acknowledged!.lateReportedAt).toBe("string");
      expect(typeof acknowledged!.lateAcknowledgedAt).toBe("string");
      const noticed = await db.select().from(reservations).where(eq(reservations.venueId, v.venueId));
      expect(noticed.filter((r) => r.lateMinutes !== null)).toHaveLength(2);
    };
    const v = await visitor();
    await check(v);
    await resetOk(v);
    await check(v);
  });

  it("gives a sandbox the template's logo, refuses its owner's upload with demo, and a reset brings a new one (ADR-0042)", async () => {
    const v = await visitor();
    const read = async () => (await (await app.request(`/v1/venues/${v.venueId}/online-booking`, staff(v))).json()) as any;
    const first = await read();
    expect(first.logo).toMatchObject({ version: 1, contentType: "image/png", width: 256, height: 256, source: "upload" });
    expect(first.logoUpload).toMatchObject({ uploadAvailable: false, unavailableReason: "demo" });

    const put = await app.request(`/v1/venues/${v.venueId}/online-booking/logo`, {
      method: "PUT",
      headers: { cookie: v.cookie, origin: ORIGIN, "content-type": "image/png", "Idempotency-Key": "logo-upload" },
      body: DEMO_TEMPLATE.logo,
    });
    expect(put.status).toBe(409);
    expect(((await put.json()) as any).code).toBe("logo_upload_unavailable");
    expect((await read()).logo).toEqual(first.logo);

    const old = v.venueId;
    await resetOk(v);
    await nothingLeft(old);
    expect((await read()).logo).toMatchObject({ version: 1, sha256: first.logo.sha256 });
  });

  it("leaves every other sandbox as it was", async () => {
    const v = await visitor();
    const other = await visitor();
    const key = await makeKey(other);
    const before = await held(other.venueId);
    await resetOk(v);
    expect(await held(other.venueId)).toEqual(before);
    expect((await withKey(key, other.venueId)).status).toBe(200);
  });

  it("is the owner's alone: an invited admin is refused, and loses the membership when the owner resets", async () => {
    const owner = await visitor();
    const guest = await visitor();
    const invited = await app.request(
      `/v1/venues/${owner.venueId}/invitations`,
      staff(owner, { method: "POST", body: JSON.stringify({ role: "admin" }) }),
    );
    const { invitation } = (await invited.json()) as { invitation: { token: string } };
    const redeemed = await app.request(
      "/v1/invitations/redeem",
      staff(guest, { method: "POST", body: JSON.stringify({ token: invitation.token }) }),
    );
    expect(redeemed.status).toBe(200);
    const before = await held(owner.venueId);

    const refused = await reset(guest, owner.venueId);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "forbidden" });
    expect(await held(owner.venueId)).toEqual(before);

    const old = owner.venueId;
    await resetOk(owner);
    await nothingLeft(old);
    expect(await venuesOf(guest.userId)).toEqual([guest.venueId]);
    expect((await sandboxRow(guest.userId))!.venueId).toBe(guest.venueId);
    expect((await db.select().from(session).where(eq(session.userId, guest.userId))).length).toBe(1);
  });

  it("answers venue_not_found for a venue the caller has nothing to do with", async () => {
    const v = await visitor();
    const other = await visitor();
    for (const target of [other.venueId, "no-such-venue"]) {
      const res = await reset(v, target);
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ code: "venue_not_found" });
    }
    expect(await venueCount()).toBe(2);
  });

  it("never deletes a venue that is not a sandbox, even for its admin", async () => {
    const v = await visitor();
    const real = (await createVenue(db, v.userId, { name: "Real restaurant" })).id;
    const res = await reset(v, real);
    expect(res.status).toBe(403);
    expect((await held(real)).venues).toBe(1);

    // Nor for an account that has no sandbox at all.
    await db.delete(demoSandboxes).where(eq(demoSandboxes.userId, v.userId));
    expect((await reset(v, real)).status).toBe(403);
    expect((await held(real)).venues).toBe(1);
  });

  it("takes a staff session only", async () => {
    const v = await visitor();
    const key = await makeKey(v);
    const body = JSON.stringify({ venueId: v.venueId });
    const post = (headers: Record<string, string>, sentBody = body) =>
      app.request("/api/demo/reset", { method: "POST", body: sentBody, headers: { "content-type": "application/json", ...headers } });
    const cases: [Record<string, string>, number, string, string?][] = [
      [{ apikey: key }, 403, "forbidden"],
      [{ apikey: key, cookie: v.cookie, origin: "https://elsewhere.example" }, 403, "forbidden"],
      [{ apikey: "", cookie: v.cookie }, 403, "forbidden"],
      [{}, 401, "unauthorized"],
      [{ cookie: v.cookie, origin: "https://elsewhere.example" }, 403, "forbidden"],
      [{ cookie: v.cookie, origin: ORIGIN, "content-type": "text/plain" }, 400, "invalid_request"],
      [{ cookie: v.cookie, origin: ORIGIN }, 400, "invalid_request", "{}"],
      [{ cookie: v.cookie, origin: ORIGIN }, 400, "invalid_request", JSON.stringify({ venueId: v.venueId, force: true })],
      [{ cookie: v.cookie, origin: ORIGIN }, 400, "invalid_request", "not json"],
    ];
    for (const [headers, expected, code, sentBody] of cases) {
      const res = await post(headers, sentBody);
      expect([res.status, ((await res.json()) as { code: string }).code], JSON.stringify(headers)).toEqual([expected, code]);
    }
    expect((await sandboxRow(v.userId))!.venueId).toBe(v.venueId);
  });

  it("refuses whoever is not signed in with nothing read of their body", async () => {
    const refused = async (headers: Record<string, string>) => {
      const body = counted(1024, { hangs: true });
      const init = { method: "POST", body: body.stream, headers: { "content-type": "application/json", ...headers }, duplex: "half" };
      return [await answerOf(app.request("/api/demo/reset", init as RequestInit)), body.read()];
    };
    for (const size of [{}, { "content-length": "2048" }] as Record<string, string>[]) {
      expect(await refused(size)).toEqual(["401 unauthorized", 0]);
      expect(await refused({ ...size, apikey: "invented-0123456789abcdefghijklmnop" })).toEqual(["403 forbidden", 0]);
    }
  });

  it("does not exist outside demo mode", async () => {
    const v = await visitor();
    vi.stubEnv("DEMO_MODE", "0");
    expect((await reset(v)).status).toBe(404);
    expect((await app.request("/api/demo/reset", { method: "POST", body: "{}" })).status).toBe(404);
    expect((await held(v.venueId)).venues).toBe(1);
  });

  it("resets once for a repeated request", async () => {
    const v = await visitor();
    const first = v.venueId;
    const fresh = await resetOk(v);
    expect((await reset(v, first)).status).toBe(404);
    expect((await sandboxRow(v.userId))!.venueId).toBe(fresh.venueId);
    expect((await sandboxRow(v.userId))!.resetAt.length).toBe(1);
  });

  it("ends with exactly one sandbox when requests race", async () => {
    const v = await visitor();
    const old = v.venueId;
    const answers = await Promise.all(Array.from({ length: 6 }, () => reset(v, old)));
    const codes = await Promise.all(
      answers.map(async (r) => (r.status === 200 ? "ok" : ((await r.json()) as { code: string }).code)),
    );
    expect(codes.filter((c) => c === "ok")).toHaveLength(1);
    for (const code of codes) expect(["ok", "demo_reset_in_progress", "venue_not_found"]).toContain(code);
    await nothingLeft(old);
    expect(await venueCount()).toBe(1);
    expect(await venuesOf(v.userId)).toEqual([(await sandboxRow(v.userId))!.venueId]);
    expect((await sandboxRow(v.userId))!.resetAt.length).toBe(1);
  });

  // Seven demo builds: two sign-ups and five resets. The last four build SMALL_TEMPLATE, as the limit does not depend on
  // what is built. With the lock-order check it still takes about 15 s alone, too close to the 20 s default.
  it("allows 3 resets in 24 hours and says when the next one is possible", { timeout: 60_000 }, async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    const v = await visitor();
    const other = await visitor();
    await resetOk(v);
    buildFrom(SMALL_TEMPLATE);
    vi.setSystemTime(Date.now() + HOUR);
    await resetOk(v);
    await resetOk(v);
    const last = v.venueId;

    const refused = await reset(v);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe(String(23 * 3600));
    expect(await refused.json()).toMatchObject({ code: "demo_reset_limit", retryable: true });
    expect((await sandboxRow(v.userId))!.venueId).toBe(last);
    await resetOk(other);

    vi.setSystemTime(Date.now() + 23 * HOUR + 1000);
    await resetOk(v);
    expect((await reset(v)).status).toBe(429);
  });

  it("reads the limit from DEMO_MAX_RESETS_PER_DAY", async () => {
    vi.stubEnv("DEMO_MAX_RESETS_PER_DAY", "1");
    const v = await visitor();
    await resetOk(v);
    expect((await reset(v)).status).toBe(429);
  });

  it("keeps the old sandbox, its keys and the budget when the new one fails to build", async () => {
    vi.useFakeTimers({ now: lateTonight(), toFake: ["Date"] });
    const v = await visitor();
    const key = await makeKey(v);
    const before = await held(v.venueId);
    // The logo is the last thing a build writes, so everything before it is undone too.
    const broken = { ...SMALL_TEMPLATE, logo: new Uint8Array() };
    await expect(resetSandbox(db, v.userId, v.venueId, { template: broken })).rejects.toThrow("logo is invalid");
    expect(await held(v.venueId)).toEqual(before);
    expect(await venueCount()).toBe(1);
    expect((await sandboxRow(v.userId))!.resetAt).toEqual([]);
    expect((await withKey(key, v.venueId)).status).toBe(200);
    buildFrom(SMALL_TEMPLATE);
    await resetOk(v);
  });

  it("fills the same tables from the small template as from the real one, with the same events and statuses", async () => {
    vi.useFakeTimers({ now: lateTonight(), toFake: ["Date"] });
    const v = await visitor();
    const real = await kinds(v.venueId);
    expect(real.statuses).toEqual(["attended", "booked", "cancelled", "no_show", "seated"]);
    buildFrom(SMALL_TEMPLATE);
    const small = await resetOk(v);
    expect(await kinds(small.venueId)).toEqual(real);
    // A build ignores a change the engine refuses, so look at the party that `settle` makes one larger.
    const at = toTimestamp(nightAhead(DEMO_TEMPLATE, 1), "13:30", DEMO_TEMPLATE.venue.timezone);
    const changed = and(eq(reservations.venueId, small.venueId), eq(reservations.startsAt, at));
    expect(await db.select({ partySize: reservations.partySize }).from(reservations).where(changed)).toEqual([{ partySize: 3 }]);
  });

  it("works when the demo holds its most live sandboxes, because it adds none", async () => {
    const v = await visitor();
    vi.stubEnv("DEMO_MAX_SANDBOXES", "1");
    await resetOk(v);
    expect(await venueCount()).toBe(1);
  });

  it("respects the cap of new sandboxes per day, and keeps the old one when refused", async () => {
    const v = await visitor();
    await visitor();
    vi.stubEnv("DEMO_MAX_NEW_PER_DAY", "1");
    await age(v.userId, 2 * DAY);
    const before = await held(v.venueId);
    const refused = await reset(v);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "demo_full", retryable: true });
    expect(await held(v.venueId)).toEqual(before);

    // A sandbox already counted today takes no further place.
    vi.stubEnv("DEMO_MAX_NEW_PER_DAY", "2");
    await age(v.userId, HOUR);
    await resetOk(v);
  });

  it("restarts the expiry", async () => {
    const v = await visitor();
    await db.update(demoSandboxes).set({ lastUsedAt: new Date(Date.now() - 13 * DAY) }).where(eq(demoSandboxes.userId, v.userId));
    const { expiresAt } = await resetOk(v);
    expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now() + 14 * DAY - HOUR);
  });

  it("lets an insert in flight finish, and leaves none of it behind", async () => {
    const v = await visitor();
    const old = v.venueId;
    let pending!: Promise<Response>;
    await db.transaction(async (tx) => {
      await tx.execute(sql`INSERT INTO guests (id, venue_id, name, last_visit_at) VALUES ('late-guest', ${old}, 'Late', now())`);
      pending = Promise.resolve(reset(v, old));
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect((await pending).status).toBe(200);
    await nothingLeft(old);
  });

  it("lets a change in flight finish, and leaves none of it behind", async () => {
    const v = await visitor();
    const old = v.venueId;
    const [booking] = await db.select().from(reservations).where(eq(reservations.venueId, old)).limit(1);
    let pending!: Promise<Response>;
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT 1 FROM reservations WHERE id = ${booking!.id} FOR UPDATE`);
      pending = Promise.resolve(reset(v, old));
      await new Promise((resolve) => setTimeout(resolve, 300));
      await appendEvents(tx, old, [{ type: "cancelled", reservationId: booking!.id, version: 99 }]);
    });
    expect((await pending).status).toBe(200);
    await nothingLeft(old);
  });
});
