// C108 (ADR-0035): a venue whose `enabled` is false takes no new booking from a key or a guest, while its staff keep
// booking and every booking already made stays manageable. C97: the config says that the instance holds to it.
import { readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { count, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.PUBLIC_CHALLENGE_SECRET = "test-secret-for-the-accepting-switch";
  process.env.PUBLIC_POW_DIFFICULTY = "0";
});

vi.mock("../src/lib/mailer", async (original) => ({
  ...(await original<typeof import("../src/lib/mailer")>()),
  sendEmail: async () => {},
}));

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { events, guests, idempotencyKeys, reservations, services, tables, user, venues, waitlist } from "../src/db/schema";
import { provisionSandbox } from "../src/demo/provision";
import { addKey } from "../src/lib/api-keys";
import { auth } from "../src/lib/auth";
import { challengeConfigFromEnv, issueChallenge, solve } from "../src/lib/public-challenge";
import { createReservation } from "../src/lib/reservations";
import { addDays, nightOf } from "../src/lib/time";
import { createVenue, setConfig } from "../src/lib/venue";
import { onTheDay } from "./dates";
import { dropParkTrigger, holdPark, installParkTrigger, PARK, parked, settlesOrBlocks, waitUntil } from "./event-park";

const TZ = "Europe/Madrid";
// Inside the public horizon of 365 days, and far enough ahead that no run meets the clock.
const DATE = addDays(nightOf(new Date(), "05:00", TZ), 20);
const NOTICE = "avisos@example.invalid";
const MAILING = { notificationsEnabled: true, resendApiKey: "re_test", fromEmail: "venue@example.com" };
const challenges = challengeConfigFromEnv();

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE demo_sandbox, account, session, verification, "user", venue_memberships, sent_emails, waitlist, waitlist_links, events, tombstones, idempotency_keys, table_allocations, reservations, guests, guest_audit, self_service_links, grants, api_keys, services, tables, floor_items, webhook_endpoints, venue_online_booking, venues, invitations, guest_blocklist RESTART IDENTITY CASCADE`,
  );
});

type Headers = Record<string, string>;

interface Venue {
  id: string;
  admin: Headers;
  write: Headers;
  read: Headers;
  staff: Headers;
  bookingKey: string;
}

let seq = 0;

/** An accepting venue open all day, with a staff session, one key of each role, and online booking and waitlist on. */
async function makeVenue(): Promise<Venue> {
  const n = ++seq;
  const signUp = await auth.api.signUpEmail({
    body: { name: "Owner", email: `accepting-${n}@example.com`, password: "password123" },
    asResponse: true,
  });
  const owner = (await signUp.json()).user.id as string;
  const { id } = await createVenue(db, owner, { id: `accepting-${n}`, name: `Casa ${n}`, timezone: TZ });
  await db.update(venues).set({ enabled: true, noticeAddress: NOTICE, ...MAILING }).where(eq(venues.id, id));
  await db.insert(services).values({ venueId: id, name: "all", openStart: "00:00", openEnd: "24:00" });
  await db.insert(tables).values(["1", "2", "3", "4", "5", "6", "7", "8"].map((t) => ({ id: t, venueId: id, name: `T${t}`, seats: 4 })));
  const keys = {} as Record<"admin" | "write" | "read", Headers>;
  for (const role of ["admin", "write", "read"] as const) {
    await addKey(db, `${role}-${id}`, `${role}-${id}`, [id], role);
    keys[role] = { apikey: `${role}-${id}` };
  }
  const online = await send(keys.admin, "PUT", `/v1/venues/${id}/online-booking`, { enabled: true, privacyNoticeUrl: "https://casa.example.com/privacy", waitlistEnabled: true });
  expect(online.status).toBe(200);
  return {
    id,
    ...keys,
    staff: { cookie: signUp.headers.get("set-cookie")! },
    bookingKey: (await online.json()).bookingKey,
  };
}

function send(who: Headers, method: string, url: string, body?: unknown, key: string = crypto.randomUUID()) {
  return app.request(url, {
    method,
    headers: { ...who, "content-type": "application/json", "Idempotency-Key": key },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function ok(res: Response | Promise<Response>) {
  const r = await res;
  const json = await r.json();
  expect(json, JSON.stringify(json)).not.toHaveProperty("code");
  expect(r.status).toBeLessThan(300);
  return json;
}

async function refused(res: Response | Promise<Response>, code: string, status: number) {
  const r = await res;
  expect({ status: r.status, ...(await r.json()) }).toEqual({ status, code, message: code, retryable: false });
}

const notAccepting = (res: Response | Promise<Response>) => refused(res, "venue_not_accepting", 409);

const url = (v: Venue, rest: string) => `/v1/venues/${v.id}${rest}`;
const setEnabled = (v: Venue, enabled: boolean) => ok(send(v.admin, "PUT", url(v, "/config"), { enabled }));
const booking = (time = "21:00", extra: Record<string, unknown> = {}) => ({ date: DATE, time, partySize: 2, ...extra });
const create = (v: Venue, who: Headers, body: unknown = booking(), key?: string) =>
  send(who, "POST", url(v, "/reservations"), body, key);
const walkIn = (v: Venue, who: Headers, key?: string) => send(who, "POST", url(v, "/reservations/walk-in"), { partySize: 2 }, key);
const addWaiting = async (v: Venue, who: Headers) =>
  (await ok(send(who, "POST", url(v, "/waitlist"), { partySize: 2 }))).entries.at(-1).id as string;
const seat = (v: Venue, who: Headers, entry: string, key?: string) =>
  send(who, "POST", url(v, `/waitlist/${entry}/seat`), undefined, key);

async function written(venueId: string) {
  const n = async (table: typeof reservations | typeof events | typeof guests | typeof idempotencyKeys) =>
    (await db.select({ n: count() }).from(table).where(eq(table.venueId, venueId)))[0].n;
  return {
    reservations: await n(reservations),
    events: await n(events),
    guests: await n(guests),
    keys: await n(idempotencyKeys),
    waiting: (await db.select().from(waitlist).where(eq(waitlist.venueId, venueId))).map((w) => w.status).sort(),
  };
}

function publicBody(v: Venue, extra: Record<string, unknown>) {
  const challenge = issueChallenge(challenges, v.bookingKey, Date.now() - 10_000);
  return { partySize: 2, date: DATE, challenge, solution: solve(challenge), ...extra };
}
const publicCreate = (v: Venue, key: string = crypto.randomUUID(), time = "20:00") =>
  send({}, "POST", `/v1/public/${v.bookingKey}/reservations`, publicBody(v, { time, guest: { name: "Ana Ruiz", contact: `ana${++seq}@example.com` } }), key);
const publicJoin = (v: Venue, key: string = crypto.randomUUID()) =>
  send({}, "POST", `/v1/public/${v.bookingKey}/waitlist`, publicBody(v, { emailConsent: true, guest: { name: "Luis Gil", contact: `luis${++seq}@example.com` } }), key);

describe("a venue that is not accepting, for a key (C108)", () => {
  it("refuses a create, a walk-in and a waitlist seat, writes nothing, and the same key books once it accepts", async () => {
    const v = await makeVenue();
    const entry = await addWaiting(v, v.write);
    await setEnabled(v, false);
    const before = await written(v.id);
    const key = crypto.randomUUID();
    const guest = { name: "Eva Sanz", contact: "eva@example.com" };
    for (const who of [v.write, v.admin, { ...v.write, "x-opencovers-channel": "mcp" }]) {
      await notAccepting(create(v, who, booking("21:00", { guest }), key));
      await notAccepting(walkIn(v, who));
      await notAccepting(seat(v, who, entry));
    }
    // A slot that breaks another rule says the same: no time of this venue is bookable.
    await notAccepting(create(v, v.write, booking("21:07")));
    expect(await written(v.id)).toEqual(before);
    await refused(create(v, v.read), "forbidden", 403);

    await setEnabled(v, true);
    expect((await ok(create(v, v.write, booking("21:00", { guest }), key))).status).toBe("booked");
    expect((await ok(seat(v, v.write, entry))).status).toBe("seated");
  });

  it("lets a staff session create, walk in and seat as ever", async () => {
    const v = await makeVenue();
    const entry = await addWaiting(v, v.write);
    await setEnabled(v, false);
    expect((await ok(create(v, v.staff))).status).toBe("booked");
    expect((await ok(walkIn(v, v.staff))).status).toBe("seated");
    expect((await ok(seat(v, v.staff, entry))).status).toBe("seated");
  });

  it("answers a repeat of a key whose create, walk-in or seat succeeded", async () => {
    const v = await makeVenue();
    const entry = await addWaiting(v, v.write);
    const keys = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const send3 = () => [create(v, v.write, booking(), keys[0]), walkIn(v, v.write, keys[1]), seat(v, v.write, entry, keys[2])];
    const first: { id: string; version: number }[] = [];
    for (const res of send3()) first.push(await ok(res));
    await setEnabled(v, false);
    const before = await written(v.id);
    const again: { id: string; version: number }[] = [];
    for (const res of send3()) again.push(await ok(res));
    expect(again.map((r) => [r.id, r.version])).toEqual(first.map((r) => [r.id, r.version]));
    expect(await written(v.id)).toEqual(before);
  });

  it("leaves bookings already made to be read, modified, moved, cancelled and given a status", async () => {
    const v = await makeVenue();
    const a = await ok(create(v, v.write, booking("13:00")));
    const b = await ok(create(v, v.write, booking("15:00")));
    const entry = await addWaiting(v, v.write);
    await setEnabled(v, false);
    const one = (id: string, rest = "") => url(v, `/reservations/${id}${rest}`);

    expect((await ok(app.request(one(a.id), { headers: v.write }))).id).toBe(a.id);
    const moved = await ok(send(v.write, "POST", one(a.id, "/modify"), { time: "17:00", partySize: 4, version: a.version }));
    expect(moved).toMatchObject({ time: "17:00", partySize: 4, status: "booked" });
    expect((await onTheDay(DATE, () => ok(send(v.write, "POST", one(a.id, "/status"), { status: "seated" })))).status).toBe("seated");
    expect((await ok(send(v.write, "POST", one(b.id, "/cancel")))).status).toBe("cancelled");
    expect((await send(v.write, "POST", url(v, `/waitlist/${entry}/cancel`))).status).toBe(200);
    expect((await addWaiting(v, v.write)).length).toBeGreaterThan(0);
  });

  it("keeps a guest's self-service link and waitlist leave link working", async () => {
    const v = await makeVenue();
    const booked = await ok(publicCreate(v));
    const joinedEntry = await ok(publicJoin(v));
    await setEnabled(v, false);

    const link = { "X-Self-Service-Token": booked.selfServiceToken as string };
    expect((await ok(app.request("/v1/public/self-service", { headers: link }))).status).toBe("booked");
    const modified = await ok(send(link, "POST", "/v1/public/self-service/modify", { version: 1, partySize: 3 }));
    expect(modified.partySize).toBe(3);
    expect((await ok(send(link, "POST", "/v1/public/self-service/cancel"))).status).toBe("cancelled");

    const leave = { "X-Self-Service-Token": joinedEntry.waitlistToken as string };
    expect((await ok(send(leave, "POST", "/v1/public/waitlist-entry/leave"))).status).toBe("cancelled");
  });

  it("reads availability with nothing free and explains why, and answers a session and a move as ever", async () => {
    const v = await makeVenue();
    const held = await ok(create(v, v.write));
    const grid = async (who: Headers, extra = "") =>
      (await ok(app.request(url(v, `/availability?date=${DATE}&partySize=2${extra}`), { headers: who }))).availability;
    const explain = async (who: Headers, time: string, extra = "") =>
      ok(app.request(url(v, `/availability/explain?date=${DATE}&time=${time}&partySize=2${extra}`), { headers: who }));
    const open = await grid(v.write);
    const openMove = await grid(v.write, `&reservationId=${held.id}`);
    expect(open.all.some((s: { available: boolean }) => s.available)).toBe(true);
    await setEnabled(v, false);

    const nothing = { all: open.all.map((s: object) => ({ ...s, available: false })) };
    for (const who of [v.write, v.read, v.admin]) expect(await grid(who)).toEqual(nothing);
    expect(await grid(v.staff)).toEqual(open);
    expect(await grid(v.write, `&reservationId=${held.id}`)).toEqual(openMove);

    const reason = { code: "venue_not_accepting", message: expect.any(String), details: {} };
    expect(await explain(v.write, "18:00")).toMatchObject({ available: false, reasons: [reason], nearest: [] });
    const offGrid = await explain(v.read, "18:07");
    expect(offGrid.reasons.map((r: { code: string }) => r.code)).toEqual(["venue_not_accepting", "outside_hours"]);
    expect(offGrid.nearest).toEqual([]);
    expect(await explain(v.staff, "18:00")).toMatchObject({ available: true, reasons: [] });
    expect(await explain(v.write, "18:00", `&reservationId=${held.id}`)).toMatchObject({ available: true, reasons: [] });
  });

  it("holds one venue and leaves another alone", async () => {
    const closed = await makeVenue();
    const other = await makeVenue();
    await setEnabled(closed, false);
    await notAccepting(create(closed, closed.write));
    await ok(create(other, other.write));
  });
});

describe("a venue that is not accepting, for a guest (C108)", () => {
  const publicRoutes = (v: Venue) => [
    () => app.request(`/v1/public/${v.bookingKey}`),
    () => app.request(`/v1/public/${v.bookingKey}/availability?date=${DATE}&partySize=2`),
    () => app.request(`/v1/public/${v.bookingKey}/days?partySize=2`),
    () => publicCreate(v),
    () => publicJoin(v),
    () => send({}, "POST", `/v1/public/${v.bookingKey}/self-service/resend`, { email: "ana@example.com" }),
  ];

  it("reads every route of the booking key and the widget page as an unknown key", async () => {
    const v = await makeVenue();
    await setEnabled(v, false);
    const before = await written(v.id);
    for (const route of publicRoutes(v)) await refused(route(), "venue_not_found", 404);
    expect(await written(v.id)).toEqual(before);
    const page = await app.request(`/w/${v.bookingKey}`);
    const unknown = await app.request(`/w/pk_${"A".repeat(22)}`);
    expect([page.status, await page.text()]).toEqual([404, await unknown.text()]);

    // Online booking stays configured: turning the venue on is all it takes.
    await setEnabled(v, true);
    expect((await app.request(`/v1/public/${v.bookingKey}`)).status).toBe(200);
    await ok(publicCreate(v));
  });

  it("answers a repeat of a public create and of a waitlist join that succeeded", async () => {
    const v = await makeVenue();
    const [createKey, joinKey] = [crypto.randomUUID(), crypto.randomUUID()];
    const booked = await ok(publicCreate(v, createKey));
    const entry = await ok(publicJoin(v, joinKey));
    await setEnabled(v, false);
    const before = await written(v.id);

    const again = await ok(publicCreate(v, createKey));
    expect(again.reservation).toMatchObject({ date: booked.reservation.date, time: booked.reservation.time, status: "booked" });
    expect(again.selfServiceToken).toEqual(expect.any(String));
    expect((await ok(publicJoin(v, joinKey))).entry).toEqual(entry.entry);
    // A key of one kind of write does not open the other route.
    await refused(publicCreate(v, joinKey), "venue_not_found", 404);
    await refused(publicJoin(v, createKey), "venue_not_found", 404);
    expect(await written(v.id)).toEqual(before);
  });
});

/** Another session holding one of the venue's advisory locks until `release`. */
async function holdLock(name: string, mode: "" | "_shared" = "") {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query("begin");
  await client.query(`select pg_advisory_xact_lock${mode}(hashtextextended($1, 0))`, [name]);
  return {
    release: async () => {
      await client.query("rollback");
      await client.end();
    },
  };
}

describe("a config save and a booking at the same time (C108)", () => {
  const key = { channel: "api" as const, actor: PARK };
  const slot = { date: DATE, time: "21:00", partySize: 2 };

  it("does not answer a save that turns the venue off while a booking that read it as on is uncommitted", async () => {
    const v = await makeVenue();
    await installParkTrigger();
    const park = await holdPark();
    try {
      const inFlight = createReservation(db, v.id, { ...slot, origin: key }, crypto.randomUUID());
      await waitUntil(async () => (await parked()) === 1, "the booking to park before its commit");
      const save = setConfig(db, v.id, { enabled: false });
      expect(await settlesOrBlocks(save, 1)).toBe(false);
      await park.release();
      expect((await inFlight).ok).toBe(true);
      expect((await save).ok).toBe(true);
    } finally {
      await dropParkTrigger();
    }
    expect(await createReservation(db, v.id, { ...slot, origin: { channel: "api", actor: "a" } }, crypto.randomUUID())).toEqual({
      ok: false,
      code: "venue_not_accepting",
    });
  });

  it("refuses a booking that arrives while the save that turns the venue off is in flight", async () => {
    const v = await makeVenue();
    // The save takes the accepting lock and then waits for this one, so it is caught half done.
    const stuck = await holdLock(`overbooking:${v.id}`);
    const save = setConfig(db, v.id, { enabled: false, overbookingCeiling: 1 });
    await waitUntil(async () => (await blockedLocks()) === 1, "the save to wait");
    const late = createReservation(db, v.id, { ...slot, origin: { channel: "api", actor: "a" } }, crypto.randomUUID());
    expect(await settlesOrBlocks(late, 2)).toBe(false);
    await stuck.release();
    expect((await save).ok).toBe(true);
    expect(await late).toEqual({ ok: false, code: "venue_not_accepting" });
  });

  it("gives up with venue_busy and saves nothing when a booking holds on for 5 seconds", async () => {
    const v = await makeVenue();
    const booking = await holdLock(`accepting:${v.id}`, "_shared");
    try {
      await ok(create(v, v.write));
      const res = await send(v.admin, "PUT", url(v, "/config"), { enabled: false, leadTimeMinutes: 7 });
      expect([res.status, (await res.json()).code]).toEqual([503, "venue_busy"]);
    } finally {
      await booking.release();
    }
    expect(await ok(app.request(url(v, "/config"), { headers: v.admin }))).toMatchObject({ enabled: true, leadTimeMinutes: 0 });
  });

  it("never makes a staff booking wait for the switch", async () => {
    const v = await makeVenue();
    const saving = await holdLock(`accepting:${v.id}`);
    try {
      await ok(create(v, v.staff));
    } finally {
      await saving.release();
    }
  });
});

async function blockedLocks() {
  const { rows } = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from pg_locks where database = (select oid from pg_database where datname = current_database()) and locktype = 'advisory' and not granted`,
  );
  return rows[0].n;
}

