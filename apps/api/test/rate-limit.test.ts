import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_RULES,
  createRateLimiter,
  describeRateLimit,
  rateLimitConfigFromEnv,
  rulesFor,
  type RateLimitOptions,
} from "../src/lib/rate-limit";

type Env = Record<string, string | undefined>;

function build(env: Env = {}, options: RateLimitOptions = {}) {
  const limiter = createRateLimiter(rateLimitConfigFromEnv({ RATE_LIMIT: "on", ...env }), options);
  const app = new Hono();
  app.use("*", limiter.middleware);
  app.all("*", (c) => c.json({ ok: true }, Number(c.req.header("x-test-status") ?? 200) as 200));
  return { app, limiter };
}

interface Call {
  ip?: string;
  socket?: string;
  headers?: Record<string, string>;
}

function call(app: Hono, method: string, path: string, opts: Call = {}) {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.ip) headers["x-forwarded-for"] = opts.ip;
  return app.request(path, { method, headers }, {
    incoming: { socket: { remoteAddress: opts.socket ?? "10.0.0.1" } },
  });
}

async function statuses(n: number, fn: (i: number) => Promise<Response>) {
  const out: number[] = [];
  for (let i = 0; i < n; i += 1) out.push((await fn(i)).status);
  return out;
}

const SIGN_IN = "/api/auth/sign-in/email";
const SIGN_UP = "/api/auth/sign-up/email";
const REDEEM = "/v1/invitations/redeem";
const TRUST = { TRUST_PROXY: "true" };

describe("rateLimitConfigFromEnv", () => {
  it("is off by default outside production, so local development needs no setting", () => {
    expect(rateLimitConfigFromEnv({}).enabled).toBe(false);
    expect(rateLimitConfigFromEnv({ NODE_ENV: "development" }).enabled).toBe(false);
    expect(rateLimitConfigFromEnv({ NODE_ENV: "test" }).enabled).toBe(false);
  });

  it("is on by default when NODE_ENV is production, with safe defaults and no proxy trust", () => {
    const config = rateLimitConfigFromEnv({ NODE_ENV: "production" });
    expect(config.enabled).toBe(true);
    expect(config.trustProxy).toBe(false);
    expect(config.rules).toEqual(DEFAULT_RULES);
  });

  it("lets RATE_LIMIT win over NODE_ENV in both directions", () => {
    expect(rateLimitConfigFromEnv({ NODE_ENV: "production", RATE_LIMIT: "off" }).enabled).toBe(false);
    expect(rateLimitConfigFromEnv({ NODE_ENV: "development", RATE_LIMIT: "on" }).enabled).toBe(true);
    expect(rateLimitConfigFromEnv({ RATE_LIMIT: "on" }).enabled).toBe(true);
  });

  it("treats an empty RATE_LIMIT as unset", () => {
    expect(rateLimitConfigFromEnv({ NODE_ENV: "production", RATE_LIMIT: "" }).enabled).toBe(true);
    expect(rateLimitConfigFromEnv({ RATE_LIMIT: "" }).enabled).toBe(false);
  });

  it("states in one line whether limits are on or off and why", () => {
    const line = (env: Env) => describeRateLimit(rateLimitConfigFromEnv(env), env);
    expect(line({})).toMatch(/off.*NODE_ENV.*production/i);
    expect(line({ NODE_ENV: "production" })).toMatch(/on.*NODE_ENV=production/i);
    expect(line({ RATE_LIMIT: "off", NODE_ENV: "production" })).toMatch(/off.*RATE_LIMIT=off/);
    expect(line({ RATE_LIMIT: "on" })).toMatch(/on.*RATE_LIMIT=on/);
    expect(line({})).not.toContain("\n");
  });

  it("documents these defaults, so changing one is a deliberate act", () => {
    expect(DEFAULT_RULES).toEqual({
      auth: { max: 30, windowMs: 15 * 60_000 },
      signup: { max: 5, windowMs: 60 * 60_000 },
      invitation: { max: 10, windowMs: 15 * 60_000 },
      venue_creation: { max: 10, windowMs: 60 * 60_000 },
      public_read: { max: 300, windowMs: 15 * 60_000 },
      auth_read: { max: 300, windowMs: 15 * 60_000 },
      public_booking: { max: 10, windowMs: 60 * 60_000 },
      public_venue: { max: 100, windowMs: 60 * 60_000 },
      public_resend: { max: 100, windowMs: 60 * 60_000 },
      self_service: { max: 60, windowMs: 15 * 60_000 },
      public_days: { max: 60, windowMs: 15 * 60_000 },
      magic_link: { max: 1, windowMs: 60_000 },
      magic_link_day: { max: 5, windowMs: 24 * 60 * 60_000 },
      magic_link_ip: { max: 10, windowMs: 60 * 60_000 },
      demo_challenge: { max: 60, windowMs: 60 * 60_000 },
      oauth_authorize: { max: 30, windowMs: 15 * 60_000 },
      oauth_token: { max: 60, windowMs: 15 * 60_000 },
      logo_write: { max: 20, windowMs: 60 * 60_000 },
      logo_read: { max: 3000, windowMs: 15 * 60_000 },
      staff_availability: { max: 120, windowMs: 60_000 },
      staff_search: { max: 120, windowMs: 60_000 },
      venue_export: { max: 10, windowMs: 24 * 3_600_000 },
    });
  });

  it("treats empty values as unset", () => {
    const config = rateLimitConfigFromEnv({
      NODE_ENV: "production",
      RATE_LIMIT: "",
      TRUST_PROXY: "",
      RATE_LIMIT_AUTH: "",
    });
    expect(config.enabled).toBe(true);
    expect(config.trustProxy).toBe(false);
    expect(config.rules.auth).toEqual(DEFAULT_RULES.auth);
  });

  it("switches off and on", () => {
    expect(rateLimitConfigFromEnv({ RATE_LIMIT: "off" }).enabled).toBe(false);
    expect(rateLimitConfigFromEnv({ RATE_LIMIT: "on" }).enabled).toBe(true);
  });

  it("reads a rule as max over a window in seconds, minutes or hours", () => {
    const config = rateLimitConfigFromEnv({
      RATE_LIMIT_AUTH: "3/10s",
      RATE_LIMIT_SIGNUP: "7/2h",
      RATE_LIMIT_INVITATION: "12/30m",
    });
    expect(config.rules.auth).toEqual({ max: 3, windowMs: 10_000 });
    expect(config.rules.signup).toEqual({ max: 7, windowMs: 7_200_000 });
    expect(config.rules.invitation).toEqual({ max: 12, windowMs: 1_800_000 });
  });

  it("reads TRUST_PROXY", () => {
    expect(rateLimitConfigFromEnv({ TRUST_PROXY: "true" }).trustProxy).toBe(true);
    expect(rateLimitConfigFromEnv({ TRUST_PROXY: "false" }).trustProxy).toBe(false);
  });

  it("rejects values it does not understand instead of falling back", () => {
    expect(() => rateLimitConfigFromEnv({ RATE_LIMIT: "OFF" })).toThrow(/RATE_LIMIT/);
    expect(() => rateLimitConfigFromEnv({ RATE_LIMIT: "false" })).toThrow(/RATE_LIMIT/);
    expect(() => rateLimitConfigFromEnv({ TRUST_PROXY: "yes" })).toThrow(/TRUST_PROXY/);
    for (const bad of ["10", "0/1m", "-1/1m", "1.5/1m", "10/0m", "10/1d", "10/m", "x/1m", "10/1m/2"]) {
      expect(() => rateLimitConfigFromEnv({ RATE_LIMIT_AUTH: bad })).toThrow(/RATE_LIMIT_AUTH/);
    }
  });
});

