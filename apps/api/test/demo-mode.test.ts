import { inspect } from "node:util";
import { and, count, DrizzleQueryError, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.PUBLIC_CHALLENGE_SECRET = "test-secret-for-the-public-form-challenge";
  process.env.PUBLIC_POW_DIFFICULTY = "4";
  // The operator's own sender. A sandbox always mails with it (audit F12).
  process.env.RESEND_API_KEY = "re_operator";
  process.env.RESEND_FROM_EMAIL = "operator@opencovers.test";
});

// The app sends the booking mails after it answers, with nobody awaiting them. A test waits for the sends themselves:
// polling for their rows gave up after a second on a loaded machine, and the send then outlived the test.
const sends = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock("../src/lib/notifications", async (original) => {
  const actual = await original<typeof import("../src/lib/notifications")>();
  return {
    ...actual,
    notifyReservation: (...args: Parameters<typeof actual.notifyReservation>) => {
      const send = actual.notifyReservation(...args);
      sends.push(send);
      return send;
    },
  };
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import {
  demoSandboxes,
  guests,
  reservations,
  sentEmails,
  services,
  tables,
  user,
  venueMemberships,
  verification,
  venues,
  webhookEndpoints,
} from "../src/db/schema";
import { createAuth, requireVerifiedGoogleEmail } from "../src/lib/auth";
import { cleanupExpiredSandboxes } from "../src/demo/cleanup";
import { isDisposableEmail } from "../src/demo/disposable";
import {
  CHALLENGE_HEADER,
  CHALLENGE_MAX_AGE_MS,
  SOLUTION_HEADER,
  createMagicLinkChallenges,
  magicLinkChallenges,
} from "../src/demo/magic-link-challenge";
import { provisionSandbox } from "../src/demo/provision";
import { purgeVenue, VENUE_TABLES_IN_DELETE_ORDER } from "../src/demo/purge";
import { demoSettings } from "../src/demo/settings";
import { DEMO_TEMPLATE, nightAhead } from "../src/demo/template";
import { LOCALE_CODES, LOCALES } from "../src/lib/online-booking";
import { notifyReservation } from "../src/lib/notifications";
import {
  challengeConfigFromEnv,
  createChallengeVerifier,
  issueChallenge,
  solve,
  solves,
  type FormChallenge,
} from "../src/lib/public-challenge";
import { createRateLimiter, DEFAULT_RULES, rateLimitConfigFromEnv, rulesFor } from "../src/lib/rate-limit";
import { createReservation } from "../src/lib/reservations";
import { addDays, nightOf, toTimestamp, localDateTime } from "../src/lib/time";
import { setConfig } from "../src/lib/venue";

const DEMO_ENV = { DEMO_MODE: "1" };
const sent: { to: string; text: string }[] = [];
const capture = async (to: string, _subject: string, text: string) => {
  sent.push({ to, text });
};
const demoAuth = createAuth(demoSettings(DEMO_ENV), { sendMail: capture });
const challengeConfig = challengeConfigFromEnv();

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  sent.length = 0;
  vi.stubEnv("DEMO_MODE", "1");
  // No test mails anyone: a stray send would otherwise reach the network.
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
  await db.execute(
    sql`TRUNCATE TABLE demo_sandbox, account, session, verification, "user", venue_memberships, sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guests, guest_audit, self_service_links, grants, api_keys, services, tables, floor_items, webhook_endpoints, venue_online_booking, venues RESTART IDENTITY CASCADE`,
  );
});

