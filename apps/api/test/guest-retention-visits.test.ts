// What keeps a guest from retention is a visit, and a cancelled booking is not one (C18, C61). Each case books and cancels
// through the route its channel uses and never writes `last_visit_at`, so it sees the date the engine itself leaves.
import pg from "pg";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.PUBLIC_CHALLENGE_SECRET = "test-secret-for-the-guest-visits";
  process.env.PUBLIC_POW_DIFFICULTY = "0";
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { guests, reservations, services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { auth } from "../src/lib/auth";
import { addMembership } from "../src/lib/memberships";
import { challengeConfigFromEnv, issueChallenge, solve } from "../src/lib/public-challenge";
import { runRetention } from "../src/lib/retention";
import { addDays, localDateTime } from "../src/lib/time";
import { holdPark, parked, waitUntil } from "./event-park";

const DAY_MS = 86_400_000;
const PERIOD_MS = 400 * DAY_MS;
const LONG_AGO = "2024-01-10";
const AHEAD = addDays(localDateTime(new Date(), "Europe/Madrid").date, 30);
const challengeConfig = challengeConfigFromEnv();

type Headers = Record<string, string>;
let count = 0;
let table = 0;

async function makeVenue() {
  const id = `gv-${++count}`;
  await db.insert(venues).values({ enabled: true, id, name: "Casa", timezone: "Europe/Madrid", retentionDays: 400 });
  await db.insert(services).values({ venueId: id, name: "all", openStart: "00:00", openEnd: "24:00" });
  await db.insert(tables).values(Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, venueId: id, name: `T${i}`, seats: 4 })));
  await addKey(db, `${id}-admin`, "admin", [id], "admin");
  await addKey(db, `${id}-write`, "agent", [id], "write");
  return id;
}

const admin = (venueId: string): Headers => ({ apikey: `${venueId}-admin` });
const agent = (venueId: string): Headers => ({ apikey: `${venueId}-write`, "X-OpenCovers-Channel": "mcp" });

async function staffSession(venueId: string): Promise<Headers> {
  const res = await auth.api.signUpEmail({
    body: { name: "Staff", email: `staff-${venueId}@example.com`, password: "password123" },
    asResponse: true,
  });
  const { user } = (await res.clone().json()) as { user: { id: string } };
  await addMembership(db, user.id, venueId, "write");
  return { Cookie: res.headers.get("set-cookie") as string };
}

async function send(path: string, who: Headers, body: unknown = {}, method = "POST") {
  const res = await app.request(path, {
    method,
    headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID(), ...who },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} answered ${res.status}: ${await res.text()}`);
  return res.json();
}

async function book(venueId: string, date: string, contact: string, who = admin(venueId)): Promise<string> {
  const booking = { date, time: "20:00", partySize: 2, tables: [`t${++table % 12}`], guest: { name: "Ana", contact } };
  return (await send(`/v1/venues/${venueId}/reservations`, who, booking)).id;
}

const cancel = (venueId: string, id: string, who = admin(venueId)) =>
  send(`/v1/venues/${venueId}/reservations/${id}/cancel`, who);

async function bookingRow(id: string) {
  return (await db.select().from(reservations).where(eq(reservations.id, id)))[0];
}

const emailsIn = async (venueId: string) =>
  (await db.select({ email: guests.email }).from(guests).where(eq(guests.venueId, venueId))).map((g) => g.email);

/** A guest whose only visit is long past, and the contact that a stranger knows. */
async function lapsedGuest(venueId: string) {
  const contact = `ana${++count}@example.com`;
  return { contact, visit: await book(venueId, LONG_AGO, contact) };
}

/** One run clears every guest of the venue and blanks every booking, the cancelled ones too. */
async function expectAllExpired(venueId: string, bookings: number) {
  await runRetention(db);
  expect((await emailsIn(venueId)).filter((email) => email !== null)).toEqual([]);
  const held = await db.select().from(reservations).where(eq(reservations.venueId, venueId));
  expect(held).toHaveLength(bookings);
  for (const row of held) expect(row).toMatchObject({ erased: true, guestName: "", guestContact: "", guestId: null });
}

/**
 * Runs `write` after the run has read whom to expire in the venue and before it locks them. No caller can hold that
 * window open, so the choosing statement is made to wait inside it.
 */
async function whileChoosing<T>(venueId: string, write: () => Promise<T>): Promise<T> {
  await db.execute(sql.raw(`create or replace function test_choosing_park() returns boolean language plpgsql as
    $$ begin perform pg_advisory_xact_lock_shared(4242); return true; end $$`));
  const query = pg.Query.prototype as unknown as { submit: (this: { text: string; values?: unknown[] }, c: unknown) => unknown };
  const submit = query.submit;
  query.submit = function (connection) {
    if (this.values?.includes(venueId) && /from "guests".*skip locked/s.test(this.text)) {
      this.text = this.text.replace(" where (", " where (test_choosing_park() and ");
    }
    return submit.call(this, connection);
  };
  const hold = await holdPark();
  try {
    const run = runRetention(db);
    await waitUntil(async () => (await parked()) > 0, "the run to stop while it chooses");
    const written = await write();
    await hold.release();
    expect((await run).failures).toEqual([]);
    return written;
  } finally {
    query.submit = submit;
    await db.execute(sql`drop function test_choosing_park()`);
  }
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venue_online_booking, venue_memberships, session, account, verification, "user", venues RESTART IDENTITY CASCADE`,
  );
});