describe("limits trigger and reset", () => {
  it("answers 429 with a Retry-After and the error shape once the limit is spent", async () => {
    let now = 1_000_000;
    const { app } = build({ ...TRUST, RATE_LIMIT_AUTH: "3/1m" }, { now: () => now });
    expect(await statuses(3, () => call(app, "POST", SIGN_IN, { ip: "203.0.113.1" }))).toEqual([200, 200, 200]);

    now += 20_000;
    const res = await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("40");
    expect(res.headers.get("content-type")).toMatch(/application\/json/);
    const body = await res.json();
    expect(body).toEqual({ code: "rate_limited", message: expect.any(String), retryable: true });
  });

  it("lets requests through again when the window has passed", async () => {
    let now = 5_000;
    const { app } = build({ ...TRUST, RATE_LIMIT_AUTH: "2/10s" }, { now: () => now });
    await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" });
    await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" });
    expect((await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" })).status).toBe(429);

    now += 9_999;
    expect((await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" })).status).toBe(429);
    now += 1;
    expect(await statuses(3, () => call(app, "POST", SIGN_IN, { ip: "203.0.113.1" }))).toEqual([200, 200, 429]);
  });

  it("does not extend the window for a caller that keeps hitting the limit", async () => {
    let now = 0;
    const { app } = build({ ...TRUST, RATE_LIMIT_AUTH: "1/10s" }, { now: () => now });
    await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" });
    for (let i = 0; i < 9; i += 1) {
      now += 1_000;
      expect((await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" })).status).toBe(429);
    }
    now += 1_000;
    expect((await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" })).status).toBe(200);
  });

  it("reports the longest wait when two budgets are spent at once", async () => {
    let now = 0;
    const { app } = build(
      { ...TRUST, RATE_LIMIT_SIGNUP: "1/10s", RATE_LIMIT_INVITATION: "1/60s" },
      { now: () => now },
    );
    const headers = { "x-invitation-token": "abc.def" };
    await call(app, "POST", SIGN_UP, { ip: "203.0.113.1", headers });
    now = 1_000;
    const res = await call(app, "POST", SIGN_UP, { ip: "203.0.113.1", headers });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("59");
  });

  it("rounds Retry-After up to a whole second, never below 1", async () => {
    let now = 0;
    const { app } = build({ ...TRUST, RATE_LIMIT_AUTH: "1/10s" }, { now: () => now });
    await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" });
    now = 9_900;
    const res = await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" });
    expect(res.headers.get("retry-after")).toBe("1");
  });
});

describe("keys", () => {
  it("keeps one client address from spending another's budget", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_AUTH: "2/1m" });
    await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" });
    await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" });
    expect((await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" })).status).toBe(429);
    expect((await call(app, "POST", SIGN_IN, { ip: "203.0.113.2" })).status).toBe(200);
  });

  it("keeps the rules separate for the same address", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_AUTH: "1/1m", RATE_LIMIT_SIGNUP: "1/1m" });
    await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" });
    expect((await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" })).status).toBe(429);
    expect((await call(app, "POST", SIGN_UP, { ip: "203.0.113.1" })).status).toBe(200);
  });

  it("uses the last X-Forwarded-For entry, so a client cannot pick its own key", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_AUTH: "2/1m" });
    const out = await statuses(4, (i) =>
      call(app, "POST", SIGN_IN, { ip: `10.9.9.${i}, 203.0.113.9` }),
    );
    expect(out).toEqual([200, 200, 429, 429]);
  });

  it("ignores X-Forwarded-For unless the proxy is trusted", async () => {
    const warn = vi.fn();
    const { app } = build({ RATE_LIMIT_AUTH: "2/1m" }, { warn });
    const out = await statuses(4, (i) =>
      call(app, "POST", SIGN_IN, { ip: `198.51.100.${i}`, socket: "172.18.0.5" }),
    );
    expect(out).toEqual([200, 200, 429, 429]);
    expect((await call(app, "POST", SIGN_IN, { socket: "172.18.0.6" })).status).toBe(200);
  });

  it("warns once when a forwarded header arrives and the proxy is not trusted", async () => {
    const warn = vi.fn();
    const { app } = build({}, { warn });
    await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" });
    await call(app, "POST", SIGN_IN, { ip: "203.0.113.2" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/TRUST_PROXY/);
  });

  it("falls back to the socket address when a trusted proxy sends no usable header", async () => {
    const warn = vi.fn();
    const { app } = build({ ...TRUST, RATE_LIMIT_AUTH: "1/1m" }, { warn });
    expect((await call(app, "POST", SIGN_IN, { socket: "172.18.0.5" })).status).toBe(200);
    expect((await call(app, "POST", SIGN_IN, { socket: "172.18.0.5", ip: "not-an-ip" })).status).toBe(429);
    expect((await call(app, "POST", SIGN_IN, { socket: "172.18.0.6" })).status).toBe(200);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/TRUST_PROXY/);
  });

  it("groups an IPv6 client by its /48 and reads an IPv4-mapped address as IPv4", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_AUTH: "2/1m" });
    const out = await statuses(4, (i) =>
      call(app, "POST", SIGN_IN, { ip: `2001:db8:1:${i}:${i}::${i + 1}` }),
    );
    expect(out).toEqual([200, 200, 429, 429]);
    expect((await call(app, "POST", SIGN_IN, { ip: "2001:db8:2::1" })).status).toBe(200);

    const { app: mapped } = build({ ...TRUST, RATE_LIMIT_AUTH: "1/1m" });
    await call(mapped, "POST", SIGN_IN, { ip: "203.0.113.7" });
    expect((await call(mapped, "POST", SIGN_IN, { ip: "::ffff:203.0.113.7" })).status).toBe(429);
  });

  it("bounds its memory to the most clients each rule tracks", async () => {
    const { app, limiter } = build({ ...TRUST }, { maxKeys: 10 });
    for (let i = 0; i < 50; i += 1) {
      await call(app, "POST", SIGN_IN, { ip: `203.0.113.${i}` });
      await call(app, "GET", "/v1/public/pk_AAAAAAAAAAAAAAAAAAAAAA", { ip: `203.0.113.${i}` });
    }
    expect(limiter.size()).toBe(20);
  });

  it("drops expired clients to make room for new ones", async () => {
    let now = 0;
    const { app, limiter } = build({ ...TRUST, RATE_LIMIT_AUTH: "5/10s" }, { maxKeys: 10, now: () => now });
    for (let i = 0; i < 10; i += 1) await call(app, "POST", SIGN_IN, { ip: `203.0.113.${i}` });
    now = 11_000;
    const out = await statuses(5, (i) => call(app, "POST", SIGN_IN, { ip: `203.0.113.${100 + i}` }));
    expect(out).toEqual([200, 200, 200, 200, 200]);
    expect(limiter.size()).toBe(5);
  });

  it("refuses a new client only while every client a rule tracks has spent its budget, and says when one window ends", async () => {
    let now = 0;
    const warn = vi.fn();
    const { app } = build({ ...TRUST, RATE_LIMIT_AUTH: "2/1m" }, { maxKeys: 3, now: () => now, warn });
    for (let i = 0; i < 3; i += 1) {
      now = i * 1_000;
      expect((await call(app, "POST", SIGN_IN, { ip: `203.0.113.${i}` })).status).toBe(200);
      expect((await call(app, "POST", SIGN_IN, { ip: `203.0.113.${i}` })).status).toBe(200);
    }
    now = 5_000;
    const refused = await call(app, "POST", SIGN_IN, { ip: "203.0.113.50" });
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("55");
    expect((await refused.json()).code).toBe("rate_limited");
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/auth/));
    expect((await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" })).status).toBe(429);
    now = 60_000;
    expect((await call(app, "POST", SIGN_IN, { ip: "203.0.113.50" })).status).toBe(200);
  });

  it("makes room in a full table by dropping the oldest unspent client, never a spent one", async () => {
    let now = 0;
    const { app, limiter } = build({ ...TRUST, RATE_LIMIT_AUTH: "2/1m" }, { maxKeys: 3, now: () => now });
    // The oldest client spends its whole budget, two others make one request each.
    for (let i = 0; i < 2; i += 1) expect((await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" })).status).toBe(200);
    now = 1_000;
    expect((await call(app, "POST", SIGN_IN, { ip: "203.0.113.2" })).status).toBe(200);
    expect((await call(app, "POST", SIGN_IN, { ip: "203.0.113.3" })).status).toBe(200);
    // An attacker floods new addresses: each one is served, none resets the spent client, and memory stays bounded.
    for (let i = 0; i < 20; i += 1) {
      expect((await call(app, "POST", SIGN_IN, { ip: `198.51.100.${i}` })).status).toBe(200);
    }
    expect(limiter.size()).toBeLessThanOrEqual(3);
    expect((await call(app, "POST", SIGN_IN, { ip: "203.0.113.1" })).status).toBe(429);
  });

  it("keeps a spent sign-in budget however many new addresses arrive", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_AUTH: "2/1m" }, { maxKeys: 10 });
    await call(app, "POST", SIGN_IN, { ip: "198.51.100.1" });
    await call(app, "POST", SIGN_IN, { ip: "198.51.100.1" });
    expect((await call(app, "POST", SIGN_IN, { ip: "198.51.100.1" })).status).toBe(429);
    for (let i = 0; i < 11; i += 1) {
      await call(app, "POST", SIGN_IN, { ip: `203.0.113.${i}` });
      await call(app, "GET", "/v1/public/pk_AAAAAAAAAAAAAAAAAAAAAA", { ip: `203.0.113.${i}` });
    }
    expect((await call(app, "POST", SIGN_IN, { ip: "198.51.100.1" })).status).toBe(429);
  });
});

