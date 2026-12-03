// A sandbox expires 14 days after its last use (ADR-0022, amendment of 2026-12-03). Time passes by faking `Date`, which
// the API, the session store and the cleanup all read.
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { demoSandboxes, user } from "../src/db/schema";
import { cleanupExpiredSandboxes } from "../src/demo/cleanup";
import { CHALLENGE_HEADER, magicLinkChallenges, SOLUTION_HEADER } from "../src/demo/magic-link-challenge";
import { demoSettings } from "../src/demo/settings";
import { createAuth } from "../src/lib/auth";
import { solve } from "../src/lib/public-challenge";

const sent: { to: string; text: string }[] = [];
const demoAuth = createAuth(demoSettings({ DEMO_MODE: "1" }), {
  sendMail: async (to, _subject, text) => void sent.push({ to, text }),
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  vi.stubEnv("DEMO_MODE", "1");
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
  await db.execute(
    sql`TRUNCATE TABLE demo_sandbox, account, session, verification, "user", venue_memberships, sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guests, guest_audit, self_service_links, grants, api_keys, services, tables, floor_items, webhook_endpoints, venue_online_booking, venues RESTART IDENTITY CASCADE`,
  );
  vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);

let n = 0;
async function visitor() {
  const email = `use-${++n}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const { challenge } = magicLinkChallenges().issue(email);
  await demoAuth.api.signInMagicLink({
    body: { email },
    headers: new Headers({ [CHALLENGE_HEADER]: JSON.stringify(challenge), [SOLUTION_HEADER]: solve(challenge) }),
  });
  const mail = sent.filter((m) => m.to === email).pop()!;
  const token = new URL(mail.text.match(/https?:\/\/\S+/)![0]).searchParams.get("token")!;
  const res = await demoAuth.api.magicLinkVerify({ query: { token }, headers: new Headers(), asResponse: true });
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const [box] = await db
    .select({ userId: demoSandboxes.userId, venueId: demoSandboxes.venueId })
    .from(demoSandboxes)
    .innerJoin(user, eq(user.id, demoSandboxes.userId))
    .where(eq(user.email, email));
  return { cookie, userId: box!.userId, venueId: box!.venueId };
}
type Visitor = Awaited<ReturnType<typeof visitor>>;

const session = (v: Visitor) => ({ headers: { cookie: v.cookie } });
const apiKey = (key: string) => ({ headers: { apikey: key } });

async function makeKey(v: Visitor): Promise<string> {
  const key = `sandbox-key-${v.venueId}-${"x".repeat(32)}`;
  const res = await app.request(`/v1/venues/${v.venueId}/keys`, {
    method: "POST",
    headers: { cookie: v.cookie, origin: "http://localhost:5173", "content-type": "application/json" },
    body: JSON.stringify({ key, principal: "integrator", role: "write" }),
  });
  expect(res.status).toBe(201);
  return key;
}

async function lastUse(v: Visitor): Promise<number | undefined> {
  const [row] = await db.select().from(demoSandboxes).where(eq(demoSandboxes.userId, v.userId));
  return row?.lastUsedAt.getTime();
}

async function expiresAt(v: Visitor): Promise<number> {
  const res = await app.request("/api/demo/status", session(v));
  return Date.parse(((await res.json()) as { expiresAt: string }).expiresAt);
}

/** Twenty days with one request and one cleanup run each. */
async function dailyFor20Days(request: () => Response | Promise<Response>) {
  for (let day = 1; day <= 20; day++) {
    pass(DAY);
    expect((await request()).status, `day ${day}`).toBe(200);
    await cleanupExpiredSandboxes(db);
  }
}

describe("what counts as use", () => {
  it("keeps a sandbox past day 14 while its API key books or reads every day, and deletes an unused one", async () => {
    const used = await visitor();
    const unused = await visitor();
    const key = await makeKey(used);
    await dailyFor20Days(() => app.request(`/v1/venues/${used.venueId}/config`, apiKey(key)));
    expect(await lastUse(used)).toBe(Date.now());
    expect(await lastUse(unused)).toBeUndefined();
  });

  it("counts a key listing its venues", async () => {
    const v = await visitor();
    const key = await makeKey(v);
    await dailyFor20Days(() => app.request("/v1/venues", apiKey(key)));
    expect(await lastUse(v)).toBeDefined();
  });

  it.each([
    ["a venue route", (v: Visitor) => `/v1/venues/${v.venueId}/config`],
    ["the venue list", () => "/v1/venues"],
    ["the account route", () => "/v1/account"],
    ["the demo status", () => "/api/demo/status"],
  ])("keeps a sandbox past day 14 while its owner's session reads %s every day", async (_name, path) => {
    const v = await visitor();
    await dailyFor20Days(() => app.request(path(v), session(v)));
    expect(await lastUse(v)).toBe(Date.now());
  });

  it("moves expiresAt with use, writing at most once an hour", async () => {
    const v = await visitor();
    const key = await makeKey(v);
    const first = await expiresAt(v);
    expect(first).toBe((await lastUse(v))! + 14 * DAY);

    pass(HOUR / 2);
    await app.request(`/v1/venues/${v.venueId}/config`, apiKey(key));
    expect(await expiresAt(v)).toBe(first);

    pass(HOUR);
    expect(await expiresAt(v)).toBe(Date.now() + 14 * DAY);
  });

  it("is not extended by guests, by failed authentication, or by another sandbox's owner and key", async () => {
    const v = await visitor();
    const other = await visitor();
    const otherKey = await makeKey(other);
    const key = await makeKey(v);
    const before = await lastUse(v);
    const { bookingKey } = (await (await app.request("/api/demo/status", session(v))).json()) as { bookingKey: string };
    pass(2 * DAY);

    const both = { headers: { cookie: v.cookie, apikey: key } };
    for (const path of [`/v1/public/${bookingKey}`, `/v1/public/${bookingKey}/days?partySize=2`]) {
      expect((await app.request(path)).status).toBe(200);
      // The public routes read no credential, so one that rides along is not use either.
      expect((await app.request(path, both)).status).toBe(200);
    }
    expect((await app.request(`/v1/venues/${v.venueId}/public.jsonld`, both)).status).toBe(200);
    expect((await app.request(`/v1/venues/${v.venueId}/config`)).status).toBe(401);
    expect((await app.request(`/v1/venues/${v.venueId}/config`, apiKey("no-such-key".repeat(4)))).status).toBe(401);
    expect((await app.request(`/v1/venues/${v.venueId}/config`, apiKey(otherKey))).status).toBe(404);
    expect((await app.request(`/v1/venues/${v.venueId}/config`, session(other))).status).toBe(404);
    await app.request("/api/demo/status", { headers: { cookie: "better-auth.session_token=nope.nope" } });

    expect(await lastUse(v)).toBe(before);
    pass(13 * DAY);
    expect((await app.request(`/v1/public/${bookingKey}`)).status).toBe(200);
    await cleanupExpiredSandboxes(db);
    expect(await lastUse(v)).toBeUndefined();
  });

  it("does not count the all-venues grant", async () => {
    const v = await visitor();
    const key = "operator-key-".repeat(4);
    await db.execute(sql`INSERT INTO api_keys (hash, principal, role) VALUES (encode(sha256(${key}::bytea), 'hex'), 'operator', 'read')`);
    await db.execute(sql`INSERT INTO grants (key_hash, venue_id) VALUES (encode(sha256(${key}::bytea), 'hex'), '*')`);
    const before = await lastUse(v);
    pass(2 * DAY);
    expect((await app.request(`/v1/venues/${v.venueId}/config`, apiKey(key))).status).toBe(200);
    expect((await app.request("/v1/venues", apiKey(key))).status).toBe(200);
    expect(await lastUse(v)).toBe(before);
  });

  it("writes nothing outside demo mode", async () => {
    const v = await visitor();
    const key = await makeKey(v);
    const before = await lastUse(v);
    pass(2 * DAY);
    vi.stubEnv("DEMO_MODE", "0");
    expect((await app.request(`/v1/venues/${v.venueId}/config`, apiKey(key))).status).toBe(200);
    expect((await app.request("/v1/venues", apiKey(key))).status).toBe(200);
    expect((await app.request("/v1/venues", session(v))).status).toBe(200);
    expect((await app.request("/api/demo/status", session(v))).status).toBe(200);
    expect(await lastUse(v)).toBe(before);
  });
});

describe("recording use never gets in the way", () => {
  it("answers the request when the write fails", async () => {
    const v = await visitor();
    const key = await makeKey(v);
    const before = await lastUse(v);
    pass(2 * DAY);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await db.execute(sql`CREATE FUNCTION refuse_use() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`);
    try {
      await db.execute(sql`CREATE TRIGGER refuse_use BEFORE UPDATE ON demo_sandbox FOR EACH ROW EXECUTE FUNCTION refuse_use()`);
      expect((await app.request(`/v1/venues/${v.venueId}/config`, apiKey(key))).status).toBe(200);
      expect((await app.request("/api/demo/status", session(v))).status).toBe(200);
      expect(await lastUse(v)).toBe(before);
      expect(log).toHaveBeenCalledWith("demo sandbox use not recorded", expect.anything());
    } finally {
      await db.execute(sql`DROP FUNCTION refuse_use() CASCADE`);
      log.mockRestore();
    }
  });

  it("does not wait for a row another transaction holds", async () => {
    const v = await visitor();
    const key = await makeKey(v);
    pass(2 * DAY);
    await db.transaction(async (tx) => {
      await tx.select().from(demoSandboxes).where(eq(demoSandboxes.userId, v.userId)).for("update");
      // Awaited with the lock held: a request that waited for the row would never finish.
      expect((await app.request(`/v1/venues/${v.venueId}/config`, apiKey(key))).status).toBe(200);
    });
  });

  it("cleanup keeps a sandbox that is used after cleanup listed it as expired", async () => {
    const v = await visitor();
    pass(15 * DAY);
    let cleanup!: ReturnType<typeof cleanupExpiredSandboxes>;
    await db.transaction(async (tx) => {
      await tx.update(demoSandboxes).set({ lastUsedAt: new Date() }).where(eq(demoSandboxes.userId, v.userId));
      // Cleanup still reads the old time, and then waits for this row.
      cleanup = cleanupExpiredSandboxes(db);
      await vi.waitFor(async () => {
        const { rows } = await db.execute(sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
        expect(rows.length).toBeGreaterThan(0);
      });
    });
    expect(await cleanup).toMatchObject({ sandboxes: 0, accounts: 0 });
    expect(await lastUse(v)).toBeDefined();
  });
});
