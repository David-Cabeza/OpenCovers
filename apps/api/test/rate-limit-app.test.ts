import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { user, venueMemberships } from "../src/db/schema";
import { auth } from "../src/lib/auth";
import { createVenue } from "../src/lib/venue";

process.env.RATE_LIMIT = "on";
process.env.TRUST_PROXY = "true";
process.env.RATE_LIMIT_AUTH = "3/1h";
process.env.RATE_LIMIT_SIGNUP = "2/1h";
process.env.RATE_LIMIT_INVITATION = "4/1h";
process.env.RATE_LIMIT_VENUE_CREATION = "3/1h";

const { default: app } = await import("../src/app");

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE TABLE account, session, verification, "user", venue_memberships, events, tombstones, idempotency_keys, table_allocations, reservations, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
});

afterAll(() => {
  delete process.env.RATE_LIMIT;
  delete process.env.TRUST_PROXY;
  delete process.env.RATE_LIMIT_AUTH;
  delete process.env.RATE_LIMIT_SIGNUP;
  delete process.env.RATE_LIMIT_INVITATION;
  delete process.env.RATE_LIMIT_VENUE_CREATION;
  delete process.env.SIGNUP;
});

let counter = 0;
function freshIp() {
  counter += 1;
  return `198.51.${Math.floor(counter / 250)}.${counter % 250}`;
}

function post(path: string, ip: string, body: unknown, headers: Record<string, string> = {}) {
  return app.request(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "http://localhost:3000",
      "x-forwarded-for": ip,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function signIn(ip: string, email: string, password = "wrong-password-1") {
  return post("/api/auth/sign-in/email", ip, { email, password });
}

function signUp(ip: string, email: string, headers: Record<string, string> = {}) {
  return post("/api/auth/sign-up/email", ip, { name: "Staff", email, password: "password123" }, headers);
}

async function adminCookie(venueId: string): Promise<string> {
  const res = await auth.api.signUpEmail({
    body: { name: "Admin", email: `admin-${venueId}@example.com`, password: "password123" },
    asResponse: true,
  });
  const body = await res.json();
  await createVenue(db, body.user.id, { id: venueId, name: venueId });
  const cookie = res.headers.get("set-cookie");
  if (!cookie) throw new Error("sign-up did not set a session cookie");
  return cookie;
}

async function invite(cookie: string, venueId: string): Promise<string> {
  const res = await app.request(`/v1/venues/${venueId}/invitations`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ role: "write" }),
  });
  expect(res.status).toBe(201);
  return (await res.json()).invitation.token;
}