describe("what is limited", () => {
  it("limits every state-changing call under /api/auth, with sign-up on its own budget", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_AUTH: "2/1m", RATE_LIMIT_SIGNUP: "1/1m" });
    const paths = [SIGN_IN, "/api/auth/sign-out", "/api/auth/change-password"];
    for (const [i, path] of paths.entries()) {
      const out = await statuses(3, () => call(app, "POST", path, { ip: `203.0.113.${100 + i}` }));
      expect(out, path).toEqual([200, 200, 429]);
    }
    expect(await statuses(2, () => call(app, "POST", SIGN_UP, { ip: "203.0.113.200" }))).toEqual([200, 429]);
  });

  it("matches sign-up and redeem however the path is written", async () => {
    const { app } = build({
      ...TRUST,
      RATE_LIMIT_SIGNUP: "1/1m",
      RATE_LIMIT_INVITATION: "1/1m",
      RATE_LIMIT_AUTH: "100/1m",
    });
    expect((await call(app, "POST", SIGN_UP, { ip: "203.0.113.1" })).status).toBe(200);
    for (const variant of [`${SIGN_UP}/`, "/api/auth//sign-up/email", "/api/auth/sign-up/email//"]) {
      expect((await call(app, "POST", variant, { ip: "203.0.113.1" })).status, variant).toBe(429);
    }
    expect((await call(app, "POST", REDEEM, { ip: "203.0.113.2" })).status).toBe(200);
    for (const variant of [`${REDEEM}/`, "/v1//invitations/redeem", "/v1/invitations/%72edeem"]) {
      expect((await call(app, "POST", variant, { ip: "203.0.113.2" })).status, variant).toBe(429);
    }
  });

  it("limits an unknown state-changing path under /api/auth rather than letting it through", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_AUTH: "1/1m", RATE_LIMIT_SIGNUP: "100/1m" });
    expect((await call(app, "DELETE", "/api/auth/some/new/endpoint", { ip: "203.0.113.1" })).status).toBe(200);
    expect((await call(app, "PUT", "/api/auth/another", { ip: "203.0.113.1" })).status).toBe(429);
    expect((await call(app, "POST", "/api/auth", { ip: "203.0.113.1" })).status).toBe(429);
  });

  it("limits invitation redemption, also with a trailing slash", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_INVITATION: "2/1m" });
    expect(await statuses(2, () => call(app, "POST", REDEEM, { ip: "203.0.113.1" }))).toEqual([200, 200]);
    expect((await call(app, "POST", REDEEM, { ip: "203.0.113.1" })).status).toBe(429);
    expect((await call(app, "POST", `${REDEEM}/`, { ip: "203.0.113.1" })).status).toBe(429);
  });

  it("counts a sign-up that carries an invitation token on the invitation budget too", async () => {
    const { app } = build({
      ...TRUST,
      RATE_LIMIT_INVITATION: "2/1m",
      RATE_LIMIT_SIGNUP: "100/1m",
    });
    const headers = { "x-invitation-token": "abc.def" };
    expect(await statuses(2, () => call(app, "POST", SIGN_UP, { ip: "203.0.113.1", headers }))).toEqual([200, 200]);
    expect((await call(app, "POST", SIGN_UP, { ip: "203.0.113.1", headers })).status).toBe(429);
    expect((await call(app, "POST", SIGN_UP, { ip: "203.0.113.1" })).status).toBe(200);
    expect((await call(app, "POST", REDEEM, { ip: "203.0.113.1" })).status).toBe(429);
  });

  it("does not spend the sign-up budget on a request the invitation budget refused", async () => {
    const { app } = build({
      ...TRUST,
      RATE_LIMIT_INVITATION: "1/1m",
      RATE_LIMIT_SIGNUP: "2/1m",
    });
    const headers = { "x-invitation-token": "abc.def" };
    await call(app, "POST", SIGN_UP, { ip: "203.0.113.1", headers });
    for (let i = 0; i < 5; i += 1) await call(app, "POST", SIGN_UP, { ip: "203.0.113.1", headers });
    expect((await call(app, "POST", SIGN_UP, { ip: "203.0.113.1" })).status).toBe(200);
  });

  it("answers the same way whatever the request body holds", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_AUTH: "1/1m" });
    const send = (body: unknown) =>
      app.request(
        SIGN_IN,
        {
          method: "POST",
          headers: { "x-forwarded-for": "203.0.113.1", "content-type": "application/json" },
          body: JSON.stringify(body),
        },
        { incoming: { socket: { remoteAddress: "10.0.0.1" } } },
      );
    await send({ email: "exists@example.com", password: "right" });
    const known = await send({ email: "exists@example.com", password: "wrong" });
    const unknown = await send({ email: "nobody@example.com", password: "wrong" });
    expect(known.status).toBe(429);
    expect(unknown.status).toBe(429);
    expect(await known.text()).toBe(await unknown.text());
    expect(known.headers.get("retry-after")).toBe(unknown.headers.get("retry-after"));
  });

  it("never limits reads, health, preflights or the other routes", async () => {
    const { app } = build({
      ...TRUST,
      RATE_LIMIT_AUTH: "1/1m",
      RATE_LIMIT_SIGNUP: "1/1m",
      RATE_LIMIT_INVITATION: "1/1m",
    });
    const probes: Array<[string, string]> = [
      ["GET", "/health"],
      ["GET", "/api/auth/get-session"],
      ["HEAD", "/api/auth/get-session"],
      ["OPTIONS", SIGN_IN],
      ["GET", REDEEM],
      ["GET", "/v1/venues"],
      ["GET", "/v1/venues/v1/availability?date=2026-01-01&partySize=2"],
      ["POST", "/v1/venues/v1/reservations"],
      ["DELETE", "/v1/venues/v1/webhooks/w1"],
    ];
    for (const [method, path] of probes) {
      const out = await statuses(40, () => call(app, method, path, { ip: "203.0.113.1" }));
      expect(new Set(out), `${method} ${path}`).not.toContain(429);
    }
  });

  it("limits the other reads under /api/auth on their own budget, and never the session read", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_AUTH_READ: "2/1m", RATE_LIMIT_AUTH: "1/1m" });
    const paths = ["/api/auth/verify-email?token=x", "/api/auth//error/", "/api/auth/callback/google"];
    expect(await statuses(3, (i) => call(app, i === 1 ? "HEAD" : "GET", paths[i]!, { ip: "203.0.113.45" }))).toEqual([200, 200, 429]);
    expect(new Set(await statuses(5, () => call(app, "GET", "/api/auth/get-session", { ip: "203.0.113.45" })))).toEqual(new Set([200]));
    expect((await call(app, "POST", SIGN_IN, { ip: "203.0.113.45" })).status).toBe(200);
    expect((await call(app, "GET", paths[0]!, { ip: "203.0.113.46" })).status).toBe(200);
  });

  it("limits venue creation on its own budget, however the path is written", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_VENUE_CREATION: "2/1m", RATE_LIMIT_AUTH: "1/1m" });
    expect(await statuses(3, () => call(app, "POST", "/v1/venues", { ip: "203.0.113.50" }))).toEqual([200, 200, 429]);
    expect((await call(app, "POST", "/v1//venues/", { ip: "203.0.113.50" })).status).toBe(429);
    expect((await call(app, "POST", SIGN_IN, { ip: "203.0.113.50" })).status).toBe(200);
    expect((await call(app, "POST", "/v1/venues", { ip: "203.0.113.51" })).status).toBe(200);
    const res = await call(app, "POST", "/v1/venues", { ip: "203.0.113.50" });
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await res.json()).code).toBe("rate_limited");
  });

  it("does not limit reads of venues or other venue routes", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_VENUE_CREATION: "1/1m" });
    for (const [method, path] of [
      ["GET", "/v1/venues"],
      ["POST", "/v1/venues/v1/reservations"],
      ["POST", "/v1/venues/v1/invitations"],
    ] as const) {
      const out = await statuses(5, () => call(app, method, path, { ip: "203.0.113.60" }));
      expect(new Set(out), `${method} ${path}`).toEqual(new Set([200]));
    }
  });

  it("reads RATE_LIMIT_VENUE_CREATION and rejects a bad value", () => {
    const config = rateLimitConfigFromEnv({ RATE_LIMIT_VENUE_CREATION: "3/2h" });
    expect(config.rules.venue_creation).toEqual({ max: 3, windowMs: 2 * 3_600_000 });
    expect(() => rateLimitConfigFromEnv({ RATE_LIMIT_VENUE_CREATION: "0/1h" })).toThrow(/RATE_LIMIT_VENUE_CREATION/);
  });

  describe("with MCP_REMOTE=experimental (ADR-0014)", () => {
    const OAUTH = { ...TRUST, MCP_REMOTE: "experimental", BETTER_AUTH_SECRET: "s".repeat(32) };
    const AUTHORIZE = "/api/auth/oauth2/authorize?response_type=code&client_id=https://agent.example/c";
    const TOKEN = "/api/auth/oauth2/token";

    it("limits the authorization page per address at the default 30 per 15 minutes", async () => {
      const { app } = build(OAUTH);
      const out = await statuses(31, () => call(app, "GET", AUTHORIZE, { ip: "203.0.113.70" }));
      expect(out.slice(0, 30)).toEqual(Array(30).fill(200));
      expect(out[30]).toBe(429);
      expect((await call(app, "GET", AUTHORIZE, { ip: "203.0.113.71" })).status).toBe(200);
    });

    it("keeps token requests off the sign-in budget: 31 of them leave sign-in open, the 61st is refused", async () => {
      const { app } = build(OAUTH);
      const ip = "203.0.113.72";
      expect(new Set(await statuses(31, () => call(app, "POST", TOKEN, { ip })))).toEqual(new Set([200]));
      expect((await call(app, "POST", SIGN_IN, { ip })).status).toBe(200);
      expect(new Set(await statuses(29, () => call(app, "POST", TOKEN, { ip })))).toEqual(new Set([200]));
      expect((await call(app, "POST", TOKEN, { ip })).status).toBe(429);
      expect((await call(app, "POST", SIGN_IN, { ip })).status).toBe(200);
    });

    it("counts the OAuth paths as before while MCP_REMOTE is off", async () => {
      const { app } = build({ ...TRUST, RATE_LIMIT_AUTH: "2/1m" });
      const ip = "203.0.113.73";
      expect(new Set(await statuses(40, () => call(app, "GET", AUTHORIZE, { ip })))).toEqual(new Set([200]));
      expect(await statuses(3, () => call(app, "POST", TOKEN, { ip }))).toEqual([200, 200, 429]);
    });

    it("reads RATE_LIMIT_OAUTH_AUTHORIZE and RATE_LIMIT_OAUTH_TOKEN", () => {
      const config = rateLimitConfigFromEnv({ RATE_LIMIT_OAUTH_AUTHORIZE: "5/1m", RATE_LIMIT_OAUTH_TOKEN: "7/1h" });
      expect(config.rules.oauth_authorize).toEqual({ max: 5, windowMs: 60_000 });
      expect(config.rules.oauth_token).toEqual({ max: 7, windowMs: 3_600_000 });
    });
  });

  it("does nothing when switched off", async () => {
    const { app, limiter } = build({ ...TRUST, RATE_LIMIT: "off", RATE_LIMIT_AUTH: "1/1m" });
    const out = await statuses(20, () => call(app, "POST", SIGN_IN, { ip: "203.0.113.1" }));
    expect(new Set(out)).toEqual(new Set([200]));
    expect(limiter.size()).toBe(0);
  });
});

