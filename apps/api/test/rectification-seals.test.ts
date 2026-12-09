// ADR-0045, step 4 (C131): a modify that replaces or clears the note or `dietary` seals the previous value in the same
// transaction. Blocking is on with the development key. The off and demo cases are in blocking-off and blocking-demo.
import { createPrivateKey } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.PUBLIC_CHALLENGE_SECRET = "test-secret-for-rectification-seals";
  process.env.PUBLIC_POW_DIFFICULTY = "0";
  process.env.DIETARY = "on";
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { blockedData, events, reservations, services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { blocking, DEV_PRIVATE_KEY, openSealed } from "../src/lib/blocking";
import { challengeConfigFromEnv, issueChallenge, solve } from "../src/lib/public-challenge";
import { findLink } from "../src/lib/self-service";
import { saturdayAhead } from "./dates";

const devPrivate = createPrivateKey({ key: Buffer.from(DEV_PRIVATE_KEY, "base64"), format: "der", type: "pkcs8" });
const SATURDAY = saturdayAhead();
const config = challengeConfigFromEnv();
const NOTE = "zznoteoldmark window table";
const NEW_NOTE = "zznotenewmark quiet corner";
const DIET = { allergens: ["molluscs"], diets: ["kosher"], note: "zzdietoldmark onion", consented: true };
const NEW_DIET = { allergens: ["sesame"], diets: [], note: "zzdietnewmark", consented: true };

interface Venue {
  id: string;
  admin: string;
  writer: string;
  bookingKey: string;
}

let count = 0;
async function makeVenue(): Promise<Venue> {
  const id = `rect-${++count}`;
  await db.insert(venues).values({ enabled: true, id, name: `Casa ${count}`, timezone: "Europe/Madrid" });
  await db.insert(services).values({ venueId: id, name: "dinner", openStart: "20:00", openEnd: "23:00" });
  await db.insert(tables).values([0, 1, 2].map((i) => ({ id: `${id}-t${i}`, venueId: id, name: `T${i}`, seats: 4 })));
  const admin = `${id}-admin`;
  const writer = `${id}-writer`;
  await addKey(db, admin, `admin-${id}`, [id], "admin");
  await addKey(db, writer, `writer-${id}`, [id], "write");
  const res = await app.request(`/v1/venues/${id}/online-booking`, {
    method: "PUT",
    headers: { apikey: admin, "content-type": "application/json" },
    body: JSON.stringify({ enabled: true, privacyNoticeUrl: "https://casa.example.com/privacy" }),
  });
  if (res.status !== 200) throw new Error(`enable failed: ${await res.text()}`);
  return { id, admin, writer, bookingKey: (await res.json()).bookingKey };
}

/** A booking through the widget, so it has a self-service link. */
async function book(v: Venue, commentary?: string) {
  const challenge = issueChallenge(config, v.bookingKey, Date.now() - 10_000);
  const res = await app.request(`/v1/public/${v.bookingKey}/reservations`, {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({
      date: SATURDAY,
      time: "20:00",
      partySize: 2,
      guest: { name: "Ana García", contact: `ana${++count}@example.com` },
      ...(commentary === undefined ? {} : { commentary }),
      challenge,
      solution: solve(challenge),
    }),
  });
  if (res.status !== 200) throw new Error(`create failed: ${await res.text()}`);
  const { selfServiceToken } = await res.json();
  return { id: (await findLink(db, selfServiceToken))!.reservationId, token: selfServiceToken as string };
}

function staff(v: Venue, id: string, body: unknown, key: string = crypto.randomUUID()) {
  return app.request(`/v1/venues/${v.id}/reservations/${id}/modify`, {
    method: "POST",
    headers: { apikey: v.writer, "content-type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(body),
  });
}

function guest(token: string, body: unknown, key: string = crypto.randomUUID()) {
  return app.request("/v1/public/self-service/modify", {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": key, "X-Self-Service-Token": token },
    body: JSON.stringify(body),
  });
}

const row = async (id: string) => (await db.select().from(reservations).where(eq(reservations.id, id)))[0];

/** The venue's sealed rows, opened with the development private key. */
async function sealed(venueId: string) {
  const rows = await db.select().from(blockedData).where(eq(blockedData.venueId, venueId));
  return rows.map((r) => ({
    kind: r.subjectKind,
    subjectId: r.subjectId,
    reason: r.reason,
    values: openSealed(devPrivate, { venueId, subjectKind: r.subjectKind, subjectId: r.subjectId, reason: r.reason }, r.sealed) as Record<string, unknown>,
  }));
}

/** Every base table read as text: what a scan of a dump finds in clear. The sealed store holds ciphertext only. */
async function hitsInClear(needle: string): Promise<string[]> {
  const { rows } = await db.execute<{ table_name: string }>(
    sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
  );
  const hits: string[] = [];
  for (const { table_name } of rows) {
    const { rows: found } = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from ${sql.identifier(table_name)} t where t::text ilike ${`%${needle}%`}`,
    );
    if (found[0].n > 0) hits.push(table_name);
  }
  return hits;
}

const logged: unknown[][] = [];
const spies: { mockRestore(): void }[] = [];

beforeAll(async () => {
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    spies.push(vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args)));
  }
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE blocked_data, sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venue_online_booking, venues RESTART IDENTITY CASCADE`,
  );
  expect(blocking).toMatchObject({ on: true, development: true });
});

afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  delete process.env.DIETARY;
});

