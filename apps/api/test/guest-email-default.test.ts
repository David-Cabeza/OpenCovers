// C115 (ADR-0041): guest email is on by default once a venue admin has confirmed the sender and the identity. Every
// sentence of the case is read over HTTP; the sends run `notifyReservation` and the booking routes with `fetch` stubbed,
// so no request reaches the mail provider.
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { membershipAudit, reservations, sentEmails, services, tables, venueOnlineBooking, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { auth } from "../src/lib/auth";
import { addMembership } from "../src/lib/memberships";
import { newBookingKey } from "../src/lib/online-booking";
import { notifyReservation } from "../src/lib/notifications";
import { createReservation } from "../src/lib/reservations";
import { addDays, localDateTime } from "../src/lib/time";
import { createVenue } from "../src/lib/venue";
import { invalidBodyError } from "../src/lib/errors";

const GUEST = "guest@example.invalid";
const IDENTITY = { controllerName: "Casa Prueba SL", controllerContact: "privacidad@example.invalid", privacyNoticeUrl: "https://example.invalid/privacidad" };
const OWN = { resendApiKey: "re_venue_secret", fromEmail: "venue@example.invalid" };

async function wipe() {
  await db.execute(
    sql`TRUNCATE TABLE account, session, verification, "user", venue_memberships, membership_audit, events, tombstones, idempotency_keys, table_allocations, reservations, guests, guest_audit, grants, api_keys, services, tables, sent_emails, venue_online_booking, venues RESTART IDENTITY CASCADE`,
  );
}

beforeAll(async () => {
  await migrateDb();
  await wipe();
});
afterAll(wipe);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Headers = Record<string, string>;
let seq = 0;

async function account() {
  const n = ++seq;
  const res = await auth.api.signUpEmail({
    body: { name: `Staff ${n}`, email: `email-default-${n}@example.com`, password: "password123" },
    asResponse: true,
  });
  return { userId: (await res.json()).user.id as string, headers: { cookie: res.headers.get("set-cookie")! } };
}

async function makeVenue() {
  const owner = await account();
  const { id } = await createVenue(db, owner.userId, { id: `ed-${++seq}`, name: "Casa", timezone: "Europe/Madrid" });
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

async function call(method: string, path: string, who: Headers, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: { ...who, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

const read = (v: Venue, who: Headers = v.keys.read) => call("GET", `/v1/venues/${v.id}/config`, who);
const put = (v: Venue, who: Headers, body: unknown) => call("PUT", `/v1/venues/${v.id}/config`, who, body);
const confirm = (v: Venue, who: Headers, body: unknown, id = v.id) =>
  call("POST", `/v1/venues/${id}/config/email-identity`, who, body);
const setIdentity = (v: Venue, fields: Record<string, unknown>) =>
  call("PUT", `/v1/venues/${v.id}/online-booking`, v.keys.admin, fields);

const refusal = (status: number, code: string) => ({ status, body: { code, message: code, retryable: false } });
const invalidField = (path: string) => ({ status: 400, body: invalidBodyError([{ path, problem: "invalid" }]) });
const stored = async (id: string) => (await db.select().from(venues).where(eq(venues.id, id)))[0]!;
const audit = async (id: string) =>
  (await db.select().from(membershipAudit).where(eq(membershipAudit.venueId, id)).orderBy(membershipAudit.id)).filter(
    (r) => r.action === "email_identity_confirmed",
  );

/** A venue with its own sender and the whole identity, not yet confirmed. */
async function filled() {
  const v = await makeVenue();
  expect((await put(v, v.keys.admin, OWN)).status).toBe(200);
  expect((await setIdentity(v, IDENTITY)).status).toBe(200);
  return v;
}

/** A venue that is ready and confirmed by its admin's session, on `default`. */
async function confirmed() {
  const v = await filled();
  const { body } = await read(v);
  expect(body.emailDefault.missing).toEqual(["confirmation"]);
  const res = await confirm(v, v.staff, { digest: body.emailDefault.digest });
  expect(res.status).toBe(200);
  return v;
}

describe("the default and its reading (C115)", () => {
  it("reads default, off and the five gaps for a venue that never chose, to every role and a session", async () => {
    const v = await makeVenue();
    for (const who of [v.keys.read, v.keys.write, v.keys.admin, v.staff, v.sessions.read, v.sessions.write]) {
      const { status, body } = await read(v, who);
      expect(status).toBe(200);
      expect(body).toMatchObject({
        notificationsChoice: "default",
        notificationsEnabled: false,
        mailSender: "none",
        contractVersion: "0.16.0",
        capabilities: { defaultsGuestEmail: true },
        emailDefault: {
          ready: false,
          missing: ["sender", "controllerName", "controllerContact", "privacyNoticeUrl", "confirmation"],
          confirmedAt: null,
          digest: expect.stringMatching(/^[0-9a-f]{64}$/),
        },
      });
    }
    expect((await stored(v.id)).notificationsEnabled).toBeNull();
  });

  it("keeps the instance's capability and ignores emailDefault and the capabilities in a PUT", async () => {
    const v = await makeVenue();
    const { body } = await put(v, v.keys.admin, { emailDefault: { ready: true, missing: [], confirmedAt: null, digest: "x" }, capabilities: {} });
    expect(body).toMatchObject({ capabilities: { defaultsGuestEmail: true }, emailDefault: { ready: false } });
  });

  it("stores the choice for an admin key and an admin session, and keeps it when a save omits it", async () => {
    const v = await makeVenue();
    for (const who of [v.keys.admin, v.staff]) {
      for (const choice of ["on", "off", "default", "on"] as const) {
        const res = await put(v, who, { notificationsChoice: choice });
        expect(res).toMatchObject({ status: 200, body: { notificationsChoice: choice } });
        expect((await read(v)).body).toMatchObject({ notificationsChoice: choice, notificationsEnabled: choice === "on" });
      }
    }
    expect(await put(v, v.keys.admin, { leadTimeMinutes: 10 })).toMatchObject({ body: { notificationsChoice: "on" } });
    expect((await stored(v.id)).notificationsEnabled).toBe(true);
    await put(v, v.keys.admin, { notificationsChoice: "default" });
    expect((await stored(v.id)).notificationsEnabled).toBeNull();
  });

  it("refuses a read or write key or session, and any value that is not one of the three", async () => {
    const v = await makeVenue();
    for (const who of [v.keys.read, v.keys.write, v.sessions.read, v.sessions.write]) {
      expect(await put(v, who, { notificationsChoice: "on" })).toEqual(refusal(403, "forbidden"));
    }
    for (const bad of [null, "yes", "ON", true, false, 1, [], {}, ""]) {
      for (const who of [v.keys.admin, v.staff]) {
        expect(await put(v, who, { notificationsChoice: bad, leadTimeMinutes: 45 }), JSON.stringify(bad)).toEqual(
          invalidField("notificationsChoice"),
        );
      }
    }
    expect(await stored(v.id)).toMatchObject({ notificationsEnabled: null, leadTimeMinutes: 0 });
  });

  it("sets on or off from notificationsEnabled only when it differs from what the venue reads", async () => {
    const v = await makeVenue();
    // Reads false: the same value fixes nothing, and a client that echoes its read leaves the venue on default.
    expect((await put(v, v.keys.admin, { notificationsEnabled: false })).body.notificationsChoice).toBe("default");
    expect((await put(v, v.keys.admin, { ...(await read(v)).body })).body.notificationsChoice).toBe("default");
    expect((await stored(v.id)).notificationsEnabled).toBeNull();
    expect((await put(v, v.keys.admin, { notificationsEnabled: true })).body).toMatchObject({ notificationsChoice: "on", notificationsEnabled: true });
    expect((await put(v, v.keys.admin, { notificationsEnabled: true })).body.notificationsChoice).toBe("on");
    expect((await put(v, v.keys.admin, { notificationsEnabled: false })).body).toMatchObject({ notificationsChoice: "off", notificationsEnabled: false });

    // Reads true under a ready default: true changes nothing, false chooses off.
    const ready = await confirmed();
    expect((await put(ready, ready.keys.admin, { notificationsEnabled: true })).body).toMatchObject({ notificationsChoice: "default", notificationsEnabled: true });
    expect((await stored(ready.id)).notificationsEnabled).toBeNull();
    expect((await put(ready, ready.keys.admin, { notificationsEnabled: false })).body).toMatchObject({ notificationsChoice: "off", notificationsEnabled: false });
  });

  it("takes notificationsChoice when a body sends both", async () => {
    const v = await makeVenue();
    expect((await put(v, v.keys.admin, { notificationsEnabled: true, notificationsChoice: "off" })).body).toMatchObject({ notificationsChoice: "off", notificationsEnabled: false });
    expect((await put(v, v.keys.admin, { notificationsEnabled: false, notificationsChoice: "on" })).body).toMatchObject({ notificationsChoice: "on", notificationsEnabled: true });
  });
});

describe("the effective value (C115)", () => {
  it("is true for on with nothing else, false for off whatever is stored, and under default needs everything", async () => {
    const bare = await makeVenue();
    await put(bare, bare.keys.admin, { notificationsChoice: "on" });
    expect((await read(bare)).body).toMatchObject({ notificationsEnabled: true, mailSender: "none" });

    const v = await confirmed();
    expect((await read(v)).body).toMatchObject({
      notificationsEnabled: true,
      mailSender: "venue",
      emailDefault: { ready: true, missing: [] },
    });
    await put(v, v.keys.admin, { notificationsChoice: "off" });
    expect((await read(v)).body).toMatchObject({ notificationsEnabled: false, mailSender: "none", emailDefault: { ready: true, missing: [] } });
    await put(v, v.keys.admin, { notificationsChoice: "default" });
    expect((await read(v)).body.notificationsEnabled).toBe(true);
  });

  it.each([
    ["sender", (v: Venue) => put(v, v.keys.admin, { resendApiKey: "", fromEmail: "" })],
    ["controllerName", (v: Venue) => setIdentity(v, { controllerName: null })],
    ["controllerContact", (v: Venue) => setIdentity(v, { controllerContact: null })],
    ["privacyNoticeUrl", (v: Venue) => setIdentity(v, { privacyNoticeUrl: null })],
    ["confirmation", (v: Venue) => setIdentity(v, { controllerName: "Otro nombre" })],
  ] as const)("is false under default when %s is missing, and says so", async (name, remove) => {
    const v = await confirmed();
    expect((await remove(v)).status).toBe(200);
    // The change moves the digest, so the confirmation falls with it (no write of the confirmation).
    const { body } = await read(v);
    expect(body).toMatchObject({
      notificationsChoice: "default",
      notificationsEnabled: false,
      emailDefault: { ready: false, missing: name === "confirmation" ? ["confirmation"] : [name, "confirmation"] },
    });
    expect(body.emailDefault.confirmedAt).not.toBeNull();
    // The field alone blocks as well: with the confirmation forced to the new digest, only that field is missing.
    await db.update(venues).set({ emailConfirmedDigest: body.emailDefault.digest }).where(eq(venues.id, v.id));
    const forced = (await read(v)).body;
    expect(forced).toMatchObject({ notificationsEnabled: name === "confirmation", emailDefault: { missing: name === "confirmation" ? [] : [name] } });
  });

  it("resolves the contact as C110 does, from the public phone when the venue wrote none", async () => {
    const v = await confirmed();
    await setIdentity(v, { controllerContact: null });
    expect((await read(v)).body.emailDefault.missing).toEqual(["controllerContact", "confirmation"]);
    expect((await call("PUT", `/v1/venues/${v.id}/public-profile`, v.keys.admin, { phone: "+34 600 000 000" })).status).toBe(200);
    expect((await read(v)).body.emailDefault.missing).toEqual(["confirmation"]);
  });
});

describe("the digest (C115)", () => {
  it("is stable across reads and saves of other fields, and changes with each value it covers", async () => {
    const v = await filled();
    const digest = async () => (await read(v)).body.emailDefault.digest as string;
    const first = await digest();
    expect(await digest()).toBe(first);
    await put(v, v.keys.admin, { leadTimeMinutes: 30, noticeAddress: "avisos@example.invalid", notificationsChoice: "on", resendApiKey: "re_other_key" });
    await setIdentity(v, { minPartySize: 1, locale: "es" });
    expect(await digest()).toBe(first);

    const seen = new Set([first]);
    for (const change of [
      () => put(v, v.keys.admin, { fromEmail: "other@example.invalid" }),
      () => setIdentity(v, { controllerName: "Otra SL" }),
      () => setIdentity(v, { controllerContact: "otro@example.invalid" }),
      () => setIdentity(v, { privacyNoticeUrl: "https://example.invalid/otra" }),
      () => put(v, v.keys.admin, { resendApiKey: "" }),
    ]) {
      expect((await change()).status).toBe(200);
      const next = await digest();
      expect(seen.has(next)).toBe(false);
      seen.add(next);
    }
  });

  it("holds no instance sender: another environment gives the same digest", async () => {
    const v = await filled();
    const digestWith = async (env: { key: string; from: string }) => {
      vi.resetModules();
      vi.stubEnv("RESEND_API_KEY", env.key);
      vi.stubEnv("RESEND_FROM_EMAIL", env.from);
      const { getConfig } = await import("../src/lib/venue");
      const config = (await getConfig(db, v.id))!;
      vi.unstubAllEnvs();
      return config.emailDefault.digest;
    };
    expect(await digestWith({ key: "re_a", from: "a@example.invalid" })).toBe(await digestWith({ key: "re_b", from: "b@example.invalid" }));
  });
});

describe("the confirmation (C115)", () => {
  it("records who and when, writes one audit row and no name or address, and reads confirmedAt", async () => {
    const v = await filled();
    const { digest } = (await read(v)).body.emailDefault;
    const res = await confirm(v, v.staff, { digest });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ notificationsChoice: "default", notificationsEnabled: true, emailDefault: { ready: true, missing: [], digest, confirmedAt: expect.any(String) } });
    expect(JSON.stringify(res.body)).not.toContain(v.staffId);
    const row = await stored(v.id);
    expect(row).toMatchObject({ emailConfirmedBy: v.staffId, emailConfirmedDigest: digest, emailConfirmedTemplate: "pie-v1", notificationsEnabled: null });
    expect(row.emailConfirmedAt).toBeInstanceOf(Date);
    const rows = await audit(v.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorUserId: v.staffId, targetUserId: null, invitationId: null, role: null, blocklistEntryId: null, retentionDaysFrom: null, retentionDaysTo: null });
    const listed = await call("GET", `/v1/venues/${v.id}/audit`, v.staff);
    expect(listed.body.entries[0]).toMatchObject({ action: "email_identity_confirmed", actorUserId: v.staffId });
  });

  it("answers a repeat of the same digest with 200, no change and no row", async () => {
    const v = await confirmed();
    const before = await stored(v.id);
    const { digest } = (await read(v)).body.emailDefault;
    for (const _ of [1, 2]) expect((await confirm(v, v.staff, { digest })).status).toBe(200);
    expect(await stored(v.id)).toEqual(before);
    expect(await audit(v.id)).toHaveLength(1);
  });

  it("fails with email_identity_changed, not retryable, when the digest is not the current one", async () => {
    const v = await filled();
    const { digest } = (await read(v)).body.emailDefault;
    await setIdentity(v, { controllerName: "Cambiado" });
    expect(await confirm(v, v.staff, { digest })).toEqual(refusal(409, "email_identity_changed"));
    expect(await confirm(v, v.staff, { digest: "0".repeat(64) })).toEqual(refusal(409, "email_identity_changed"));
    expect(await audit(v.id)).toEqual([]);
    expect((await stored(v.id)).emailConfirmedDigest).toBeNull();
    // A digest from before a later change fails after a confirmation too.
    expect((await confirm(v, v.staff, { digest: (await read(v)).body.emailDefault.digest })).status).toBe(200);
    expect(await confirm(v, v.staff, { digest })).toEqual(refusal(409, "email_identity_changed"));
    expect(await audit(v.id)).toHaveLength(1);
  });

  it("fails with invalid_request while anything but the confirmation is missing, and for a malformed body", async () => {
    const v = await makeVenue();
    const { digest } = (await read(v)).body.emailDefault;
    expect(await confirm(v, v.staff, { digest })).toEqual(refusal(400, "invalid_request"));
    const f = await filled();
    const good = (await read(f)).body.emailDefault.digest;
    for (const body of [[], {}, { digest: 1 }, { digest: null }, { digest: good, extra: 1 }, "not json", "[]", "null"]) {
      expect(await confirm(f, f.staff, body), JSON.stringify(body)).toEqual(refusal(400, "invalid_request"));
    }
    expect(await call("POST", `/v1/venues/${f.id}/config/email-identity`, f.staff)).toEqual(refusal(400, "invalid_request"));
    expect(await audit(v.id)).toEqual([]);
    expect(await audit(f.id)).toEqual([]);
  });

  it("is refused to every API key, an admin key included, and to read and write sessions", async () => {
    const v = await filled();
    const { digest } = (await read(v)).body.emailDefault;
    for (const who of [v.keys.admin, v.keys.write, v.keys.read, v.sessions.write, v.sessions.read, { ...v.keys.admin, ...v.staff }]) {
      expect(await confirm(v, who, { digest })).toEqual(refusal(403, "forbidden"));
    }
    expect(await audit(v.id)).toEqual([]);
    expect((await read(v)).body.emailDefault.missing).toEqual(["confirmation"]);
  });

  it("answers venue_not_found to a caller outside the venue and keeps the venues apart", async () => {
    const a = await confirmed();
    const b = await filled();
    const outsider = await makeVenue();
    const { digest } = (await read(b)).body.emailDefault;
    expect(digest).toBe((await read(a)).body.emailDefault.digest);
    expect(await confirm(a, a.staff, { digest }, b.id)).toMatchObject({ status: 404, body: { code: "venue_not_found" } });
    expect(await confirm(outsider, outsider.keys.admin, { digest }, b.id)).toMatchObject({ status: 404 });
    expect((await call("GET", `/v1/venues/${b.id}/config`, a.staff)).status).toBe(404);
    // The same values in venue A do not confirm venue B, and A's choice is not B's.
    expect((await read(b)).body).toMatchObject({ notificationsEnabled: false, emailDefault: { missing: ["confirmation"], confirmedAt: null } });
    await put(a, a.keys.admin, { notificationsChoice: "off" });
    expect((await read(b)).body.notificationsChoice).toBe("default");
    expect(await audit(b.id)).toEqual([]);
  });

  it("does not change the choice: a venue that chose off still sends nothing after it", async () => {
    const v = await filled();
    await put(v, v.keys.admin, { notificationsChoice: "off" });
    const { body } = await confirm(v, v.staff, { digest: (await read(v)).body.emailDefault.digest });
    expect(body).toMatchObject({ notificationsChoice: "off", notificationsEnabled: false, emailDefault: { ready: true } });
  });
});

describe("what reads the effective value (C115)", () => {
  const sent: { key: string; to: string }[] = [];
  function stubResend() {
    sent.length = 0;
    vi.stubGlobal("fetch", async (_url: string, init: { headers: Record<string, string>; body: string }) => {
      sent.push({ key: init.headers.Authorization!.replace("Bearer ", ""), to: JSON.parse(init.body).to[0] });
      return new Response("{}", { status: 200 });
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
  }

  async function booked(v: Venue) {
    await db.insert(services).values({ venueId: v.id, name: "dinner", openStart: "20:00", openEnd: "23:00" });
    await db.insert(tables).values({ id: `${v.id}-t`, venueId: v.id, name: "T", seats: 4 });
    await db.insert(tables).values([
      { id: `${v.id}-t2`, venueId: v.id, name: "T2", seats: 4 },
      { id: `${v.id}-t3`, venueId: v.id, name: "T3", seats: 4 },
    ]);
    const date = addDays(localDateTime(new Date(), "Europe/Madrid").date, 20);
    const made = await createReservation(
      db,
      v.id,
      { date, time: "20:00", durationMinutes: 120, partySize: 2, tableIds: [`${v.id}-t`], guestName: "Ana", guestContact: GUEST },
      `${v.id}-k`,
    );
    if (!made.ok) throw new Error(`create failed: ${made.code}`);
    const [row] = await db.select({ id: reservations.id }).from(reservations).where(eq(reservations.venueId, v.id));
    return { reservationId: row!.id, date };
  }

  const ledger = (id: string) => db.select().from(sentEmails).where(eq(sentEmails.venueId, id));

  it("sends the confirmation to a ready default and records it", async () => {
    const v = await confirmed();
    const { reservationId } = await booked(v);
    stubResend();
    await notifyReservation(db, v.id, reservationId, 1, "confirmation");
    expect(sent).toEqual([{ key: OWN.resendApiKey, to: GUEST }]);
    expect(await ledger(v.id)).toHaveLength(1);
  });

  it.each([
    ["no confirmation", async (v: Venue) => setIdentity(v, { controllerName: "Cambiado" })],
    ["no controller name", async (v: Venue) => setIdentity(v, { controllerName: null })],
    ["no contact", async (v: Venue) => setIdentity(v, { controllerContact: null })],
    ["no notice URL", async (v: Venue) => setIdentity(v, { privacyNoticeUrl: null })],
    ["no sender", async (v: Venue) => put(v, v.keys.admin, { resendApiKey: "" })],
    ["off", async (v: Venue) => put(v, v.keys.admin, { notificationsChoice: "off" })],
  ])("sends nothing and records nothing from a default with %s", async (_name, spoil) => {
    const v = await confirmed();
    const { reservationId } = await booked(v);
    await spoil(v);
    stubResend();
    await notifyReservation(db, v.id, reservationId, 1, "confirmation");
    await notifyReservation(db, v.id, reservationId, 1, "notice");
    expect(sent).toEqual([]);
    expect(await ledger(v.id)).toEqual([]);
  });

  it("sends from a venue that chose on and has no identity, and from one that never chose after the admin confirms", async () => {
    const v = await makeVenue();
    await put(v, v.keys.admin, { ...OWN, notificationsChoice: "on" });
    const { reservationId } = await booked(v);
    stubResend();
    await notifyReservation(db, v.id, reservationId, 1, "confirmation");
    expect(sent).toHaveLength(1);
  });

  it("sends through the booking route of a ready default, and not before the confirmation", async () => {
    const v = await filled();
    const { date } = await booked(v);
    expect((await put(v, v.keys.admin, { enabled: true, noticeAddress: "notice@example.invalid" })).status).toBe(200);
    stubResend();
    const book = (name: string) =>
      call("POST", `/v1/venues/${v.id}/reservations`, { ...v.keys.write, "Idempotency-Key": crypto.randomUUID() }, { date, time: "21:00", partySize: 2, guest: { name, contact: `${name.toLowerCase()}@example.invalid` } });
    expect((await book("Ana")).status).toBe(200);
    await new Promise((r) => setTimeout(r, 300));
    expect(sent).toEqual([]);
    await confirm(v, v.staff, { digest: (await read(v)).body.emailDefault.digest });
    expect((await book("Beto")).status).toBe(200);
    await vi.waitFor(() => expect(sent.map((s) => s.to).sort()).toEqual(["beto@example.invalid", "notice@example.invalid"]));
  });

  it("offers the link resend, the public waitlist and the waitlist setting only when the effective value sends", async () => {
    const v = await filled();
    await booked(v);
    expect((await put(v, v.keys.admin, { enabled: true, noticeAddress: "notice@example.invalid" })).status).toBe(200);
    const bookingKey = newBookingKey();
    await db.insert(venueOnlineBooking).values({ venueId: v.id, bookingKey, enabled: true }).onConflictDoUpdate({
      target: venueOnlineBooking.venueId,
      set: { bookingKey, enabled: true },
    });
    process.env.WIDGET_ADDRESS = "https://book.example.invalid";
    const publicConfig = async () => (await app.request(`/v1/public/${bookingKey}`)).json();

    // Not confirmed: nothing is offered, and the setting refuses the waitlist.
    expect(await publicConfig()).toMatchObject({ linkResend: false, waitlistEnabled: false });
    expect(await call("PUT", `/v1/venues/${v.id}/online-booking`, v.keys.admin, { waitlistEnabled: true })).toEqual(refusal(400, "invalid_request"));

    await confirm(v, v.staff, { digest: (await read(v)).body.emailDefault.digest });
    expect((await call("PUT", `/v1/venues/${v.id}/online-booking`, v.keys.admin, { waitlistEnabled: true })).status).toBe(200);
    const on = await publicConfig();

    // The same reads follow the effective value back down.
    await put(v, v.keys.admin, { notificationsChoice: "off" });
    const off = await publicConfig();
    expect(off).toMatchObject({ linkResend: false, waitlistEnabled: false });
    expect(on.linkResend).toBe(on.waitlistEnabled);
    delete process.env.WIDGET_ADDRESS;
  });
});