describe("public routes (C52)", () => {
  const KEY_A = "pk_AAAAAAAAAAAAAAAAAAAAAA";
  const KEY_B = "pk_BBBBBBBBBBBBBBBBBBBBBB";
  const CREATE_A = `/v1/public/${KEY_A}/reservations`;

  it("limits every GET under /v1/public by address with public_read", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_PUBLIC_READ: "2/1m" });
    const paths = [`/v1/public/${KEY_A}`, `/v1/public/${KEY_A}/availability?date=2030-06-01&partySize=2`, `/v1/public//${KEY_B}/`];
    const out = await statuses(3, (i) => call(app, "GET", paths[i]!, { ip: "203.0.113.70" }));
    expect(out).toEqual([200, 200, 429]);
    expect((await call(app, "GET", `/v1/public/${KEY_A}`, { ip: "203.0.113.71" })).status).toBe(200);
  });

  it("limits public creates and resends by address with public_booking", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_PUBLIC_BOOKING: "2/1h" });
    const paths = [CREATE_A, `/v1/public/${KEY_B}/self-service/resend`, `${CREATE_A}/`];
    const out = await statuses(3, (i) => call(app, "POST", paths[i]!, { ip: "203.0.113.72" }));
    expect(out).toEqual([200, 200, 429]);
  });

  it("limits resends per booking key across addresses with public_resend, and leaves public_venue alone", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_PUBLIC_RESEND: "2/1h", RATE_LIMIT_PUBLIC_VENUE: "2/1h" });
    const resend = `/v1/public/${KEY_A}/self-service/resend`;
    const out = await statuses(3, (i) => call(app, "POST", resend, { ip: `203.0.113.${100 + i}` }));
    expect(out).toEqual([200, 200, 429]);
    expect((await call(app, "POST", CREATE_A, { ip: "203.0.113.110" })).status).toBe(200);
    expect((await call(app, "POST", `/v1/public/${KEY_B}/self-service/resend`, { ip: "203.0.113.111" })).status).toBe(200);
  });

  it("limits public creates per booking key across addresses with public_venue, and nothing else", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_PUBLIC_VENUE: "3/1h" });
    const out = await statuses(4, (i) => call(app, "POST", CREATE_A, { ip: `203.0.113.${80 + i}` }));
    expect(out).toEqual([200, 200, 200, 429]);
    expect((await call(app, "POST", `/v1/public/${KEY_B}/reservations`, { ip: "203.0.113.90" })).status).toBe(200);
    expect((await call(app, "GET", `/v1/public/${KEY_A}`, { ip: "203.0.113.91" })).status).toBe(200);
    expect((await call(app, "POST", "/v1/venues/v1/reservations", { ip: "203.0.113.92" })).status).toBe(200);
  });

  it("keeps a spent venue budget however many new addresses read the public routes", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_PUBLIC_VENUE: "3/1h" }, { maxKeys: 10 });
    expect(await statuses(3, (i) => call(app, "POST", CREATE_A, { ip: `198.51.100.${i}` }))).toEqual([200, 200, 200]);
    for (let i = 0; i < 11; i += 1) {
      await call(app, "GET", `/v1/public/${KEY_B}`, { ip: `203.0.113.${i}` });
      await call(app, "GET", `/v1/public/${KEY_B}`, { ip: `2001:db8:${i}:1::1` });
    }
    expect((await call(app, "POST", CREATE_A, { ip: "198.51.100.200" })).status).toBe(429);
  });

  it("charges the venue budget only for a create that reaches the booking, and the address budget for every one", async () => {
    const { app, limiter } = build(
      { ...TRUST, RATE_LIMIT_PUBLIC_VENUE: "2/1h", RATE_LIMIT_PUBLIC_BOOKING: "2/1h" },
    );
    const junk = { headers: { "x-test-status": "400" } };
    const unknown = { headers: { "x-test-status": "404" } };
    for (let i = 0; i < 5; i += 1) {
      expect((await call(app, "POST", CREATE_A, { ip: `198.51.100.${i}`, ...junk })).status).toBe(400);
      expect((await call(app, "POST", `/v1/public/pk_x${i}/reservations`, { ip: `198.51.100.${i}`, ...unknown })).status).toBe(404);
    }
    expect((await call(app, "POST", CREATE_A, { ip: "198.51.100.1" })).status).toBe(429);
    expect(limiter.size()).toBe(5);
    expect(await statuses(3, (i) => call(app, "POST", CREATE_A, { ip: `203.0.113.${i}` }))).toEqual([200, 200, 429]);
  });

  it("counts a request that matches two rules on both, and charges neither when one is spent", async () => {
    const { app, limiter } = build({ ...TRUST, RATE_LIMIT_PUBLIC_BOOKING: "1/1h", RATE_LIMIT_PUBLIC_VENUE: "5/1h" });
    expect((await call(app, "POST", CREATE_A, { ip: "203.0.113.93" })).status).toBe(200);
    expect(limiter.size()).toBe(2);
    expect((await call(app, "POST", CREATE_A, { ip: "203.0.113.93" })).status).toBe(429);
    const others = await statuses(4, (i) => call(app, "POST", CREATE_A, { ip: `203.0.113.${94 + i}` }));
    expect(others).toEqual([200, 200, 200, 200]);
    expect((await call(app, "POST", CREATE_A, { ip: "203.0.113.99" })).status).toBe(429);
  });

  it("limits the self-service routes with self_service, and reads also with public_read", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_PUBLIC_SELF_SERVICE: "2/1m", RATE_LIMIT_PUBLIC_READ: "1/1m" });
    expect((await call(app, "GET", "/v1/public/self-service", { ip: "203.0.113.100" })).status).toBe(200);
    expect((await call(app, "GET", "/v1/public/self-service", { ip: "203.0.113.100" })).status).toBe(429);
    expect((await call(app, "POST", "/v1/public/self-service/cancel", { ip: "203.0.113.100" })).status).toBe(200);
    expect((await call(app, "POST", "/v1/public/self-service/modify", { ip: "203.0.113.100" })).status).toBe(429);
  });

  it("shares the create's public_booking budget with the waitlist join, and its public_venue budget (C52)", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_PUBLIC_BOOKING: "2/1h" });
    const JOIN_A = `/v1/public/${KEY_A}/waitlist`;
    expect(await statuses(3, (i) => call(app, "POST", [CREATE_A, JOIN_A, JOIN_A][i]!, { ip: "203.0.113.120" }))).toEqual([200, 200, 429]);
    const venue = build({ ...TRUST, RATE_LIMIT_PUBLIC_VENUE: "2/1h" }).app;
    const out = await statuses(3, (i) => call(venue, "POST", [JOIN_A, CREATE_A, `${JOIN_A}/`][i]!, { ip: `203.0.113.${121 + i}` }));
    expect(out).toEqual([200, 200, 429]);
    expect(rulesFor("POST", JOIN_A, false)).toEqual(["public_booking", "public_venue"]);
  });

  it("gives back a join's public_venue charge on 400 and 404 and keeps it on 409 (C52)", async () => {
    const { app } = build({ ...TRUST, RATE_LIMIT_PUBLIC_VENUE: "1/1h" });
    const JOIN_A = `/v1/public/${KEY_A}/waitlist`;
    for (const [i, status] of ["400", "404", "400"].entries()) {
      expect((await call(app, "POST", JOIN_A, { ip: `198.51.100.${20 + i}`, headers: { "x-test-status": status } })).status).toBe(Number(status));
    }
    expect((await call(app, "POST", JOIN_A, { ip: "198.51.100.30", headers: { "x-test-status": "409" } })).status).toBe(409);
    expect((await call(app, "POST", JOIN_A, { ip: "198.51.100.31" })).status).toBe(429);
  });

  it("limits the waitlist entry read and leave with self_service, and the read also with public_read (C52)", async () => {
    expect(rulesFor("GET", "/v1/public/waitlist-entry", false)).toEqual(["public_read", "self_service"]);
    expect(rulesFor("POST", "/v1/public/waitlist-entry/leave/", false)).toEqual(["self_service"]);
    const { app } = build({ ...TRUST, RATE_LIMIT_PUBLIC_SELF_SERVICE: "2/1m", RATE_LIMIT_PUBLIC_READ: "5/1m" });
    expect((await call(app, "GET", "/v1/public/waitlist-entry", { ip: "203.0.113.130" })).status).toBe(200);
    expect((await call(app, "POST", "/v1/public/self-service/cancel", { ip: "203.0.113.130" })).status).toBe(200);
    expect((await call(app, "POST", "/v1/public/waitlist-entry/leave", { ip: "203.0.113.130" })).status).toBe(429);
  });

  it("limits the public logo per address with logo_read only, never public_read (C120)", async () => {
    const LOGO = `/w/logo/${"A".repeat(22)}/${"0".repeat(64)}.png`;
    expect(rulesFor("GET", LOGO, false)).toEqual(["logo_read"]);
    expect(rulesFor("HEAD", LOGO, false)).toEqual(["logo_read"]);
    expect(rulesFor("POST", LOGO, false)).toEqual([]);
    const { app } = build({ ...TRUST, RATE_LIMIT_LOGO_READ: "2/1m", RATE_LIMIT_PUBLIC_READ: "1/1m" });
    expect(await statuses(3, () => call(app, "GET", LOGO, { ip: "203.0.113.140" }))).toEqual([200, 200, 429]);
    expect((await call(app, "GET", LOGO, { ip: "203.0.113.141" })).status).toBe(200);
    expect((await call(app, "GET", "/v1/public/x", { ip: "203.0.113.140" })).status).toBe(200);
  });

  it("leaves the JSON-LD route, the widget page and staff routes to their own rules", async () => {
    const { app } = build({
      ...TRUST,
      RATE_LIMIT_PUBLIC_READ: "1/1m",
      RATE_LIMIT_PUBLIC_BOOKING: "1/1m",
      RATE_LIMIT_PUBLIC_VENUE: "1/1m",
      RATE_LIMIT_PUBLIC_SELF_SERVICE: "1/1m",
    });
    for (const [method, path] of [
      ["GET", "/v1/venues/v1/public.jsonld"],
      ["GET", `/w/${KEY_A}`],
      ["GET", "/v1/venues/v1/availability"],
      ["POST", "/v1/venues/v1/reservations"],
    ] as const) {
      const out = await statuses(3, () => call(app, method, path, { ip: "203.0.113.110" }));
      expect(new Set(out), `${method} ${path}`).toEqual(new Set([200]));
    }
  });

  it("reads the four RATE_LIMIT_PUBLIC_* settings and rejects a bad value at startup", () => {
    const config = rateLimitConfigFromEnv({
      RATE_LIMIT_PUBLIC_READ: "5/1m",
      RATE_LIMIT_PUBLIC_BOOKING: "6/2h",
      RATE_LIMIT_PUBLIC_VENUE: "7/3h",
      RATE_LIMIT_PUBLIC_SELF_SERVICE: "8/4m",
    });
    expect(config.rules.public_read).toEqual({ max: 5, windowMs: 60_000 });
    expect(config.rules.public_booking).toEqual({ max: 6, windowMs: 2 * 3_600_000 });
    expect(config.rules.public_venue).toEqual({ max: 7, windowMs: 3 * 3_600_000 });
    expect(config.rules.self_service).toEqual({ max: 8, windowMs: 4 * 60_000 });
    for (const name of ["RATE_LIMIT_PUBLIC_READ", "RATE_LIMIT_PUBLIC_BOOKING", "RATE_LIMIT_PUBLIC_VENUE", "RATE_LIMIT_PUBLIC_SELF_SERVICE"]) {
      expect(() => rateLimitConfigFromEnv({ [name]: "lots" })).toThrow(new RegExp(name));
    }
  });
});
