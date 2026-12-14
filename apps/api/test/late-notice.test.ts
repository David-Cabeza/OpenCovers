// C123, C125: a guest's late notice is stored on a `booked` reservation and read by staff, and the engine acts on
// nothing. The acknowledgement (C124) and the MCP tool (C126) are later steps.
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
import { events, reservations, services, tableAllocations, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { auth } from "../src/lib/auth";
import { addMembership } from "../src/lib/memberships";
import { parseSelfServiceModify } from "../src/lib/public-booking";
import { runRetention } from "../src/lib/retention";
import { addDays, localDateTime, toTimestamp } from "../src/lib/time";
import { saturdayAhead } from "./dates";

const VENUE = "late-notice";
const OTHER = "late-other";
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
    headers: { ...credentials, "content-type": "application/json", "Idempotency-Key": key ?? `late-${++counter}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

const post = (path: string, body: unknown, who: Who = WRITE, key?: string) => call(VENUE, "POST", path, who, body, key);
const modify = (id: string, body: unknown, who: Who = WRITE, key?: string) =>
  post(`/reservations/${id}/modify`, body, who, key);
const get = (id: string) => call(VENUE, "GET", `/reservations/${id}`, WRITE);
const feed = async () => (await call(VENUE, "GET", "/events", WRITE)).body.events as any[];

async function booked(extra: object = {}, date = DATE, time = "21:00") {
  const res = await post("/reservations", { date, time, partySize: 2, tables: ["1"], ...extra });
  expect(res.status).toBe(200);
  return res.body as { id: string; version: number };
}

const NONE = { lateMinutes: null, lateReportedAt: null, lateAcknowledgedAt: null };

/** A booking that started an hour ago: the engine refuses to create one, so a future one is moved in the database. */
async function startedAnHourAgo() {
  const made = await booked();
  const startsAt = new Date(Date.now() - 3_600_000);
  const endsAt = new Date(startsAt.getTime() + 2 * 3_600_000);
  await db.update(reservations).set({ startsAt, endsAt }).where(eq(reservations.id, made.id));
  await db.update(tableAllocations).set({ startsAt, endsAt }).where(eq(tableAllocations.reservationId, made.id));
  return made;
}

const LATE_FIELD = /lateMinutes|lateReported|lateAcknowledged|late_/;

async function dump(except: string[] = []): Promise<string> {
  let out = "";
  for (const table of ["reservations", "table_allocations", "idempotency_keys", "events"].filter((t) => !except.includes(t))) {
    out += JSON.stringify((await db.execute(sql.raw(`SELECT t::text AS row FROM ${table} t ORDER BY 1`))).rows);
  }
  return out;
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 150));

describe("a modify with lateMinutes (C123)", () => {
  it("reads null on every staff read for a booking with no notice", async () => {
    const { id } = await booked();
    expect((await get(id)).body).toMatchObject(NONE);
    const agenda = await call(VENUE, "GET", `/agenda?date=${DATE}`, WRITE);
    expect(agenda.body.reservations[0]).toMatchObject(NONE);
  });

  it("stores a notice, sets the report time and answers with the three fields", async () => {
    const { id } = await booked({ guest: { name: "Ana", contact: "ana@example.com" } });
    await settled();
    mail.length = 0;
    const res = await modify(id, { lateMinutes: 15 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ lateMinutes: 15, lateAcknowledgedAt: null, version: 2, tables: ["1"], time: "21:00" });
    expect(Date.now() - Date.parse(res.body.lateReportedAt)).toBeLessThan(10_000);
    await settled();
    expect(mail).toHaveLength(0);
  });

  it("is on the read, the list, the search and the agenda", async () => {
    const { id } = await booked();
    await modify(id, { lateMinutes: 10 });
    const read = (await get(id)).body;
    expect(read.lateMinutes).toBe(10);
    const agenda = await call(VENUE, "GET", `/agenda?date=${DATE}`, READ);
    expect(agenda.body.reservations[0]).toMatchObject({ lateMinutes: 10, lateReportedAt: read.lateReportedAt });
    const night = await call(VENUE, "GET", `/agenda?night=${DATE}`, READ);
    expect(night.body.reservations[0].lateMinutes).toBe(10);
    const search = await call(VENUE, "GET", `/reservations/search?dateStart=${DATE}&dateEnd=${addDays(DATE, 1)}`, READ);
    expect(search.body.reservations[0].lateMinutes).toBe(10);
    const list = await call(VENUE, "GET", "/reservations", WRITE);
    expect(list.body.reservations.find((r: any) => r.id === id).lateMinutes).toBe(10);
  });

  it.each([[0], [31], [120], [-5], [1.5], ["10"], [true], [[10]], [{}]])("refuses %j and stores nothing", async (value) => {
    const { id } = await booked();
    const before = await dump();
    const res = await modify(id, { lateMinutes: value });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "invalid_request", details: { fields: [{ path: "lateMinutes", problem: "invalid" }] } });
    expect(await dump()).toBe(before);
  });

  it.each([[1], [30]])("accepts the limit %i", async (value) => {
    const { id } = await booked();
    expect((await modify(id, { lateMinutes: value })).body.lateMinutes).toBe(value);
  });

  it("refuses an arrival already past, names the field and stores no key", async () => {
    const { id } = await startedAnHourAgo();
    const before = await dump();
    const past = await modify(id, { lateMinutes: 30 });
    expect(past.status).toBe(400);
    expect(past.body.details.fields).toEqual([{ path: "lateMinutes", problem: "invalid" }]);
    expect(await dump()).toBe(before);
    const key = "past-then-ok";
    expect((await modify(id, { lateMinutes: 30 }, WRITE, key)).status).toBe(400);
    expect((await modify(id, { partySize: 3 }, WRITE, key)).status).toBe(200);
  });

  it("judges the arrival at the clock of the write: 10 at 20:15 fails and 20 succeeds for a 20:00 booking", async () => {
    const { id } = await booked({}, DATE, "20:00");
    vi.useFakeTimers({ now: new Date(toTimestamp(DATE, "20:15", "Europe/Madrid")), toFake: ["Date"] });
    const tooShort = await modify(id, { lateMinutes: 10 });
    expect(tooShort.status).toBe(400);
    expect(tooShort.body.details.fields).toEqual([{ path: "lateMinutes", problem: "invalid" }]);
    expect((await modify(id, { lateMinutes: 20 })).status).toBe(200);
  });

  it.each(["cancelled", "seated", "attended", "no_show"])("is an invalid transition on a %s reservation", async (status) => {
    const { id } = await booked();
    if (status === "cancelled") expect((await post(`/reservations/${id}/cancel`, undefined)).status).toBe(200);
    else if (status === "no_show") expect((await post(`/reservations/${id}/status`, { status })).status).toBe(200);
    else {
      expect((await post(`/reservations/${id}/status`, { status: "seated" })).status).toBe(200);
      if (status === "attended") expect((await post(`/reservations/${id}/status`, { status })).status).toBe(200);
    }
    const before = await dump();
    const res = await modify(id, { lateMinutes: 10 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("invalid_transition");
    expect(await dump()).toBe(before);
  });

  it("changes nothing and makes no version for the same value, or for null with no notice", async () => {
    const { id } = await booked();
    expect((await modify(id, { lateMinutes: null })).body.version).toBe(1);
    await modify(id, { lateMinutes: 10 });
    const before = await dump(["idempotency_keys"]);
    const same = await modify(id, { lateMinutes: 10 });
    expect(same.status).toBe(200);
    expect(same.body.version).toBe(2);
    // The key of a change that did nothing is stored (C2, C58); nothing else is written.
    expect(await dump(["idempotency_keys"])).toBe(before);
    expect((await feed()).filter((e) => e.type === "modified")).toHaveLength(1);
  });

  it("removes the notice with null and bumps the version once", async () => {
    const { id } = await booked();
    await modify(id, { lateMinutes: 10 });
    const res = await modify(id, { lateMinutes: null });
    expect(res.body).toMatchObject({ ...NONE, version: 3 });
  });

  it("replaces a value, sets a new report time and clears the acknowledgement", async () => {
    const { id } = await booked();
    await modify(id, { lateMinutes: 10 });
    await db.update(reservations).set({ lateAcknowledgedAt: new Date() }).where(eq(reservations.id, id));
    expect((await get(id)).body.lateAcknowledgedAt).not.toBeNull();
    const res = await modify(id, { lateMinutes: 20 });
    expect(res.body).toMatchObject({ lateMinutes: 20, lateAcknowledgedAt: null, version: 3 });
  });

  it("writes one modified event with changed [] and no value", async () => {
    const { id } = await booked();
    await modify(id, { lateMinutes: 17 });
    const modified = (await feed()).filter((e) => e.type === "modified" && e.reservationId === id);
    expect(modified).toHaveLength(1);
    expect(modified[0].changed).toEqual([]);
    expect(JSON.stringify(await feed())).not.toMatch(LATE_FIELD);
    expect(JSON.stringify(await db.select().from(events))).not.toMatch(LATE_FIELD);
  });

  it("sends no email with notifyGuest true, false or absent", async () => {
    const { id } = await booked({ guest: { name: "Ana", contact: "ana@example.com" } });
    await settled();
    mail.length = 0;
    await modify(id, { lateMinutes: 5, notifyGuest: true });
    await modify(id, { lateMinutes: 6, notifyGuest: false });
    await modify(id, { lateMinutes: 7 });
    await settled();
    expect(mail).toHaveLength(0);
  });

  it("keeps the notice for party size and tables, and applies a notice with a table change", async () => {
    const { id } = await booked();
    await modify(id, { lateMinutes: 10 });
    expect((await modify(id, { partySize: 3 })).body).toMatchObject({ lateMinutes: 10, partySize: 3 });
    expect((await modify(id, { tables: ["2"] })).body).toMatchObject({ lateMinutes: 10, tables: ["2"] });
    const both = await modify(id, { lateMinutes: 12, tables: ["3"] });
    expect(both.body).toMatchObject({ lateMinutes: 12, tables: ["3"], version: 5 });
  });

  it("clears the notice when the time moves, unless the body sends one", async () => {
    const { id } = await booked();
    const set = await modify(id, { lateMinutes: 10 });
    const moved = await modify(id, { time: "22:00", version: set.body.version });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ time: "22:00", ...NONE });

    const again = await modify(id, { lateMinutes: 10 });
    const withNotice = await modify(id, { time: "22:30", lateMinutes: 15, version: again.body.version });
    expect(withNotice.body).toMatchObject({ time: "22:30", lateMinutes: 15, lateAcknowledgedAt: null });

    const sameValue = await modify(id, { time: "23:00", lateMinutes: 15, version: withNotice.body.version });
    expect(sameValue.body).toMatchObject({ time: "23:00", lateMinutes: 15 });
  });

  it("judges a notice sent with a move against the new start", async () => {
    const { id } = await booked({}, DATE, "20:00");
    vi.useFakeTimers({ now: new Date(toTimestamp(DATE, "20:15", "Europe/Madrid")), toFake: ["Date"] });
    // 5 minutes after the old start is already past, 5 minutes after the new start is not.
    const res = await modify(id, { time: "22:00", lateMinutes: 5, version: 1 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ time: "22:00", lateMinutes: 5 });
  });

  it("answers a version conflict with reservation_changed and a matching version with 200", async () => {
    const { id } = await booked();
    const stale = await modify(id, { lateMinutes: 10, version: 7 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("reservation_changed");
    expect((await get(id)).body.lateMinutes).toBeNull();
    expect((await modify(id, { lateMinutes: 10, version: 1 })).body.version).toBe(2);
  });

  it("returns the first result for a repeated key and applies nothing", async () => {
    const { id } = await booked();
    const first = await modify(id, { lateMinutes: 10 }, WRITE, "late-repeat");
    const second = await modify(id, { lateMinutes: 10 }, WRITE, "late-repeat");
    expect(second.body.version).toBe(first.body.version);
    expect((await get(id)).body.version).toBe(2);
  });

  it("refuses a read key, accepts write and admin keys, and keeps another venue out", async () => {
    const { id } = await booked();
    const before = await dump();
    const read = await modify(id, { lateMinutes: 10 }, READ);
    expect(read.status).toBe(403);
    expect(read.body.code).toBe("forbidden");
    expect(await dump()).toBe(before);
    expect((await modify(id, { lateMinutes: 10 }, ADMIN)).status).toBe(200);
    const other = await call(OTHER, "POST", `/reservations/${id}/modify`, `${OTHER}-write`, { lateMinutes: 5 });
    expect(other.status).toBe(404);
    expect(other.body.code).toBe("reservation_not_found");
  });

  it("is open to a staff session with the write role and closed to read", async () => {
    const { id } = await booked();
    const signUp = async (role: "read" | "write") => {
      const res = await auth.api.signUpEmail({
        body: { name: "Staff", email: `late-${++counter}@example.com`, password: "password123" },
        asResponse: true,
      });
      const cookie = res.headers.get("set-cookie")!;
      const { user } = (await res.clone().json()) as { user: { id: string } };
      await addMembership(db, user.id, VENUE, role);
      return { cookie };
    };
    expect((await modify(id, { lateMinutes: 10 }, await signUp("read"))).status).toBe(403);
    expect((await modify(id, { lateMinutes: 10 }, await signUp("write"))).status).toBe(200);
  });

  it("is refused by a guest's modify through the link", () => {
    expect(parseSelfServiceModify({ version: 1, partySize: 3 })).not.toBeNull();
    expect(parseSelfServiceModify({ version: 1, partySize: 3, lateMinutes: 5 })).toBeNull();
  });
});

describe("the engine only stores the notice (C125)", () => {
  async function noticed() {
    const { id } = await booked();
    await modify(id, { lateMinutes: 10 });
    return id;
  }

  it("moves no table, changes no end and keeps the status", async () => {
    const { id } = await booked();
    const before = (await get(id)).body;
    const after = (await modify(id, { lateMinutes: 10 })).body;
    expect(after).toMatchObject({ status: "booked", tables: before.tables, time: before.time, date: before.date });
  });

  it.each(["seated", "no_show"])("clears the three fields on %s with one version and one event", async (status) => {
    const id = await noticed();
    const events = (await feed()).length;
    const res = await post(`/reservations/${id}/status`, { status });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status, version: 3, ...NONE });
    expect(await feed()).toHaveLength(events + 1);
  });

  it("clears the three fields on cancel", async () => {
    const id = await noticed();
    const res = await post(`/reservations/${id}/cancel`, undefined);
    expect(res.body).toMatchObject({ status: "cancelled", version: 3, ...NONE });
  });

  it("clears the three fields on erasure and in the retention job", async () => {
    const id = await noticed();
    const other = await booked({ guest: { name: "Bea", contact: "bea@example.com" }, tables: ["2"] });
    await modify(other.id, { lateMinutes: 5 });
    const guestId = (await get(other.id)).body.guest.guestId;
    const erased = await post("/erasure", { guestId }, ADMIN);
    expect(erased.status).toBe(200);
    expect((await get(other.id)).body).toMatchObject(NONE);
    expect((await db.select().from(reservations).where(eq(reservations.id, other.id)))[0].erased).toBe(true);
    expect((await get(id)).body.lateMinutes).toBe(10);

    // A reservation that the retention job anonymises holds no notice afterwards.
    const old = await booked({ guest: { name: "Old", contact: "old@example.com" }, tables: ["3"] });
    await modify(old.id, { lateMinutes: 5 });
    await db.update(venues).set({ retentionDays: 30 }).where(eq(venues.id, VENUE));
    await db
      .update(reservations)
      .set({ startsAt: new Date(Date.now() - 401 * 86_400_000), endsAt: new Date(Date.now() - 400 * 86_400_000), guestId: null })
      .where(eq(reservations.id, old.id));
    await runRetention(db, new Date());
    const row = (await db.select().from(reservations).where(eq(reservations.id, old.id)))[0];
    expect(row).toMatchObject({ erased: true, ...NONE });
  });

  it("reports the capability and the contract version", async () => {
    const config = await call(VENUE, "GET", "/config", ADMIN);
    expect(config.body.capabilities.reportsGuestDelay).toBe(true);
    expect(config.body.contractVersion).toBe("0.14.0");
  });

  it("holds no late field in the trace or the feed", async () => {
    const id = await noticed();
    const trace = await call(VENUE, "GET", `/reservations/${id}/trace`, WRITE);
    expect(JSON.stringify(trace.body)).not.toMatch(/late(Minutes|Reported|Acknowledged)/);
    expect(JSON.stringify(await feed())).not.toMatch(LATE_FIELD);
  });

  it("is refused by the database outside 1 to 30 and with an acknowledgement and no notice", async () => {
    const { id } = await booked();
    const set = (values: object) => db.update(reservations).set(values).where(eq(reservations.id, id));
    await expect(set({ lateMinutes: 31, lateReportedAt: new Date() })).rejects.toThrow();
    await expect(set({ lateMinutes: 0, lateReportedAt: new Date() })).rejects.toThrow();
    await expect(set({ lateMinutes: 5 })).rejects.toThrow();
    await expect(set({ lateAcknowledgedAt: new Date() })).rejects.toThrow();
  });
});