afterEach(async () => {
  // Before the stubs go: a send still in flight would reach the real fetch.
  await Promise.all(sends.splice(0));
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

let n = 0;
const freshEmail = () => `visitor-${++n}-${Math.random().toString(36).slice(2, 8)}@example.com`;

/** The headers a sign-in form sends: a fresh challenge for the address, solved, plus any extra headers. */
function solvedHeaders(email: string, extra: Record<string, string> = {}): Headers {
  const { challenge } = magicLinkChallenges().issue(email);
  return new Headers({
    [CHALLENGE_HEADER]: JSON.stringify(challenge),
    [SOLUTION_HEADER]: solve(challenge),
    ...extra,
  });
}

/** Asks for a magic link with a solved challenge. */
const requestLink = (email: string, extra: Record<string, string> = {}) =>
  demoAuth.api.signInMagicLink({ body: { email }, headers: solvedHeaders(email, extra) });

/** Signs in with a magic link the way a visitor does: ask for it, then open it. Returns the account and its cookie. */
async function signInWithMagicLink(email: string, headers: Record<string, string> = {}) {
  await requestLink(email, headers);
  const mail = sent.filter((m) => m.to === email).pop()!;
  const token = new URL(mail.text.match(/https?:\/\/\S+/)![0]).searchParams.get("token")!;
  const res = await demoAuth.api.magicLinkVerify({ query: { token }, headers: new Headers(), asResponse: true });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const [account] = await db.select().from(user).where(eq(user.email, email));
  return { account: account!, cookie };
}

async function sandboxOf(email: string) {
  const [row] = await db
    .select({ venueId: demoSandboxes.venueId, userId: demoSandboxes.userId })
    .from(demoSandboxes)
    .innerJoin(user, eq(user.id, demoSandboxes.userId))
    .where(eq(user.email, email));
  return row;
}

const json = (cookie: string, init: RequestInit = {}) => ({
  ...init,
  headers: { cookie, origin: "http://localhost:5173", "content-type": "application/json", ...(init.headers ?? {}) },
});

describe("demo settings", () => {
  it("is off by default and accepts 0 and 1", () => {
    expect(demoSettings({}).enabled).toBe(false);
    expect(demoSettings({ DEMO_MODE: "" }).enabled).toBe(false);
    expect(demoSettings({ DEMO_MODE: "0" }).enabled).toBe(false);
    expect(demoSettings({ DEMO_MODE: "1" }).enabled).toBe(true);
  });

  it("stops at startup on a value that is not 1 or 0, instead of falling back to off", () => {
    expect(() => demoSettings({ DEMO_MODE: "true" })).toThrow(/DEMO_MODE must be 1 or 0/);
  });

  it("enables Google only when both variables are set", () => {
    expect(demoSettings({ DEMO_MODE: "1" }).google).toBeNull();
    expect(demoSettings({ DEMO_MODE: "1", GOOGLE_CLIENT_ID: "a", GOOGLE_CLIENT_SECRET: "b" }).google).toEqual({
      clientId: "a",
      clientSecret: "b",
    });
    expect(() => demoSettings({ DEMO_MODE: "1", GOOGLE_CLIENT_ID: "a" })).toThrow(/set together/);
  });

  it("needs Resend in production", () => {
    expect(() => demoSettings({ DEMO_MODE: "1", NODE_ENV: "production" })).toThrow(/RESEND_API_KEY/);
    expect(
      demoSettings({ DEMO_MODE: "1", NODE_ENV: "production", RESEND_API_KEY: "k", RESEND_FROM_EMAIL: "a@b.c" }).enabled,
    ).toBe(true);
  });
});

describe("languages in the demo", () => {
  it("offers all seven languages, like a self-hosted install (ADR-0022, amendment of 2026-12-06)", async () => {
    expect(LOCALE_CODES).toEqual(LOCALES);
    const email = freshEmail();
    const { cookie } = await signInWithMagicLink(email);
    const sandbox = await sandboxOf(email);
    const put = (locale: string) =>
      app.request(`/v1/venues/${sandbox!.venueId}/online-booking`, json(cookie, { method: "PUT", body: JSON.stringify({ locale }) }));
    for (const locale of LOCALES) expect((await put(locale)).status).toBe(200);
    expect((await put("xx")).status).toBe(400);
  });
});

describe("sandbox provisioning", () => {
  it("lets the visitor in when the build fails, and logs the failure without the values of the query", async () => {
    const email = freshEmail();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = new DrizzleQueryError("insert into guests", [email], new Error("the database is gone"));
    const build = vi.spyOn(db, "transaction").mockRejectedValue(failed);
    const { account, cookie } = await signInWithMagicLink(email).finally(() => build.mockRestore());
    const lines = logged.mock.calls.filter(([what]) => what === "demo sandbox provisioning failed");
    logged.mockRestore();

    expect(account.email).toBe(email);
    expect(cookie).toContain("session_token");
    expect(await sandboxOf(email)).toBeUndefined();
    expect(lines).toHaveLength(1);
    expect(inspect(lines, { depth: 10 })).toContain("the database is gone");
    expect(inspect(lines, { depth: 10 })).not.toContain(email);
  });

  it("holds one guest twice, under two addresses, so the Guests screen has a merge to show", async () => {
    const email = freshEmail();
    const { cookie } = await signInWithMagicLink(email);
    const venueId = (await sandboxOf(email))!.venueId;
    const read = async <T>(path: string) => {
      const res = await app.request(`/v1/venues/${venueId}${path}`, json(cookie));
      expect(res.status).toBe(200);
      return (await res.json()) as T;
    };

    const { name, local } = DEMO_TEMPLATE.duplicateGuest;
    const original = DEMO_TEMPLATE.guests.find((g) => g.name === name)!;
    const { guests: twins } = await read<{ guests: { id: string; email: string }[] }>(`/guests?name=${encodeURIComponent(name)}`);
    expect(twins.map((g) => g.email).sort()).toEqual([`${original.local}@example.com`, `${local}@example.com`].sort());

    const startOf = async (address: string) => {
      const guest = twins.find((g) => g.email === address)!;
      return (await read<{ visitCount: number; firstVisitAt: string }>(`/guests/${guest.id}`));
    };
    const first = await startOf(`${original.local}@example.com`);
    const second = await startOf(`${local}@example.com`);
    expect([first.visitCount, second.visitCount]).toEqual([1, 1]);
    expect(new Date(second.firstVisitAt).getTime()).toBeGreaterThan(new Date(first.firstVisitAt).getTime());
  });

  it("builds every piece of the demo restaurant, and the diner side works", async () => {
    const email = freshEmail();
    const { account, cookie } = await signInWithMagicLink(email);
    const sandbox = await sandboxOf(email);
    expect(sandbox).toBeDefined();
    const venueId = sandbox!.venueId;

    // The visitor is a real admin of a real venue.
    const [membership] = await db.select().from(venueMemberships).where(eq(venueMemberships.userId, account.id));
    expect(membership).toMatchObject({ venueId, role: "admin" });
    const [venue] = await db.select().from(venues).where(eq(venues.id, venueId));
    expect(venue).toMatchObject({ name: DEMO_TEMPLATE.venue.name, publicProfileEnabled: true, noticeAddress: email });
    // ADR-0045: the demo shows the blocking period too, from the template's config.
    expect(venue!.blockingYears).toBe(DEMO_TEMPLATE.config.blockingYears);
    expect(DEMO_TEMPLATE.config.blockingYears).toBe(3);
    const config = await (await app.request(`/v1/venues/${venueId}/config`, json(cookie))).json();
    expect(config).toMatchObject({ blockingYears: 3, capabilities: { acceptsBlockingYears: true } });

    expect((await db.select().from(services).where(eq(services.venueId, venueId))).length).toBe(DEMO_TEMPLATE.services.length);
    const built = await db.select().from(tables).where(eq(tables.venueId, venueId));
    expect(built.length).toBe(DEMO_TEMPLATE.tables.length);
    // Three zones, no two of them sharing a stretch of the plan, and all three offered to a guest.
    const areas = ["Bodega", "Sala", "Terraza"].map((zone) => {
      const mine = built.filter((t) => t.zone === zone);
      const xs = mine.map((t) => t.posX);
      const ys = mine.map((t) => t.posY);
      return { n: mine.length, left: Math.min(...xs), right: Math.max(...xs) + 80, top: Math.min(...ys), bottom: Math.max(...ys) + 80 };
    });
    expect(areas.reduce((sum, a) => sum + a.n, 0)).toBe(built.length);
    for (const [i, a] of areas.entries()) {
      expect(a.n).toBeGreaterThan(1);
      for (const b of areas.slice(i + 1)) {
        expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top).toBe(true);
      }
    }

    // Every screen has data: agenda for tomorrow, floor plan, waitlist, team.
    const tomorrow = nightAhead(DEMO_TEMPLATE, 1);
    const agenda = await app.request(`/v1/venues/${venueId}/agenda?date=${tomorrow}`, json(cookie));
    expect(agenda.status).toBe(200);
    expect(((await agenda.json()) as { reservations: unknown[] }).reservations.length).toBeGreaterThan(0);
    const floor = await app.request(`/v1/venues/${venueId}/floor-items`, json(cookie));
    expect(((await floor.json()) as { items: unknown[] }).items.length).toBe(DEMO_TEMPLATE.floorItems.length);

    // The full service: at its time, no party size from 1 to 8 finds a table, and the day before it is not blocked.
    for (const partySize of [1, 2, 4, 8]) {
      const res = await app.request(`/v1/venues/${venueId}/availability?date=${tomorrow}&partySize=${partySize}`, json(cookie));
      const { availability } = (await res.json()) as { availability: Record<string, { time: string; available: boolean }[]> };
      const slot = availability["Cenas"]!.find((s) => s.time === DEMO_TEMPLATE.fullService.time);
      expect(slot, `party of ${partySize}`).toMatchObject({ available: false });
      expect(availability["Cenas"]!.some((s) => s.available)).toBe(true);
    }
    const waitlist = await app.request(`/v1/venues/${venueId}/waitlist`, json(cookie));
    expect(((await waitlist.json()) as { entries: unknown[] }).entries.length).toBe(DEMO_TEMPLATE.waitlist.length);
    const invitations = await app.request(`/v1/venues/${venueId}/invitations`, json(cookie));
    expect(((await invitations.json()) as { invitations: unknown[] }).invitations.length).toBe(1);

    // Every invented guest is on example.com.
    const rows = await db.select({ contact: reservations.guestContact }).from(reservations).where(eq(reservations.venueId, venueId));
    expect(rows.length).toBeGreaterThan(10);
    expect(rows.every((r) => r.contact === "" || r.contact.endsWith("@example.com"))).toBe(true);

    // Online booking is on and its key opens the widget.
    const settings = await app.request(`/v1/venues/${venueId}/online-booking`, json(cookie));
    const { bookingKey, enabled } = (await settings.json()) as { bookingKey: string; enabled: boolean };
    expect(enabled).toBe(true);
    expect(bookingKey).toBeTruthy();
    const widget = await app.request(`/v1/public/${bookingKey}`);
    expect(widget.status).toBe(200);
    expect(((await widget.clone().json()) as { zones: string[] }).zones).toEqual(DEMO_TEMPLATE.onlineBooking.publicZones);
    // The sample restaurant publishes no phone number, in the stored profile or on the public page.
    expect(DEMO_TEMPLATE.publicProfile).not.toHaveProperty("phone");
    expect(venue.publicPhone).toBeNull();
    expect(JSON.stringify(await widget.clone().json())).not.toMatch(/910 ?555/);

    // The visitor books as a diner. The booking shows up on the restaurant side with its origin.
    const challenge = issueChallenge(challengeConfig, bookingKey, Date.now() - 10_000);
    const book = await app.request(`/v1/public/${bookingKey}/reservations`, {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        date: nightAhead(DEMO_TEMPLATE, 3),
        time: "21:15",
        partySize: 2,
        guest: { name: "Visitante", contact: email },
        challenge,
        solution: solve(challenge),
      }),
    });
    expect(book.status).toBe(200);
    const feed = await app.request(`/v1/venues/${venueId}/events`, json(cookie));
    const { events } = (await feed.json()) as { events: { type: string; reservationId: string }[] };
    const booked = (await db.select().from(reservations).where(and(eq(reservations.venueId, venueId), eq(reservations.bookedVia, "widget"))))[0];
    expect(booked).toBeDefined();
    expect(events.some((e) => e.reservationId === booked!.id)).toBe(true);
    const detail = await app.request(`/v1/venues/${venueId}/reservations/${booked!.id}`, json(cookie));
    expect(((await detail.json()) as { bookedVia: string }).bookedVia).toBe("widget");

    await Promise.all(sends);
    const mails = await db.select({ kind: sentEmails.kind }).from(sentEmails).where(eq(sentEmails.reservationId, booked!.id));
    expect(mails.map((m) => m.kind).sort()).toEqual(["confirmation", "notice"]);
  });

  // The agenda's notice searches the nights before the one running, so after midnight "yesterday" is still tonight.
  it.each(["00:30", "04:59", "05:00", "12:00", "23:30"])(
    "leaves a booked and a seated booking on an earlier night when built at %s",
    async (clock) => {
      const { timezone } = DEMO_TEMPLATE.venue;
      const { account, cookie } = await signInWithMagicLink(freshEmail());
      await purgeVenue(db, (await sandboxOf(account.email))!.venueId);
      const now = toTimestamp(localDateTime(new Date(), timezone).date, clock, timezone);
      // The whole build reads one clock, the walk-in included, whatever time the tests run at.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(now);
      sent.length = 0;
      const mailed = vi.fn(async () => new Response("{}", { status: 200 }));
      vi.stubGlobal("fetch", mailed);

      const { venueId } = await provisionSandbox(db, account.id);

      // C115: the sandbox chose `on`, so it sends without a confirmation, and records none.
      const settings = await (await app.request(`/v1/venues/${venueId}/config`, json(cookie))).json();
      expect(settings).toMatchObject({ notificationsChoice: "on", notificationsEnabled: true, emailDefault: { confirmedAt: null } });

      const night = nightOf(now, DEMO_TEMPLATE.config.dayChangeTime, timezone);
      const res = await app.request(
        `/v1/venues/${venueId}/reservations/search?nightStart=${addDays(night, -30)}&nightEnd=${night}&status=booked&status=seated`,
        json(cookie),
      );
      expect(res.status).toBe(200);
      const open = ((await res.json()) as { reservations: { status: string; serviceDate: string; tables: string[] }[] })
        .reservations;
      expect(open.map((r) => r.status).sort()).toEqual(["booked", "booked", "seated"]);
      expect(open.every((r) => r.serviceDate === addDays(night, -1))).toBe(true);
      expect(open.find((r) => r.status === "seated")!.tables.length).toBeGreaterThan(0);

      expect(mailed).not.toHaveBeenCalled();
      expect(sent).toEqual([]);
      expect(await db.select().from(sentEmails)).toEqual([]);
    },
  );

  it("shows the invented allergies and diets with DIETARY=on, with a marked table at the full service", async () => {
    vi.stubEnv("DIETARY", "on");
    const { account, cookie } = await signInWithMagicLink(freshEmail());
    const { venueId } = (await sandboxOf(account.email))!;

    const shown: { night: string; id: string; dietary: unknown }[] = [];
    for (const offset of [0, 1]) {
      const night = nightAhead(DEMO_TEMPLATE, offset);
      const res = await app.request(`/v1/venues/${venueId}/agenda?night=${night}`, json(cookie));
      expect(res.status).toBe(200);
      const { reservations: list } = (await res.json()) as { reservations: { id: string; time: string; dietary?: object }[] };
      shown.push(...list.filter((r) => r.dietary).map((r) => ({ night, id: r.id, dietary: r.dietary })));
    }
    expect(shown.map((s) => s.dietary)).toEqual(
      expect.arrayContaining(DEMO_TEMPLATE.dietary.map((d) => expect.objectContaining({ ...d.value, consented: true }))),
    );
    expect(shown).toHaveLength(DEMO_TEMPLATE.dietary.length);

    const tomorrow = nightAhead(DEMO_TEMPLATE, 1);
    const floor = await app.request(`/v1/venues/${venueId}/floor?night=${tomorrow}&time=${DEMO_TEMPLATE.fullService.time}`, json(cookie));
    const { tables: plan } = (await floor.json()) as { tables: { occupied: boolean; reservationId?: string }[] };
    const marked = shown.filter((s) => s.night === tomorrow).map((s) => s.id);
    expect(plan.filter((t) => t.occupied && marked.includes(t.reservationId ?? ""))).toHaveLength(1);
  });

  it("stores no allergies or diets with DIETARY off, so no hidden-values warning comes up", async () => {
    vi.stubEnv("DIETARY", "off");
    const { account, cookie } = await signInWithMagicLink(freshEmail());
    const { venueId } = (await sandboxOf(account.email))!;

    const rows = await db.select({ dietary: reservations.dietary }).from(reservations).where(eq(reservations.venueId, venueId));
    expect(rows.length).toBeGreaterThan(10);
    expect(rows.filter((r) => r.dietary !== null)).toEqual([]);
    const config = await app.request(`/v1/venues/${venueId}/config`, json(cookie));
    expect(await config.json()).toMatchObject({ dietaryEnabled: false, dietaryValuesHidden: false });
  });

  it("is a no-op the second time: one sandbox per account", async () => {
    const email = freshEmail();
    const { account } = await signInWithMagicLink(email);
    const first = await sandboxOf(email);
    const before = await db.select({ n: count() }).from(reservations).where(eq(reservations.venueId, first!.venueId));

    const again = await provisionSandbox(db, account.id);
    expect(again.created).toBe(false);
    expect(again.venueId).toBe(first!.venueId);
    expect(again.bookingKey).toBeTruthy();

    // A second sign-in goes through the same path.
    await signInWithMagicLink(email);
    expect((await db.select().from(demoSandboxes)).length).toBe(1);
    expect((await db.select().from(venues)).length).toBe(1);
    const after = await db.select({ n: count() }).from(reservations).where(eq(reservations.venueId, first!.venueId));
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  it("builds one sandbox when two provisions race", async () => {
    const email = freshEmail();
    const { account } = await signInWithMagicLink(email);
    await purgeVenue(db, (await sandboxOf(email))!.venueId);
    const [a, b] = await Promise.all([provisionSandbox(db, account.id), provisionSandbox(db, account.id)]);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect((await db.select().from(venues)).length).toBe(1);
  });

  it("gives two visitors separate venues", async () => {
    const a = await signInWithMagicLink(freshEmail());
    const b = await signInWithMagicLink(freshEmail());
    const [sa, sb] = [await sandboxOf(a.account.email), await sandboxOf(b.account.email)];
    expect(sa!.venueId).not.toBe(sb!.venueId);
    const other = await app.request(`/v1/venues/${sb!.venueId}/agenda?date=${nightAhead(DEMO_TEMPLATE, 1)}`, json(a.cookie));
    expect(other.status).toBe(404);
  });

  it("refuses a second venue to a demo visitor", async () => {
    const { cookie } = await signInWithMagicLink(freshEmail());
    const res = await app.request("/v1/venues", json(cookie, { method: "POST", body: JSON.stringify({ name: "Otro" }) }));
    expect(res.status).toBe(403);
  });
});

describe("sign-in", () => {
  it("refuses password sign-up in demo mode, and the magic-link route is absent when it is off", async () => {
    await expect(
      demoAuth.api.signUpEmail({ body: { name: "X", email: freshEmail(), password: "password123" } }),
    ).rejects.toThrow();
    expect((await db.select().from(user)).length).toBe(0);

    vi.stubEnv("DEMO_MODE", "");
    const off = await app.request("/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:5173" },
      body: JSON.stringify({ email: freshEmail() }),
    });
    expect(off.status).toBe(404);
  });

  it("refuses a disposable address before sending anything", async () => {
    expect(isDisposableEmail("someone@mailinator.com")).toBe(true);
    expect(isDisposableEmail("someone@sub.Mailinator.com")).toBe(true);
    expect(isDisposableEmail("someone@gmail.com")).toBe(false);
    await expect(
      requestLink("ghost@mailinator.com"),
    ).rejects.toMatchObject({ body: { code: "DISPOSABLE_EMAIL" } });
    expect(sent).toEqual([]);
    expect((await db.select().from(user)).length).toBe(0);
  });

  it("limits a magic link to one per address per minute, per address", async () => {
    const config = { ...rateLimitConfigFromEnv({ RATE_LIMIT: "on" }), rules: DEFAULT_RULES };
    const limited = new Hono();
    limited.use("*", createRateLimiter(config).middleware);
    limited.post("/api/auth/sign-in/magic-link", (c) => c.json({ ok: true }));
    const ask = (email: string, ip = "198.51.100.1") => {
      const body = JSON.stringify({ email });
      return limited.request("/api/auth/sign-in/magic-link", {
        method: "POST",
        headers: { "content-type": "application/json", "content-length": String(body.length), "x-forwarded-for": ip },
        body,
      });
    };
    expect(rulesFor("POST", "/api/auth/sign-in/magic-link", false)).toEqual(["auth", "magic_link", "magic_link_day", "magic_link_ip"]);
    expect((await ask("a@example.com")).status).toBe(200);
    expect((await ask(" A@Example.com ")).status).toBe(429);
    expect((await ask("b@example.com")).status).toBe(200);
  });

  it("requires a verified Google email", () => {
    expect(() => requireVerifiedGoogleEmail({ email_verified: false })).toThrow(/verified/);
    expect(() => requireVerifiedGoogleEmail({})).toThrow();
    expect(requireVerifiedGoogleEmail({ email_verified: true })).toEqual({});
  });

  it("starts Google sign-in without any claim cookie or consent header handling", async () => {
    const google = createAuth(
      demoSettings({ ...DEMO_ENV, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" }),
    );
    const res = await google.handler(
      new Request("http://localhost:3000/api/auth/sign-in/social", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000", "x-demo-consent": "v1", "x-demo-locale": "es" },
        body: JSON.stringify({ provider: "google", callbackURL: "http://localhost:3000/" }),
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().some((c) => c.startsWith("oc_demo_claim="))).toBe(false);
  });
});

describe("magic-link challenge (ADR-0022, decision 8a)", () => {
  const MAGIC = "/api/auth/sign-in/magic-link";
  const CHALLENGE = "/api/demo/magic-link-challenge";

  /** The rate limiter in front of the real demo auth handler and the real challenge route, as `app.ts` composes them. */
  function front(now: () => number = Date.now, rules = DEFAULT_RULES, auth = demoAuth) {
    const config = { ...rateLimitConfigFromEnv({ RATE_LIMIT: "on", TRUST_PROXY: "true" }), rules };
    const host = new Hono();
    host.use("*", createRateLimiter(config, { now }).middleware);
    host.post(CHALLENGE, (c) => app.fetch(c.req.raw));
    host.all("/api/auth/*", (c) => auth.handler(c.req.raw));
    return host;
  }

  const post = (host: Hono, path: string, body: unknown, headers: Record<string, string> = {}, ip = "198.51.100.1") => {
    const raw = JSON.stringify(body);
    return host.request(path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": String(raw.length),
        origin: "http://localhost:5173",
        "x-forwarded-for": ip,
        ...headers,
      },
      body: raw,
    });
  };

  const answerHeaders = (email: string) => Object.fromEntries(solvedHeaders(email).entries());
  const mailsFor = () => sent;

  it("refuses a request with no challenge, with a code the form can act on", async () => {
    const res = await post(front(), MAGIC, { email: freshEmail() });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "CHALLENGE_REQUIRED" });
    expect((await mailsFor()).length).toBe(0);
  });

  it("refuses a challenge without its solution, and a solution without its challenge", async () => {
    const email = freshEmail();
    const { challenge } = magicLinkChallenges().issue(email);
    const host = front();
    const noSolution = await post(host, MAGIC, { email }, { [CHALLENGE_HEADER]: JSON.stringify(challenge) });
    expect(await noSolution.json()).toMatchObject({ code: "CHALLENGE_REQUIRED" });
    const noChallenge = await post(host, MAGIC, { email }, { [SOLUTION_HEADER]: solve(challenge) });
    expect(await noChallenge.json()).toMatchObject({ code: "CHALLENGE_REQUIRED" });
    expect((await mailsFor()).length).toBe(0);
  });

  it("refuses a wrong solution, a malformed challenge and a forged signature", async () => {
    const email = freshEmail();
    const { challenge } = magicLinkChallenges().issue(email);
    const right = solve(challenge);
    let wrong = 0;
    while (solves(challenge.nonce, String(wrong), challenge.difficulty)) wrong += 1;
    const host = front();
    const attempts: Record<string, string>[] = [
      { [CHALLENGE_HEADER]: JSON.stringify(challenge), [SOLUTION_HEADER]: String(wrong) },
      { [CHALLENGE_HEADER]: JSON.stringify(challenge), [SOLUTION_HEADER]: "not-a-number" },
      { [CHALLENGE_HEADER]: "{not json", [SOLUTION_HEADER]: right },
      { [CHALLENGE_HEADER]: JSON.stringify({ ...challenge, signature: "A".repeat(43) }), [SOLUTION_HEADER]: right },
      { [CHALLENGE_HEADER]: JSON.stringify({ ...challenge, difficulty: 0 }), [SOLUTION_HEADER]: "0" },
    ];
    for (const headers of attempts) {
      const res = await post(host, MAGIC, { email }, headers);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "CHALLENGE_INVALID" });
    }
    expect((await mailsFor()).length).toBe(0);
  });

  it("sends exactly one email for a valid challenge and refuses its replay", async () => {
    const email = freshEmail();
    const headers = answerHeaders(email);
    // The address limit is lifted here, so a refused replay is the challenge's doing and not the limiter's.
    const host = front(Date.now, { ...DEFAULT_RULES, magic_link: { max: 100, windowMs: 60_000 } });
    expect((await post(host, MAGIC, { email }, headers)).status).toBe(200);
    expect((await mailsFor()).length).toBe(1);

    // The replay uses another IP, so the rate limit is not what refuses it.
    const replay = await post(host, MAGIC, { email }, headers, "198.51.100.77");
    expect(replay.status).toBe(400);
    expect(await replay.json()).toMatchObject({ code: "CHALLENGE_INVALID" });
    expect((await mailsFor()).length).toBe(1);
  });

  it("refuses a challenge after its five minutes", async () => {
    let now = 1_000_000;
    const clock = createMagicLinkChallenges(challengeConfig, { now: () => now });
    const clocked = createAuth(demoSettings(DEMO_ENV), { sendMail: capture, challenges: () => clock });
    const email = freshEmail();
    const { challenge } = clock.issue(email);
    const headers = { [CHALLENGE_HEADER]: JSON.stringify(challenge), [SOLUTION_HEADER]: solve(challenge) };
    now += CHALLENGE_MAX_AGE_MS + 1;
    const res = await post(front(() => now, DEFAULT_RULES, clocked), MAGIC, { email }, headers);
    expect(await res.json()).toMatchObject({ code: "CHALLENGE_INVALID" });

    // Just inside the window it still works.
    now = 2_000_000;
    const fresh = clock.issue(email).challenge;
    now += CHALLENGE_MAX_AGE_MS;
    const ok = await post(
      front(() => now, DEFAULT_RULES, clocked),
      MAGIC,
      { email },
      { [CHALLENGE_HEADER]: JSON.stringify(fresh), [SOLUTION_HEADER]: solve(fresh) },
    );
    expect(ok.status).toBe(200);
  });

  it("refuses a challenge issued for another address, and treats case as the same address", async () => {
    const mine = freshEmail();
    const theirs = freshEmail();
    const res = await post(front(), MAGIC, { email: theirs }, answerHeaders(mine));
    expect(await res.json()).toMatchObject({ code: "CHALLENGE_INVALID" });
    expect((await mailsFor()).length).toBe(0);
    const spaced = await post(front(), MAGIC, { email: mine.toUpperCase() }, answerHeaders(mine));
    expect(spaced.status).toBe(200);
  });

  it("does not let a booking challenge unlock a link, or a link challenge unlock a booking", async () => {
    const email = freshEmail();
    const booking = issueChallenge(challengeConfig, email.toLowerCase());
    const asBooking = await post(
      front(),
      MAGIC,
      { email },
      { [CHALLENGE_HEADER]: JSON.stringify(booking), [SOLUTION_HEADER]: solve(booking) },
    );
    expect(await asBooking.json()).toMatchObject({ code: "CHALLENGE_INVALID" });
    expect((await mailsFor()).length).toBe(0);

    const link = magicLinkChallenges().issue(email).challenge;
    const bookingVerifier = createChallengeVerifier(challengeConfig, { now: () => Date.parse(link.issuedAt) + 10_000 });
    expect(bookingVerifier.verify(email.toLowerCase(), link, solve(link), "key")).toBe(false);
  });

  it("answers the same for an address with an account and one without", async () => {
    const known = freshEmail();
    await signInWithMagicLink(known);
    const stranger = freshEmail();
    const host = front();
    const a = await post(host, MAGIC, { email: known }, answerHeaders(known), "198.51.100.10");
    const b = await post(host, MAGIC, { email: stranger }, answerHeaders(stranger), "198.51.100.11");
    expect(a.status).toBe(200);
    expect(b.status).toBe(a.status);
    expect(await b.json()).toEqual(await a.json());
  });

  it("does not spend an address's budget on a refused request", async () => {
    const host = front();
    const email = freshEmail();
    for (let i = 0; i < 3; i += 1) expect((await post(host, MAGIC, { email })).status).toBe(400);
    expect((await post(host, MAGIC, { email }, answerHeaders(email))).status).toBe(200);
  });

  it("limits a link to 1 per address per minute and 5 per address per day", async () => {
    let now = Date.now();
    const host = front(() => now);
    const email = freshEmail();
    const ask = (ip: string) => post(host, MAGIC, { email }, answerHeaders(email), ip);

    expect((await ask("203.0.113.1")).status).toBe(200);
    const tooSoon = await ask("203.0.113.2");
    expect(tooSoon.status).toBe(429);
    expect(Number(tooSoon.headers.get("retry-after"))).toBeLessThanOrEqual(60);
    for (let i = 3; i <= 6; i += 1) {
      now += 61_000;
      expect((await ask(`203.0.113.${i}`)).status).toBe(200); // links 2 to 5 of the day
    }
    now += 61_000;
    const sixth = await ask("203.0.113.7");
    expect(sixth.status).toBe(429);
    expect(Number(sixth.headers.get("retry-after"))).toBeGreaterThan(60);
    now += 24 * 3_600_000;
    expect((await ask("203.0.113.8")).status).toBe(200);
  });

  it("limits a link to 10 per IP per hour", async () => {
    let now = Date.now();
    const host = front(() => now);
    const ask = (ip = "203.0.113.50") => {
      const email = freshEmail();
      return post(host, MAGIC, { email }, answerHeaders(email), ip);
    };
    for (let i = 0; i < 10; i += 1) expect((await ask()).status).toBe(200);
    expect((await ask()).status).toBe(429);
    expect((await ask("203.0.113.51")).status).toBe(200); // another IP is not affected
    now += 3_600_000 + 1;
    expect((await ask()).status).toBe(200);
  });

  it("issues a challenge on POST /api/demo/magic-link-challenge and limits it per IP", async () => {
    const email = freshEmail();
    const host = front();
    const res = await post(host, CHALLENGE, { email });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const issued = (await res.json()) as { challenge: FormChallenge; expiresAt: string };
    expect(issued.challenge.difficulty).toBe(challengeConfig.difficulty);
    expect(Date.parse(issued.expiresAt)).toBeGreaterThan(Date.now());
    const solved = {
      [CHALLENGE_HEADER]: JSON.stringify(issued.challenge),
      [SOLUTION_HEADER]: solve(issued.challenge),
    };
    expect((await post(host, MAGIC, { email }, solved)).status).toBe(200);

    expect((await post(host, CHALLENGE, { email: "not-an-address" })).status).toBe(400);
    expect((await post(host, CHALLENGE, {})).status).toBe(400);

    const small = front(Date.now, { ...DEFAULT_RULES, demo_challenge: { max: 2, windowMs: 3_600_000 } });
    expect((await post(small, CHALLENGE, { email })).status).toBe(200);
    expect((await post(small, CHALLENGE, { email })).status).toBe(200);
    expect((await post(small, CHALLENGE, { email })).status).toBe(429);
  });

  it("leaves a self-hosted instance alone: no link route, no challenge route", async () => {
    vi.stubEnv("DEMO_MODE", "");
    const email = freshEmail();
    const host = front();
    expect((await post(host, CHALLENGE, { email })).status).toBe(404);
    expect((await app.request(MAGIC, { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:5173" }, body: JSON.stringify({ email }) })).status).toBe(404);
    expect((await db.select().from(verification)).length).toBe(0);
  });
});

describe("abuse limits", () => {
  it("stops a sandbox at its cap, and a replayed request still replays", async () => {
    const { account } = await signInWithMagicLink(freshEmail());
    const { venueId } = (await sandboxOf(account.email))!;
    const [{ n: existing }] = await db
      .select({ n: count() })
      .from(reservations)
      .where(and(eq(reservations.venueId, venueId), inArray(reservations.status, ["booked", "seated"])));
    vi.stubEnv("DEMO_MAX_RESERVATIONS", String(existing! + 1));
    const input = (time: string) => ({
      date: nightAhead(DEMO_TEMPLATE, 5),
      time,
      partySize: 2,
      guestName: "Cap",
      guestContact: "cap@example.com",
    });
    const first = await createReservation(db, venueId, input("21:00"), "cap-key-1");
    expect(first.ok).toBe(true);
    await expect(createReservation(db, venueId, input("21:30"), "cap-key-2")).rejects.toMatchObject({ kind: "reservations" });
    const replay = await createReservation(db, venueId, input("21:00"), "cap-key-1");
    expect(replay.ok).toBe(true);
  });

  it("does not cap a venue that is not a sandbox", async () => {
    vi.stubEnv("DEMO_MAX_RESERVATIONS", "1");
    await db.insert(venues).values({ id: "real", name: "Real", timezone: "Europe/Madrid" });
    await db.insert(services).values({ venueId: "real", name: "dinner", openStart: "20:00", openEnd: "23:30" });
    await db.insert(tables).values([{ id: "t1", venueId: "real", name: "T1", seats: 4 }, { id: "t2", venueId: "real", name: "T2", seats: 4 }]);
    const date = nightAhead(DEMO_TEMPLATE, 3);
    for (const [i, time] of ["20:00", "20:30"].entries()) {
      const r = await createReservation(db, "real", { date, time, partySize: 2, guestName: "A", guestContact: `a${i}@example.com` }, `real-${i}`);
      expect(r).toMatchObject({ ok: true });
    }
  });

  it("refuses webhooks on a sandbox", async () => {
    const { cookie, account } = await signInWithMagicLink(freshEmail());
    const { venueId } = (await sandboxOf(account.email))!;
    const res = await app.request(
      `/v1/venues/${venueId}/webhooks`,
      json(cookie, { method: "POST", body: JSON.stringify({ url: "https://hooks.example.com/x" }) }),
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("webhook_url_rejected");
    expect((await db.select().from(webhookEndpoints)).length).toBe(0);
  });

  it("emails only the owner's verified address", async () => {
    const owner = freshEmail();
    const { account } = await signInWithMagicLink(owner);
    const { venueId } = (await sandboxOf(owner))!;
    await setConfig(db, venueId, { resendApiKey: "re_test", fromEmail: "demo@opencovers.test" });
    const fetched: { to: string[]; from: string }[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      fetched.push(JSON.parse(init.body));
      return new Response("{}", { status: 200 });
    });

    const date = nightAhead(DEMO_TEMPLATE, 6);
    const stranger = await createReservation(db, venueId, { date, time: "21:00", partySize: 2, guestName: "S", guestContact: "stranger@example.com" }, "mail-1");
    const own = await createReservation(db, venueId, { date, time: "21:30", partySize: 2, guestName: "O", guestContact: owner }, "mail-2");
    if (!stranger.ok || !own.ok) throw new Error("setup failed");
    await notifyReservation(db, venueId, stranger.id, stranger.version, "confirmation");
    expect(fetched).toEqual([]);
    await notifyReservation(db, venueId, own.id, own.version, "confirmation");
    expect(fetched.map((f) => f.to)).toEqual([[owner]]);
    // The visitor's own sender and key were ignored: mail goes out with the operator's (audit F12).
    expect(fetched[0]!.from).toBe("operator@opencovers.test");
    void account;
  });
});

describe("lifecycle", () => {
  it("deletes expired sandboxes and their accounts, keeps live ones", async () => {
    const old = await signInWithMagicLink(freshEmail());
    const fresh = await signInWithMagicLink(freshEmail());
    const oldBox = (await sandboxOf(old.account.email))!;
    const freshBox = (await sandboxOf(fresh.account.email))!;
    // A key and a grant on the old sandbox, to prove they go too.
    await db.execute(sql`INSERT INTO api_keys (hash, principal, role) VALUES ('k1', 'agent', 'write')`);
    await db.execute(sql`INSERT INTO grants (key_hash, venue_id) VALUES ('k1', ${oldBox.venueId})`);

    await db
      .update(demoSandboxes)
      .set({ lastUsedAt: new Date(Date.now() - 15 * 864e5) })
      .where(eq(demoSandboxes.userId, old.account.id));
    const justInside = await signInWithMagicLink(freshEmail());
    await db
      .update(demoSandboxes)
      .set({ lastUsedAt: new Date(Date.now() - 13 * 864e5) })
      .where(eq(demoSandboxes.userId, justInside.account.id));

    const result = await cleanupExpiredSandboxes(db);
    expect(result).toMatchObject({ sandboxes: 1, accounts: 1, orphanAccounts: 0 });

    expect(await sandboxOf(old.account.email)).toBeUndefined();
    expect((await db.select().from(user).where(eq(user.id, old.account.id))).length).toBe(0);
    expect((await db.select().from(venues).where(eq(venues.id, oldBox.venueId))).length).toBe(0);
    for (const table of [reservations, guests, services, tables]) {
      expect((await db.select({ n: count() }).from(table).where(eq(table.venueId, oldBox.venueId)))[0]!.n).toBe(0);
    }
    expect((await db.execute(sql`SELECT 1 FROM api_keys WHERE hash = 'k1'`)).rows.length).toBe(0);

    // The others are untouched.
    expect(await sandboxOf(fresh.account.email)).toBeDefined();
    expect(await sandboxOf(justInside.account.email)).toBeDefined();
    expect((await db.select({ n: count() }).from(reservations).where(eq(reservations.venueId, freshBox.venueId)))[0]!.n).toBeGreaterThan(0);

    // Signing in again after deletion builds a fresh sandbox.
    await signInWithMagicLink(old.account.email);
    expect(await sandboxOf(old.account.email)).toBeDefined();
  });

  it("deletes from every table that holds a venue_id", async () => {
    const rows = await db.execute<{ table_name: string }>(sql`
      SELECT DISTINCT c.table_name FROM information_schema.columns c
      WHERE c.column_name = 'venue_id' AND c.table_schema = 'public'
        AND c.table_name <> 'venues'
        AND NOT EXISTS (
          SELECT 1 FROM information_schema.table_constraints tc
          JOIN information_schema.key_column_usage k USING (constraint_name, table_name)
          JOIN information_schema.referential_constraints rc ON rc.constraint_name = tc.constraint_name
          WHERE tc.table_name = c.table_name AND k.column_name = 'venue_id'
            AND tc.constraint_type = 'FOREIGN KEY' AND rc.delete_rule = 'CASCADE')
    `);
    // grants is cleaned with its keys, and demo_sandbox and self_service_links cascade (the latter is listed anyway
    // because it also points at reservations).
    const present = rows.rows.map((r) => r.table_name).filter((t) => t !== "grants");
    for (const table of present) expect(VENUE_TABLES_IN_DELETE_ORDER as readonly string[]).toContain(table);
  });
});
