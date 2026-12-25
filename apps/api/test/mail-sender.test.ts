// C112: `mailSender` says what the send path does. Each row reads the field, then sends a real confirmation with
// `fetch` stubbed and checks which key reached Resend, if any. The same rows check that the public offers of mail,
// `linkResend` (C51) and `waitlistEnabled` (C68), are made only when that mail reaches Resend.
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import {
  demoSandboxes,
  reservations,
  selfServiceLinks,
  sentEmails,
  services,
  tables,
  user,
  venueOnlineBooking,
  venues,
  waitlist,
} from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { challengeConfigFromEnv, issueChallenge, solve } from "../src/lib/public-challenge";
import { newBookingKey } from "../src/lib/online-booking";
import { createReservation } from "../src/lib/reservations";
import { addDays, localDateTime } from "../src/lib/time";
import { resendRefuses } from "./resend-answers";

const INSTANCE = { key: "re_instance_secret", from: "instance@example.invalid" };
const VENUE = { key: "re_venue_secret", from: "venue@example.invalid" };
const GUEST = "guest@example.invalid";

async function wipe() {
  await db.execute(
    sql`TRUNCATE TABLE events, tombstones, idempotency_keys, table_allocations, reservations, guests, grants, api_keys, services, tables, sent_emails, demo_sandbox, venues, "user" RESTART IDENTITY CASCADE`,
  );
}

beforeAll(async () => {
  await migrateDb();
  await wipe();
});
afterAll(wipe);
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The mailer reads the instance's settings when it loads, so each instance loads its own copy. */
async function instance(env: { key: string; from: string }) {
  vi.resetModules();
  vi.stubEnv("RESEND_API_KEY", env.key);
  vi.stubEnv("RESEND_FROM_EMAIL", env.from);
  vi.stubEnv("PUBLIC_CHALLENGE_SECRET", "test-secret-for-the-public-mail-offers");
  vi.stubEnv("PUBLIC_POW_DIFFICULTY", "0");
  return {
    ...(await import("../src/lib/venue")),
    ...(await import("../src/lib/notifications")),
    ...(await import("../src/lib/link-resend")),
    ...(await import("../src/lib/public-booking")),
    app: (await import("../src/app")).default,
  };
}