describe("a change of the note seals the old one (C131)", () => {
  it("seals the previous note of a staff modify and of a clear, and leaves it in clear nowhere", async () => {
    const v = await makeVenue();
    const { id } = await book(v, NOTE);
    expect((await staff(v, id, { commentary: NEW_NOTE })).status).toBe(200);
    expect((await row(id)).commentary).toBe(NEW_NOTE);
    expect(await sealed(v.id)).toEqual([{ kind: "reservation", subjectId: id, reason: "rectification", values: { commentary: NOTE } }]);

    expect((await staff(v, id, { commentary: "" })).status).toBe(200);
    expect((await row(id)).commentary).toBe("");
    const rows = await sealed(v.id);
    expect(rows.map((r) => r.values)).toEqual(expect.arrayContaining([{ commentary: NOTE }, { commentary: NEW_NOTE }]));
    expect(rows).toHaveLength(2);

    expect(await hitsInClear("zznoteoldmark")).toEqual([]);
    expect(await hitsInClear("zznotenewmark")).toEqual([]);
    expect(JSON.stringify(logged)).not.toContain("zznote");
  });

  it("seals the previous note of the guest's own modify", async () => {
    const v = await makeVenue();
    const { id, token } = await book(v, NOTE);
    const res = await guest(token, { version: 1, commentary: NEW_NOTE });
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain("zznoteoldmark");
    expect((await row(id)).commentary).toBe(NEW_NOTE);
    expect(await sealed(v.id)).toEqual([{ kind: "reservation", subjectId: id, reason: "rectification", values: { commentary: NOTE } }]);
    expect(await hitsInClear("zznoteoldmark")).toEqual([]);
  });

  it("seals nothing for a first note, the same note, a replay, or a change of another field", async () => {
    const v = await makeVenue();
    const { id } = await book(v);
    expect((await staff(v, id, { commentary: NOTE })).status).toBe(200);
    expect(await sealed(v.id)).toEqual([]);
    expect((await staff(v, id, { commentary: NOTE })).status).toBe(200);
    expect((await staff(v, id, { rating: 4 })).status).toBe(200);
    expect(await sealed(v.id)).toEqual([]);

    const key = crypto.randomUUID();
    expect((await staff(v, id, { commentary: NEW_NOTE }, key)).status).toBe(200);
    expect(await sealed(v.id)).toHaveLength(1);
    const version = (await row(id)).version;
    expect((await staff(v, id, { commentary: NEW_NOTE }, key)).status).toBe(200);
    expect(await sealed(v.id)).toHaveLength(1);
    expect((await row(id)).version).toBe(version);
  });
});