describe("rate limiting on the real app", () => {
  it("limits sign-in per client address and then answers 429 with Retry-After", async () => {
    const ip = freshIp();
    const out: number[] = [];
    for (let i = 0; i < 3; i += 1) out.push((await signIn(ip, "nobody@example.com")).status);
    expect(out).toEqual([401, 401, 401]);

    const res = await signIn(ip, "nobody@example.com");
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await res.json()).toEqual({ code: "rate_limited", message: expect.any(String), retryable: true });
  });

  it("refuses a body that is not JSON before it counts, spent budget or not", async () => {
    const ip = freshIp();
    const form = async () => (await post("/api/auth/sign-in/email", ip, {}, { "content-type": "application/x-www-form-urlencoded" })).status;
    for (let i = 0; i < 6; i += 1) expect(await form()).toBe(415);
    for (let i = 0; i < 3; i += 1) expect((await signIn(ip, "nobody@example.com")).status).toBe(401);
    expect((await signIn(ip, "nobody@example.com")).status).toBe(429);
    expect(await form()).toBe(415);
  });

  it("is the only limiter, so better-auth never answers its own 429", async () => {
    const context = await auth.$context;
    expect(context.rateLimit.enabled).toBe(false);
  });

  it("leaves another client address alone", async () => {
    const spent = freshIp();
    for (let i = 0; i < 4; i += 1) await signIn(spent, "nobody@example.com");
    expect((await signIn(freshIp(), "nobody@example.com")).status).toBe(401);
  });

  it("answers the same 429 whether the account exists or not, and a right password does not skip it", async () => {
    await auth.api.signUpEmail({
      body: { name: "Staff", email: "staff@example.com", password: "password123" },
    });
    const ipKnown = freshIp();
    const ipUnknown = freshIp();
    for (let i = 0; i < 3; i += 1) {
      await signIn(ipKnown, "staff@example.com");
      await signIn(ipUnknown, "ghost@example.com");
    }
    const known = await signIn(ipKnown, "staff@example.com", "password123");
    const unknown = await signIn(ipUnknown, "ghost@example.com");
    expect(known.status).toBe(429);
    expect(unknown.status).toBe(429);
    expect(await known.text()).toBe(await unknown.text());
    // Retry-After counts the seconds left in each address's own window, rounded up. The two windows opened at
    // different moments (an existing account hashes the wrong password, a ghost one does not), so on a slow run
    // the values can sit one second apart. The body, which must not differ, is compared exactly above.
    const left = (res: Response) => Number(res.headers.get("retry-after"));
    expect(Math.abs(left(known) - left(unknown))).toBeLessThanOrEqual(1);
  });

  it("limits sign-up and creates no account once the limit is spent", async () => {
    const ip = freshIp();
    for (let i = 0; i < 2; i += 1) {
      expect((await signUp(ip, `staff-${i}@example.com`)).status).toBe(200);
    }
    const res = await signUp(ip, "staff-3@example.com");
    expect(res.status).toBe(429);
    expect(await db.select().from(user)).toHaveLength(2);
  });

  it("counts invitation redemption and token sign-ups on one budget", async () => {
    const ip = freshIp();
    const redeem: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      redeem.push((await post("/v1/invitations/redeem", ip, { token: "x.y" })).status);
    }
    expect(redeem.slice(0, 4)).not.toContain(429);
    expect(redeem[4]).toBe(429);

    const withToken = await signUp(ip, "invited@example.com", {
      "x-invitation-token": "not-a-real-id.not-a-real-secret",
    });
    expect(withToken.status).toBe(429);
    expect((await signUp(ip, "plain@example.com")).status).not.toBe(429);

    const other = await post("/v1/invitations/redeem", freshIp(), { token: "x.y" });
    expect(other.status).not.toBe(429);
  });

  it("counts the link check on the same budget as a redemption", async () => {
    const ip = freshIp();
    const check: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      check.push((await post("/v1/invitations/check", ip, { token: "x.y" })).status);
    }
    expect(check.slice(0, 4)).not.toContain(429);
    expect(check[4]).toBe(429);
    expect((await post("/v1/invitations/redeem", ip, { token: "x.y" })).status).toBe(429);
    expect((await post("/v1/invitations/check", freshIp(), { token: "x.y" })).status).not.toBe(429);
  });

  it("never limits health, session reads or other reads", async () => {
    const ip = freshIp();
    for (const path of ["/health", "/api/auth/get-session", "/v1/venues"]) {
      for (let i = 0; i < 30; i += 1) {
        const res = await app.request(path, { headers: { "x-forwarded-for": ip } });
        expect(res.status, path).not.toBe(429);
      }
    }
  });

  it("does not change a request's own answer before the limit", async () => {
    const res = await post("/api/auth/sign-up/email", freshIp(), {});
    expect(res.status).toBe(400);
  });

  it("counts a real invitation redeem and a real token sign-up on one budget, and still lets valid ones through", async () => {
    const admin = await adminCookie("v-limit");
    const ip = freshIp();

    const signedUp = await signUp(ip, "invited@example.com", {
      "x-invitation-token": await invite(admin, "v-limit"),
    });
    expect(signedUp.status).toBe(200);
    const [invited] = await db.select().from(user).where(sql`email = 'invited@example.com'`);
    const granted = await db
      .select()
      .from(venueMemberships)
      .where(sql`user_id = ${invited?.id} and venue_id = 'v-limit'`);
    expect(granted.map((m) => m.role)).toEqual(["write"]);

    const cookie = (await auth.api.signInEmail({
      body: { email: "invited@example.com", password: "password123" },
      asResponse: true,
    })).headers.get("set-cookie");
    expect(cookie).toBeTruthy();

    const redeemed = await app.request("/v1/invitations/redeem", {
      method: "POST",
      headers: { cookie: cookie ?? "", "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ token: await invite(admin, "v-limit") }),
    });
    expect(redeemed.status).toBe(200);

    const statuses: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      statuses.push((await post("/v1/invitations/redeem", ip, { token: "id.secret" })).status);
    }
    expect(statuses).toEqual([401, 401, 429]);

    const refused = await signUp(ip, "late@example.com", {
      "x-invitation-token": await invite(admin, "v-limit"),
    });
    expect(refused.status).toBe(429);
    expect(await db.select().from(user).where(sql`email = 'late@example.com'`)).toHaveLength(0);
  });

  describe("venue creation", () => {
    function create(ip: string, cookie: string | undefined, body: unknown, headers: Record<string, string> = {}) {
      return post("/v1/venues", ip, body, { ...(cookie ? { cookie } : {}), ...headers });
    }

    it("creates venues until the budget is spent, then answers 429 with Retry-After and creates nothing", async () => {
      const cookie = await adminCookie("v-base");
      const ip = freshIp();
      const out: number[] = [];
      for (let i = 0; i < 3; i += 1) out.push((await create(ip, cookie, { name: `V${i}` })).status);
      expect(out).toEqual([201, 201, 201]);

      const res = await create(ip, cookie, { name: "Over" });
      expect(res.status).toBe(429);
      expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(await res.json()).toEqual({ code: "rate_limited", message: expect.any(String), retryable: true });
      const names = (await db.execute(sql`SELECT name FROM venues`)).rows.map((r) => r.name);
      expect(names).not.toContain("Over");
      expect(names).toHaveLength(4);
    });

    it("keys clients separately and leaves other routes alone", async () => {
      const cookie = await adminCookie("v-other");
      const spent = freshIp();
      for (let i = 0; i < 4; i += 1) await create(spent, cookie, { name: `S${i}` });
      expect((await create(spent, cookie, { name: "again" })).status).toBe(429);
      expect((await create(freshIp(), cookie, { name: "elsewhere" })).status).toBe(201);

      const list = await app.request("/v1/venues", { headers: { cookie, "x-forwarded-for": spent } });
      expect(list.status).toBe(200);
      expect((await signIn(spent, "nobody@example.com")).status).toBe(401);
      const inv = await post("/v1/venues/v-other/invitations", spent, { role: "write" }, { cookie });
      expect(inv.status).toBe(201);
    });

    it("counts refused creations: a 401 and a 403 venue_creation_closed spend the budget", async () => {
      const cookie = await adminCookie("v-closed");
      process.env.SIGNUP = "first-user";
      const ip = freshIp();
      expect((await create(ip, undefined, { name: "x" })).status).toBe(401);
      const refused = await create(ip, cookie, { name: "x" });
      expect(refused.status).toBe(403);
      expect((await refused.json()).code).toBe("venue_creation_closed");
      expect((await create(ip, cookie, { name: "x" })).status).toBe(403);
      const limited = await create(ip, cookie, { name: "x" });
      expect(limited.status).toBe(429);
      expect((await limited.json()).code).toBe("rate_limited");
    });

    it("counts a replay of the same request: the route takes no Idempotency-Key, so every call spends budget", async () => {
      const cookie = await adminCookie("v-replay");
      const ip = freshIp();
      const headers = { "idempotency-key": "same-key" };
      const out: number[] = [];
      for (let i = 0; i < 4; i += 1) {
        out.push((await create(ip, cookie, { name: "R" }, headers)).status);
      }
      expect(out[0]).toBe(201);
      expect(out[3]).toBe(429);
    });
  });
});