describe("venues that are new, upgraded or demo sandboxes (C108, C6)", () => {
  it("starts a new venue off", async () => {
    const v = await makeVenue();
    const created = await ok(send(v.staff, "POST", "/v1/venues", { name: "Nueva", timezone: TZ }));
    await addKey(db, "new-venue-key", "agent", [created.venue.id], "write");
    expect(await ok(app.request(`/v1/venues/${created.venue.id}/config`, { headers: { apikey: "new-venue-key" } }))).toMatchObject({
      enabled: false,
    });
  });

  it("lets a venue on without a notice address save its other settings, and no more than that", async () => {
    const v = await makeVenue();
    await db.update(venues).set({ noticeAddress: "" }).where(eq(venues.id, v.id));
    const put = (body: unknown) => send(v.admin, "PUT", url(v, "/config"), body);
    expect(await ok(put({ leadTimeMinutes: 15 }))).toMatchObject({ enabled: true, noticeAddress: "", leadTimeMinutes: 15 });
    // The staff app sends both fields with every save.
    await ok(put({ enabled: true, noticeAddress: "" }));
    await ok(put({ enabled: false }));
    await refused(put({ enabled: true }), "notice_address_required", 409);
    await ok(put({ enabled: true, noticeAddress: NOTICE }));
    await refused(put({ noticeAddress: "" }), "notice_address_required", 409);
  });

  it("lets a key of a new demo sandbox book", async () => {
    vi.stubEnv("DEMO_MODE", "1");
    try {
      const id = crypto.randomUUID();
      await db.insert(user).values({ id, name: "V", email: `sandbox-${id}@example.com`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
      const { venueId } = await provisionSandbox(db, id);
      await addKey(db, "sandbox-integrator-key", "integrator", [venueId], "write");
      const res = await send({ apikey: "sandbox-integrator-key" }, "POST", `/v1/venues/${venueId}/reservations`, booking("13:30"));
      expect((await ok(res)).status).toBe("booked");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("what the instance supports (C97)", () => {
  const contract = readFileSync(path.resolve(import.meta.dirname, "../../../docs/contract/openapi.yaml"), "utf8");
  const version = /^info:\n(?: {2}.*\n)*? {2}version: (\S+)$/m.exec(contract)![1];
  const support = { contractVersion: version, capabilities: { enforcesEnabled: true, enforcesPrivacyNotice: true, acceptsRetentionDays: true, reportsMailSender: true, defaultsGuestEmail: true, reportsGuestDelay: true, acceptsBlockingYears: true } };

  it("says it to every role and a session, accepting or not, and ignores it in a PUT", async () => {
    const v = await makeVenue();
    for (const enabled of [true, false]) {
      await setEnabled(v, enabled);
      for (const who of [v.admin, v.write, v.read, v.staff]) {
        expect(await ok(app.request(url(v, "/config"), { headers: who }))).toMatchObject({ enabled, ...support });
      }
    }
    const saved = await ok(send(v.admin, "PUT", url(v, "/config"), { contractVersion: "9.9.9", capabilities: { enforcesEnabled: false, enforcesPrivacyNotice: false } }));
    expect(saved).toMatchObject(support);
  });
});