describe("a change of dietary seals the old value (C131)", () => {
  it("seals the previous value with its recordedAt and recordedBy, on a replace and on a clear", async () => {
    const v = await makeVenue();
    const { id } = await book(v);
    expect((await staff(v, id, { dietary: DIET })).status).toBe(200);
    expect(await sealed(v.id)).toEqual([]);
    const stored = (await row(id)).dietary!;
    expect(stored).toMatchObject({ allergens: ["molluscs"], note: "zzdietoldmark onion", recordedAt: expect.any(String) });

    expect((await staff(v, id, { dietary: NEW_DIET })).status).toBe(200);
    const afterReplace = await sealed(v.id);
    expect(afterReplace).toHaveLength(1);
    expect(afterReplace[0]).toMatchObject({ kind: "reservation", subjectId: id, reason: "rectification" });
    expect(afterReplace[0].values).toEqual({ dietary: JSON.parse(JSON.stringify(stored)) });

    expect((await staff(v, id, { dietary: null })).status).toBe(200);
    expect((await row(id)).dietary).toBeNull();
    const all = await sealed(v.id);
    expect(all).toHaveLength(2);
    expect(all.map((r) => (r.values.dietary as { note: string }).note).sort()).toEqual(["zzdietnewmark", "zzdietoldmark onion"]);

    expect(await hitsInClear("zzdietoldmark")).toEqual([]);
    expect(await hitsInClear("zzdietnewmark")).toEqual([]);
    expect(JSON.stringify(logged)).not.toContain("zzdiet");
  });

  it("keeps consentVersion in the sealed previous value", async () => {
    const v = await makeVenue();
    const { id } = await book(v);
    expect((await staff(v, id, { dietary: { ...DIET, consentVersion: "v1" } })).status).toBe(200);
    expect((await staff(v, id, { dietary: { ...DIET, consentVersion: "v2" } })).status).toBe(200);
    const rows = await sealed(v.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].values.dietary).toMatchObject({ consentVersion: "v1", recordedAt: expect.any(String) });
  });

  it("seals nothing for a first value, the same value, null with no value stored, or a replay", async () => {
    const v = await makeVenue();
    const { id } = await book(v);
    expect((await staff(v, id, { dietary: null })).status).toBe(200);
    expect((await staff(v, id, { dietary: DIET })).status).toBe(200);
    expect((await staff(v, id, { dietary: DIET })).status).toBe(200);
    expect(await sealed(v.id)).toEqual([]);

    const key = crypto.randomUUID();
    expect((await staff(v, id, { dietary: null }, key)).status).toBe(200);
    expect((await staff(v, id, { dietary: null }, key)).status).toBe(200);
    expect(await sealed(v.id)).toHaveLength(1);
  });

  it("seals the note and dietary of one modify in one row and writes no sealed value to an event", async () => {
    const v = await makeVenue();
    const { id } = await book(v, NOTE);
    expect((await staff(v, id, { dietary: DIET })).status).toBe(200);
    const res = await staff(v, id, { commentary: NEW_NOTE, dietary: NEW_DIET });
    expect(res.status).toBe(200);
    const rows = await sealed(v.id);
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0].values).sort()).toEqual(["commentary", "dietary"]);
    expect(rows[0].values.commentary).toBe(NOTE);
    const feed = JSON.stringify(await db.select().from(events).where(eq(events.venueId, v.id)));
    for (const mark of ["zznoteoldmark", "zzdietoldmark", "molluscs"]) expect(feed).not.toContain(mark);
  });
});

describe("a failure and the venue's isolation (C131)", () => {
  it("rolls the modify back when sealing fails, and applies it on the next try", async () => {
    const v = await makeVenue();
    const { id } = await book(v, NOTE);
    const before = await row(id);
    await db.execute(sql`create or replace function rect_refuse() returns trigger language plpgsql as $$
      begin raise exception 'sealing refused'; end $$`);
    await db.execute(sql.raw(`create trigger rect_refuse before insert on blocked_data for each row
      when (new.venue_id = '${v.id}') execute function rect_refuse()`));
    try {
      const res = await staff(v, id, { commentary: NEW_NOTE, dietary: DIET });
      expect(res.status).toBe(500);
    } finally {
      await db.execute(sql`drop trigger rect_refuse on blocked_data`);
    }
    const after = await row(id);
    expect(after.commentary).toBe(NOTE);
    expect(after.version).toBe(before.version);
    expect(await sealed(v.id)).toEqual([]);
    const feed = await db.select().from(events).where(eq(events.reservationId, id));
    expect(feed.map((e) => e.type)).not.toContain("modified");

    expect((await staff(v, id, { commentary: NEW_NOTE })).status).toBe(200);
    expect(await sealed(v.id)).toHaveLength(1);
  });

  it("seals under the reservation's own venue and a modify through another venue changes and seals nothing", async () => {
    const a = await makeVenue();
    const b = await makeVenue();
    const { id } = await book(a, NOTE);
    const res = await app.request(`/v1/venues/${b.id}/reservations/${id}/modify`, {
      method: "POST",
      headers: { apikey: b.writer, "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ commentary: NEW_NOTE }),
    });
    expect(res.status).toBe(404);
    expect((await row(id)).commentary).toBe(NOTE);
    expect(await sealed(a.id)).toEqual([]);
    expect(await sealed(b.id)).toEqual([]);
    expect((await staff(a, id, { commentary: NEW_NOTE })).status).toBe(200);
    expect(await sealed(a.id)).toHaveLength(1);
    expect(await sealed(b.id)).toEqual([]);
  });
});