describe("a cancelled booking does not keep a guest whose visits are past the period", () => {
  it("booked on the web and cancelled from the guest's link", async () => {
    const v = await makeVenue();
    const { bookingKey } = await send(
      `/v1/venues/${v}/online-booking`,
      admin(v),
      { enabled: true, privacyNoticeUrl: "https://casa.example.com/privacy" },
      "PUT",
    );
    const { contact } = await lapsedGuest(v);
    const challenge = issueChallenge(challengeConfig, bookingKey, Date.now() - 10_000);
    const { selfServiceToken } = await send(`/v1/public/${bookingKey}/reservations`, {}, {
      date: AHEAD, time: "20:00", partySize: 2, guest: { name: "Stranger", contact }, challenge, solution: solve(challenge),
    });
    await send("/v1/public/self-service/cancel", { "X-Self-Service-Token": selfServiceToken }, undefined);
    await expectAllExpired(v, 2);
  });

  it("booked and cancelled by staff", async () => {
    const v = await makeVenue();
    const staff = await staffSession(v);
    const { contact } = await lapsedGuest(v);
    const id = await book(v, AHEAD, contact, staff);
    await cancel(v, id, staff);
    await expectAllExpired(v, 2);
  });

  it("booked and cancelled by an agent", async () => {
    const v = await makeVenue();
    const { contact } = await lapsedGuest(v);
    const id = await book(v, AHEAD, contact, agent(v));
    await cancel(v, id, agent(v));
    await expectAllExpired(v, 2);
  });

  it("seated from the waitlist and cancelled", async () => {
    const v = await makeVenue();
    const { contact } = await lapsedGuest(v);
    const { entries } = await send(`/v1/venues/${v}/waitlist`, admin(v), { partySize: 2, guest: { name: "Ana", contact } });
    const { id } = await send(`/v1/venues/${v}/waitlist/${entries[0].id}/seat`, admin(v));
    await cancel(v, id);
    await expectAllExpired(v, 2);
  });

  it("moved to the guest by a merge", async () => {
    const v = await makeVenue();
    const { visit } = await lapsedGuest(v);
    const id = await book(v, AHEAD, "twin@example.com");
    await cancel(v, id);
    const [target, source] = [(await bookingRow(visit)).guestId, (await bookingRow(id)).guestId];
    await send(`/v1/venues/${v}/guests/${source}/merge`, admin(v), { intoGuestId: target });
    await expectAllExpired(v, 2);
  });

  it("given back by an unmerge, to both guests", async () => {
    const v = await makeVenue();
    const [a, b] = [await lapsedGuest(v), await lapsedGuest(v)];
    const [target, source] = [(await bookingRow(a.visit)).guestId, (await bookingRow(b.visit)).guestId];
    await send(`/v1/venues/${v}/guests/${source}/merge`, admin(v), { intoGuestId: target });
    const ids = [await book(v, AHEAD, a.contact), await book(v, AHEAD, b.contact)];
    for (const id of ids) await cancel(v, id);
    await send(`/v1/venues/${v}/guests/${source}/unmerge`, admin(v));
    expect((await bookingRow(ids[1])).guestId).toBe(source);
    await expectAllExpired(v, 4);
  });
});