/** Stubs `fetch` and returns the list it fills with the account of each mail that reaches Resend. */
function captureResend() {
  const posted: Sent[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: { headers: Record<string, string>; body: string }) => {
    posted.push({ key: init.headers.Authorization!.replace("Bearer ", ""), from: JSON.parse(init.body).from });
    return new Response("{}", { status: 200 });
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  return posted;
}

let count = 0;
interface Setup {
  on?: boolean;
  venueKey?: string;
  venueFrom?: string;
  sandbox?: boolean;
}

async function makeVenue({ on = true, venueKey = "", venueFrom = "", sandbox = false }: Setup) {
  const id = `ms-${++count}`;
  await db.insert(venues).values({
    id,
    name: id,
    timezone: "Europe/Madrid",
    enabled: true,
    noticeAddress: "notice@example.invalid",
    notificationsEnabled: on,
    resendApiKey: venueKey || null,
    fromEmail: venueFrom,
  });
  await db.insert(services).values({ venueId: id, name: "dinner", openStart: "20:00", openEnd: "23:00" });
  await db.insert(tables).values({ id: `${id}-t`, venueId: id, name: "T", seats: 4 });
  if (sandbox) {
    const now = new Date();
    await db.insert(user).values({ id, name: "Owner", email: GUEST, emailVerified: true, createdAt: now, updatedAt: now });
    await db.insert(demoSandboxes).values({ userId: id, venueId: id, normalizedEmail: GUEST });
  }
  const date = addDays(localDateTime(new Date(), "Europe/Madrid").date, 20);
  const made = await createReservation(
    db,
    id,
    { date, time: "20:00", durationMinutes: 120, partySize: 2, tableIds: [`${id}-t`], guestName: "Ana", guestContact: GUEST },
    `${id}-k`,
  );
  if (!made.ok) throw new Error(`create failed: ${made.code}`);
  const [row] = await db.select({ id: reservations.id }).from(reservations).where(eq(reservations.venueId, id));
  return { id, reservationId: row!.id, date };
}

/** Turns online booking and the stored waitlist setting on, and returns the booking key. */
async function online(venueId: string) {
  const bookingKey = newBookingKey();
  await db.insert(venueOnlineBooking).values({ venueId, bookingKey, enabled: true, waitlistEnabled: true });
  return bookingKey;
}

const ledgerOf = (venueId: string) => db.select().from(sentEmails).where(eq(sentEmails.venueId, venueId));

const BOTH = INSTANCE;
const NO_KEY = { key: "", from: INSTANCE.from };
const NO_FROM = { key: INSTANCE.key, from: "" };
const NOTHING = { key: "", from: "" };
const OWN = { venueKey: VENUE.key, venueFrom: VENUE.from };

type Sent = { key: string; from: string } | null;

const ROWS: [string, { key: string; from: string }, Setup, "venue" | "instance" | "none", Sent][] = [
  ["the venue's key and address", BOTH, OWN, "venue", VENUE],
  ["the venue's key and address, an instance with nothing", NOTHING, OWN, "venue", VENUE],
  ["nothing of its own", BOTH, {}, "instance", INSTANCE],
  ["only its own address", BOTH, { venueFrom: VENUE.from }, "instance", { key: INSTANCE.key, from: VENUE.from }],
  ["only its own address, an instance with only a key", NO_FROM, { venueFrom: VENUE.from }, "instance", { key: INSTANCE.key, from: VENUE.from }],
  ["only its own key", BOTH, { venueKey: VENUE.key }, "venue", { key: VENUE.key, from: INSTANCE.from }],
  ["only its own key, an instance with only an address", NO_KEY, { venueKey: VENUE.key }, "venue", { key: VENUE.key, from: INSTANCE.from }],
  ["only its own key, no address anywhere", NO_FROM, { venueKey: VENUE.key }, "none", null],
  ["only its own address, no key anywhere", NO_KEY, { venueFrom: VENUE.from }, "none", null],
  ["nothing anywhere", NOTHING, {}, "none", null],
  ["email off, with its own account", BOTH, { ...OWN, on: false }, "none", null],
  ["email off, on the instance's account", BOTH, { on: false }, "none", null],
  ["a demo sandbox that stored its own account", BOTH, { ...OWN, sandbox: true }, "instance", INSTANCE],
  ["a demo sandbox on an instance with nothing", NOTHING, { ...OWN, sandbox: true }, "none", null],
  ["a demo sandbox with email off", BOTH, { on: false, sandbox: true }, "none", null],
];

describe("the mail account a venue sends from (C112)", () => {
  it.each(ROWS)("%s", async (_name, env, setup, expected, sent) => {
    await db.execute(sql`TRUNCATE TABLE demo_sandbox, "user" CASCADE`);
    const engine = await instance(env);
    const v = await makeVenue(setup);
    expect((await engine.getConfig(db, v.id))!.mailSender).toBe(expected);
    const saved = await engine.setConfig(db, v.id, {});
    expect(saved.ok && saved.config.mailSender).toBe(expected);

    const posted = captureResend();
    await engine.notifyReservation(db, v.id, v.reservationId, 1, "confirmation");
    expect(posted).toEqual(sent ? [sent] : []);
    expect(await ledgerOf(v.id)).toHaveLength(sent ? 1 : 0);
  });

  it.each(ROWS)("offers public mail only if it is sent: %s", async (_name, env, setup, _expected, sent) => {
    await db.execute(sql`TRUNCATE TABLE demo_sandbox, "user" CASCADE`);
    const engine = await instance(env);
    const v = await makeVenue(setup);
    const bookingKey = await online(v.id);
    const posted = captureResend();
    const offered = sent !== null;

    const config = await (await engine.app.request(`/v1/public/${bookingKey}`)).json();
    expect(config).toMatchObject({ linkResend: offered, waitlistEnabled: offered });

    const target = (await engine.resolveBookingKey(db, bookingKey))!;
    await engine.resendLinks(db, target, GUEST, "https://book.example.invalid");
    expect(posted).toEqual(offered ? [sent] : []);
    // A resend that cannot send must not replace the guest's link or spend one of its three resends.
    const links = await db.select().from(selfServiceLinks).where(eq(selfServiceLinks.venueId, v.id));
    const ledger = await ledgerOf(v.id);
    expect([links.length, ledger.length]).toEqual(offered ? [1, 1] : [0, 0]);

    posted.length = 0;
    // Old enough for the form's minimum age, which a challenge from the config just read is not.
    const challenge = issueChallenge(challengeConfigFromEnv(), bookingKey, Date.now() - 10_000);
    const res = await engine.app.request(`/v1/public/${bookingKey}/waitlist`, {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        date: v.date,
        partySize: 2,
        guest: { name: "Ana", contact: GUEST },
        emailConsent: true,
        challenge,
        solution: solve(challenge),
      }),
    });
    expect(res.status).toBe(offered ? 200 : 409);
    if (!offered) expect(await res.json()).toMatchObject({ code: "waitlist_unavailable" });
    if (offered) await vi.waitFor(() => expect(posted).toEqual([sent]));
    expect(await db.select().from(waitlist).where(eq(waitlist.venueId, v.id))).toHaveLength(offered ? 1 : 0);
  });

  it.each([
    ["a confirmation", "confirmation", false],
    ["a cancellation", "cancellation", false],
    ["a notice", "notice", false],
    ["a guest's own change", "confirmation", true],
  ] as const)("sends %s that found no account once there is one", async (_name, kind, guestModify) => {
    const engine = await instance(NOTHING);
    const v = await makeVenue({});
    const posted = captureResend();
    const send = () => engine.notifyReservation(db, v.id, v.reservationId, 2, kind, { guestModify });

    await send();
    expect([posted, await ledgerOf(v.id)]).toEqual([[], []]);

    await db.update(venues).set({ resendApiKey: VENUE.key, fromEmail: VENUE.from }).where(eq(venues.id, v.id));
    await send();
    expect(posted).toEqual([VENUE]);
    expect(await ledgerOf(v.id)).toHaveLength(1);
  });

  it("keeps the link and the resend of a sandbox booking whose address is not the owner's", async () => {
    await db.execute(sql`TRUNCATE TABLE demo_sandbox, "user" CASCADE`);
    const engine = await instance(BOTH);
    const v = await makeVenue({ sandbox: true });
    const other = "diner@example.invalid";
    await db.update(reservations).set({ guestContact: other }).where(eq(reservations.id, v.reservationId));
    const target = (await engine.resolveBookingKey(db, await online(v.id)))!;
    const posted = captureResend();

    await engine.resendLinks(db, target, other, "https://book.example.invalid");

    const links = await db.select().from(selfServiceLinks).where(eq(selfServiceLinks.venueId, v.id));
    expect([posted, links, await ledgerOf(v.id)]).toEqual([[], [], []]);
  });

  it.each([
    ["refuses it", async () => new Response("no", { status: 500 })],
    ["refuses the address of the guest", async () => resendRefuses.wrongTo()],
    ["refuses the address of the sender", async () => resendRefuses.wrongFrom()],
    ["refuses the API key", async () => resendRefuses.wrongKey()],
    ["cannot be reached", async () => Promise.reject(new TypeError("fetch failed"))],
  ])("records no confirmation when the provider %s, and counts the attempts that are limited", async (_name, answer) => {
    await db.execute(sql`TRUNCATE TABLE demo_sandbox, "user" CASCADE`);
    const engine = await instance(BOTH);
    const v = await makeVenue({});
    const target = (await engine.resolveBookingKey(db, await online(v.id)))!;
    vi.stubGlobal("fetch", answer);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const recorded = async () => (await ledgerOf(v.id)).map((r) => `${r.kind}@${r.version}`).sort();

    await engine.notifyReservation(db, v.id, v.reservationId, 1, "confirmation");
    expect(await recorded()).toEqual([]);
    await engine.notifyReservation(db, v.id, v.reservationId, 2, "confirmation", { guestModify: true });
    await engine.resendLinks(db, target, GUEST, "https://book.example.invalid");
    expect(await recorded()).toEqual(["confirmation@2", "self_service_link_resend@1"]);

    const posted = captureResend();
    await engine.notifyReservation(db, v.id, v.reservationId, 1, "confirmation");
    await engine.notifyReservation(db, v.id, v.reservationId, 3, "confirmation", { guestModify: true });
    await engine.resendLinks(db, target, GUEST, "https://book.example.invalid");
    expect(posted).toEqual([INSTANCE]);
  });

  it("answers the save that changes it with the new value", async () => {
    const engine = await instance(BOTH);
    const v = await makeVenue({ on: false });
    const read = async (input: Parameters<typeof engine.setConfig>[2]) => {
      const result = await engine.setConfig(db, v.id, input);
      return result.ok && result.config.mailSender;
    };
    expect(await read({ notificationsEnabled: true })).toBe("instance");
    expect(await read({ resendApiKey: VENUE.key })).toBe("venue");
    expect(await read({ resendApiKey: "" })).toBe("instance");
    expect(await read({ notificationsEnabled: false })).toBe("none");
  });

  it("is read by every role, ignored in a PUT of the whole read, and carries no key", async () => {
    const v = await makeVenue(OWN);
    const url = `/v1/venues/${v.id}/config`;
    for (const role of ["admin", "write", "read"] as const) {
      await addKey(db, `${v.id}-${role}`, `${role}-${v.id}`, [v.id], role);
      const res = await app.request(url, { headers: { apikey: `${v.id}-${role}` } });
      const text = await res.text();
      expect(res.status).toBe(200);
      expect(JSON.parse(text)).toMatchObject({ mailSender: "venue", capabilities: { reportsMailSender: true } });
      expect(text).not.toContain(VENUE.key);
    }
    const headers = { apikey: `${v.id}-admin`, "content-type": "application/json" };
    const echo = await (await app.request(url, { headers })).json();
    const saved = await app.request(url, { method: "PUT", headers, body: JSON.stringify({ ...echo, mailSender: "none" }) });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ mailSender: "venue", resendConfigured: true });
  });
});
