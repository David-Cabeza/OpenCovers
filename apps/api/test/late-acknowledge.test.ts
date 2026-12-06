// C124: only a staff session acknowledges a guest's late notice. Over HTTP, like the notice itself (C123).
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mail = vi.hoisted(() => [] as unknown[]);

vi.mock("../src/lib/mailer", async (original) => ({
  ...(await original<typeof import("../src/lib/mailer")>()),
  sendEmail: async (...message: unknown[]) => {
    mail.push(message);
  },
}));

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { reservations, services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { auth } from "../src/lib/auth";
import { addMembership } from "../src/lib/memberships";
import { saturdayAhead } from "./dates";

const VENUE = "late-ack";
const OTHER = "late-ack-other";
const WRITE = `${VENUE}-write`;
const READ = `${VENUE}-read`;
const ADMIN = `${VENUE}-admin`;
const DATE = saturdayAhead();
let counter = 0;

type Who = string | { cookie: string };

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  mail.length = 0;
  await db.execute(
    sql`TRUNCATE TABLE account, session, verification, "user", venue_memberships, sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
  for (const id of [VENUE, OTHER]) {
    await db.insert(venues).values({
      enabled: true,
      id,
      timezone: "Europe/Madrid",
      notificationsEnabled: true,
      resendApiKey: "re_test",
      fromEmail: "venue@example.invalid",
    });
    await db.insert(services).values({ venueId: id, name: "all", openStart: "00:00", openEnd: "24:00" });
    await db.insert(tables).values(["1", "2", "3"].map((t) => ({ id: t, venueId: id, name: t, seats: 4 })));
  }
  await addKey(db, WRITE, "writer", [VENUE], "write");
  await addKey(db, READ, "reader", [VENUE], "read");
  await addKey(db, ADMIN, "owner", [VENUE], "admin");
  await addKey(db, `${OTHER}-write`, "writer-other", [OTHER], "write");
});

afterEach(() => {
  vi.useRealTimers();
});

async function call(venue: string, method: string, path: string, who: Who, body?: unknown, key?: string) {
  const credentials = typeof who === "string" ? { apikey: who } : { Cookie: who.cookie };
  const res = await app.request(`/v1/venues/${venue}${path}`, {
    method,
    headers: { ...credentials, "content-type": "application/json", "Idempotency-Key": key ?? `ack-${++counter}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

const post = (path: string, body: unknown, who: Who = WRITE, key?: string) => call(VENUE, "POST", path, who, body, key);
const notice = (id: string, minutes: number | null) => post(`/reservations/${id}/modify`, { lateMinutes: minutes });
const ack = (id: string, body: unknown, who: Who, key?: string) =>
  post(`/reservations/${id}/late/acknowledge`, body, who, key);
const get = async (id: string) => (await call(VENUE, "GET", `/reservations/${id}`, WRITE)).body;
const feed = async () => (await call(VENUE, "GET", "/events", WRITE)).body.events as any[];

async function signUp(role: "read" | "write" | "admin", venue = VENUE): Promise<{ cookie: string }> {
  const res = await auth.api.signUpEmail({
    body: { name: "Staff", email: `ack-${++counter}@example.com`, password: "password123" },
    asResponse: true,
  });
  const cookie = res.headers.get("set-cookie")!;
  const { user } = (await res.clone().json()) as { user: { id: string } };
  await addMembership(db, user.id, venue, role);
  return { cookie };
}

/** A booking with a notice. Returns its id and version. */
async function noticed(minutes = 10, table = "1") {
  const made = await post("/reservations", { date: DATE, time: "21:00", partySize: 2, tables: [table] });
  expect(made.status).toBe(200);
  const res = await notice(made.body.id, minutes);
  expect(res.status).toBe(200);
  return { id: made.body.id as string, version: res.body.version as number };
}

describe("C124 the acknowledgement", () => {
  it("is set by a write session: the field, one version, one modified event with changed [] and no email", async () => {
    const { id, version } = await noticed();
    mail.length = 0;
    const before = (await feed()).length;
    const res = await ack(id, { version }, await signUp("write"), "ack-key-1");
    expect(res.status).toBe(200);
    expect(res.body.version).toBe(version + 1);
    expect(typeof res.body.lateAcknowledgedAt).toBe("string");
    expect(res.body.lateMinutes).toBe(10);
    expect((await get(id)).lateAcknowledgedAt).toBe(res.body.lateAcknowledgedAt);
    const events = (await feed()).slice(before);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "modified", reservationId: id, version: version + 1, changed: [] });
    expect(JSON.stringify(events)).not.toMatch(/late/i);
    expect(mail).toHaveLength(0);
  });

  it("is open to an admin session and closed to a read session", async () => {
    const { id, version } = await noticed();
    const read = await ack(id, { version }, await signUp("read"));
    expect(read.status).toBe(403);
    expect(read.body.code).toBe("forbidden");
    expect((await get(id)).lateAcknowledgedAt).toBeNull();
    expect((await ack(id, { version }, await signUp("admin"))).status).toBe(200);
  });

  it("fails forbidden for a key of every role and writes nothing", async () => {
    const { id, version } = await noticed();
    const before = JSON.stringify([await get(id), await feed()]);
    const keysBefore = (await db.execute(sql`SELECT count(*)::int AS n FROM idempotency_keys`)).rows[0] as any;
    for (const key of [READ, WRITE, ADMIN]) {
      const res = await ack(id, { version }, key);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("forbidden");
    }
    expect(JSON.stringify([await get(id), await feed()])).toBe(before);
    const keysAfter = (await db.execute(sql`SELECT count(*)::int AS n FROM idempotency_keys`)).rows[0] as any;
    expect(keysAfter.n).toBe(keysBefore.n);
  });

  it("fails forbidden for a key even when a session cookie comes with it", async () => {
    const { id, version } = await noticed();
    const { cookie } = await signUp("admin");
    const res = await app.request(`/v1/venues/${VENUE}/reservations/${id}/late/acknowledge`, {
      method: "POST",
      headers: { apikey: ADMIN, Cookie: cookie, "content-type": "application/json", "Idempotency-Key": "both" },
      body: JSON.stringify({ version }),
    });
    expect(res.status).toBe(403);
  });

  it("needs the Idempotency-Key and a body of exactly { version }", async () => {
    const { id, version } = await noticed();
    const who = await signUp("write");
    const path = `/v1/venues/${VENUE}/reservations/${id}/late/acknowledge`;
    const noKey = await app.request(path, {
      method: "POST",
      headers: { Cookie: who.cookie, "content-type": "application/json" },
      body: JSON.stringify({ version }),
    });
    expect(noKey.status).toBe(400);
    for (const body of [{}, { version: "2" }, { version: 0 }, { version, extra: 1 }, [version]]) {
      const res = await ack(id, body, who);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("invalid_request");
    }
    expect((await get(id)).lateAcknowledgedAt).toBeNull();
  });

  it("fails reservation_changed when the version is not the stored one, as after a newer notice", async () => {
    const { id, version } = await noticed(10);
    const who = await signUp("write");
    expect((await ack(id, { version }, who)).status).toBe(200);
    const newer = await notice(id, 20);
    expect(newer.body.lateAcknowledgedAt).toBeNull();
    const stale = await ack(id, { version }, who);
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("reservation_changed");
    const fresh = await ack(id, { version: newer.body.version }, who);
    expect(fresh.status).toBe(200);
    expect(fresh.body.lateMinutes).toBe(20);
    expect(fresh.body.lateAcknowledgedAt).not.toBeNull();
  });

  it("fails invalid_transition with no notice and for a booking that is not booked", async () => {
    const who = await signUp("write");
    const made = await post("/reservations", { date: DATE, time: "21:00", partySize: 2, tables: ["1"] });
    const none = await ack(made.body.id, { version: made.body.version }, who);
    expect(none.status).toBe(409);
    expect(none.body.code).toBe("invalid_transition");

    const { id } = await noticed(10, "2");
    const cancelled = await post(`/reservations/${id}/cancel`, {});
    expect(cancelled.status).toBe(200);
    const gone = await ack(id, { version: cancelled.body.version }, who);
    expect(gone.body.code).toBe("invalid_transition");
  });

  it("answers an acknowledged notice with 200, no change and no new version", async () => {
    const { id, version } = await noticed();
    const who = await signUp("write");
    const first = await ack(id, { version }, who);
    const before = (await feed()).length;
    const again = await ack(id, { version: first.body.version }, who);
    expect(again.status).toBe(200);
    expect(again.body.version).toBe(first.body.version);
    expect(again.body.lateAcknowledgedAt).toBe(first.body.lateAcknowledgedAt);
    expect(await feed()).toHaveLength(before);
    // The first version no longer matches: the acknowledgement made a version.
    expect((await ack(id, { version }, who)).body.code).toBe("reservation_changed");
  });

  it("returns the first result for a repeated key and applies nothing", async () => {
    const { id, version } = await noticed();
    const who = await signUp("write");
    const first = await ack(id, { version }, who, "same-key");
    const before = (await feed()).length;
    const repeat = await ack(id, { version }, who, "same-key");
    expect(repeat.status).toBe(200);
    expect(repeat.body).toEqual(first.body);
    expect(await feed()).toHaveLength(before);
    // The key of an acknowledged notice repeats too.
    const noop = await ack(id, { version: first.body.version }, who, "noop-key");
    expect((await ack(id, { version: first.body.version }, who, "noop-key")).body).toEqual(noop.body);
    // A key used for another reservation is refused.
    const other = await noticed(10, "2");
    expect((await ack(other.id, { version: other.version }, who, "same-key")).body.code).toBe("invalid_request");
  });

  it("shows the entry in the trace as a modify with the key, and no late field", async () => {
    const { id, version } = await noticed();
    const res = await ack(id, { version }, await signUp("write"), "trace-key");
    const trace = (await call(VENUE, "GET", `/reservations/${id}/trace`, WRITE)).body;
    const entry = trace.entries.find((e: any) => e.version === res.body.version);
    expect(entry).toMatchObject({ type: "modified", idempotencyKey: "trace-key", channel: "staff" });
    expect(entry.placement).toBeUndefined();
    expect(JSON.stringify(trace)).not.toMatch(/late(Minutes|Reported|Acknowledged)/);
  });

  it("fails reservation_not_found for a reservation of another venue and for an unknown id", async () => {
    const { id, version } = await noticed();
    const intruder = await signUp("write", OTHER);
    const other = await call(OTHER, "POST", `/reservations/${id}/late/acknowledge`, intruder, { version });
    expect(other.status).toBe(404);
    expect(other.body.code).toBe("reservation_not_found");
    const unknown = await ack("no-such-id", { version }, await signUp("write"));
    expect(unknown.body.code).toBe("reservation_not_found");
    expect((await get(id)).lateAcknowledgedAt).toBeNull();
  });

  it("changes only the acknowledgement and the version: no table, no status", async () => {
    const { id, version } = await noticed();
    const before = await get(id);
    const res = await ack(id, { version }, await signUp("write"));
    expect({ ...res.body, version: 0, lateAcknowledgedAt: null }).toEqual({ ...before, version: 0, lateAcknowledgedAt: null });
    const row = (await db.select().from(reservations).where(eq(reservations.id, id)))[0];
    expect(row.status).toBe("booked");
  });
});