describe("no guest goes before their time", () => {
  it.each(["booked", "attended", "no_show"])("keeps a %s booking's guest until it ended the whole period ago", async (status) => {
    const v = await makeVenue();
    const { contact } = await lapsedGuest(v);
    const id = await book(v, "2025-03-01", contact);
    for (const step of { booked: [], attended: ["seated", "attended"], no_show: ["no_show"] }[status] as string[]) {
      await send(`/v1/venues/${v}/reservations/${id}/status`, admin(v), { status: step });
    }
    await cancel(v, await book(v, AHEAD, contact));
    const due = (await bookingRow(id)).endsAt.getTime() + PERIOD_MS;

    await runRetention(db, new Date(due));
    expect(await emailsIn(v)).toEqual([contact]);
    await runRetention(db, new Date(due + 1));
    expect(await emailsIn(v)).toEqual([null]);
  });

  it("keeps a guest with a booking ahead when another one is cancelled", async () => {
    const v = await makeVenue();
    const { contact } = await lapsedGuest(v);
    await book(v, AHEAD, contact);
    await cancel(v, await book(v, AHEAD, contact));
    await runRetention(db);
    expect(await emailsIn(v)).toEqual([contact]);
  });

  it("keeps both guests of an unmerge while each holds a visit inside the period", async () => {
    const v = await makeVenue();
    const [a, b] = [await book(v, AHEAD, "a@example.com"), await book(v, AHEAD, "b@example.com")];
    const [target, source] = [(await bookingRow(a)).guestId, (await bookingRow(b)).guestId];
    await send(`/v1/venues/${v}/guests/${source}/merge`, admin(v), { intoGuestId: target });
    await runRetention(db);
    await send(`/v1/venues/${v}/guests/${source}/unmerge`, admin(v));
    await runRetention(db);
    expect((await emailsIn(v)).sort()).toEqual(["a@example.com", "b@example.com"]);
  });

  it("counts from the record when every booking was cancelled, and another cancelled booking does not restart it", async () => {
    const v = await makeVenue();
    const first = await book(v, AHEAD, "never@example.com");
    await cancel(v, first);
    const [{ createdAt }] = await db.select().from(guests).where(eq(guests.venueId, v));
    await cancel(v, await book(v, AHEAD, "never@example.com"));

    await runRetention(db, new Date(createdAt.getTime() + PERIOD_MS));
    expect(await emailsIn(v)).toEqual(["never@example.com"]);
    await runRetention(db, new Date(createdAt.getTime() + PERIOD_MS + 1));
    expect(await emailsIn(v)).toEqual([null]);
  });

  it("starts a new record for a guest who comes back after expiring, and a cancellation does not clear it", async () => {
    const v = await makeVenue();
    const { contact } = await lapsedGuest(v);
    await runRetention(db);
    await cancel(v, await book(v, AHEAD, contact));
    await runRetention(db);
    expect((await emailsIn(v)).sort()).toEqual([contact, null]);
  });

  it("keeps a guest whose booking commits while the run is choosing whom to expire", async () => {
    const v = await makeVenue();
    const { contact, visit } = await lapsedGuest(v);
    const id = await whileChoosing(v, () => book(v, AHEAD, contact));
    expect(await emailsIn(v)).toEqual([contact]);
    for (const kept of [visit, id]) expect(await bookingRow(kept)).toMatchObject({ erased: false, guestContact: contact });
  });

  it("keeps both guests when a recent one is merged into a lapsed one while the run is choosing", async () => {
    const v = await makeVenue();
    const { contact, visit } = await lapsedGuest(v);
    const recent = await book(v, AHEAD, "recent@example.com");
    const [target, source] = [(await bookingRow(visit)).guestId, (await bookingRow(recent)).guestId];
    await whileChoosing(v, () => send(`/v1/venues/${v}/guests/${source}/merge`, admin(v), { intoGuestId: target }));
    expect((await emailsIn(v)).sort()).toEqual([contact, "recent@example.com"].sort());
    for (const kept of [visit, recent]) expect(await bookingRow(kept)).toMatchObject({ erased: false, guestId: target });
  });
});
