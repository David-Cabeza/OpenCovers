// ADR-0045, step 3: erasure, retention and a blocklist removal seal what they clear, in the same transaction, and the
// retention job destroys each sealed row on its date (C129, C130, C132). Blocking is on with the development key.
import { randomUUID, createPrivateKey } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { blockedData, guestAudit, guestBlocklist, guests, reservations, services, tables, venues, waitlist } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { blocking, DEV_PRIVATE_KEY, openSealed, type BlockedSubjectKind } from "../src/lib/blocking";
import { addToBlocklist, blocklistKeys, removeFromBlocklist } from "../src/lib/blocklist";
import { mergeGuest } from "../src/lib/guests";
import { createReservation } from "../src/lib/reservations";
import { runRetention } from "../src/lib/retention";
import { erase } from "../src/lib/venue";
import { addWaitlist } from "../src/lib/waitlist";
import { drainRetentionFailures } from "./retention-failures";

const devPrivate = createPrivateKey({ key: Buffer.from(DEV_PRIVATE_KEY, "base64"), format: "der", type: "pkcs8" });
const YEAR_MS = 365.25 * 86_400_000;

let seq = 0;
const unique = (what: string) => `${what}${++seq}x${randomUUID().slice(0, 6)}`;

async function seedVenue(retentionDays?: number) {
  const id = unique("blkv");
  await db.insert(venues).values({ id, timezone: "Europe/Madrid", retentionDays });
  await db.insert(services).values([{ venueId: id, name: "all", openStart: "00:00", openEnd: "24:00" }]);
  await db.insert(tables).values(Array.from({ length: 20 }, (_, i) => ({ id: String(i + 1), venueId: id, name: `T${i + 1}`, seats: 4 })));
  return id;
}

let tableTurn = 0;
async function book(venueId: string, date: string, guest: { name: string; contact?: string; note?: string; principal?: string }) {
  tableTurn = (tableTurn % 20) + 1;
  const res = await createReservation(
    db,
    venueId,
    {
      date,
      time: "21:00",
      durationMinutes: 120,
      partySize: 2,
      tableIds: [String(tableTurn)],
      guestName: guest.name,
      guestContact: guest.contact,
      commentary: guest.note,
      consent: "granted",
      rating: 4,
      ownerPrincipal: guest.principal,
    },
    unique("k"),
  );
  if (!res.ok) throw new Error(`booking failed: ${res.code}`);
  // Allergies straight into the row, so the test does not depend on the DIETARY flag.
  const dietary = { allergens: ["peanuts"], diets: [], note: unique("anafilaxia"), recordedAt: "2026-01-01T10:00:00.000Z", recordedBy: "staff" };
  await db.update(reservations).set({ dietary: dietary as never }).where(eq(reservations.id, res.id));
  return res.id;
}

const SEALED_FIELDS = [
  "guestName",
  "guestContact",
  "contactKey",
  "guestId",
  "guestLocale",
  "consent",
  "consentRecordedAt",
  "rating",
  "ratingRecordedAt",
  "commentary",
  "dietary",
  "reconfirmation",
  "reconfirmationRecordedAt",
  "lateMinutes",
  "lateReportedAt",
  "lateAcknowledgedAt",
] as const;

/** A reservation's personal fields as JSON gives them back, the shape a sealed row opens to. */
async function reservationValues(id: string) {
  const [row] = await db.select().from(reservations).where(eq(reservations.id, id));
  return JSON.parse(JSON.stringify(Object.fromEntries(SEALED_FIELDS.map((f) => [f, row[f]]))));
}

/** The venue's sealed rows, opened with the development private key, by `kind:subjectId`. */
async function opened(venueId: string) {
  const rows = await db.select().from(blockedData).where(eq(blockedData.venueId, venueId));
  return new Map(
    rows.map((r) => [
      `${r.subjectKind}:${r.subjectId}`,
      {
        reason: r.reason,
        destroyAfter: r.destroyAfter,
        values: openSealed(devPrivate, { venueId, subjectKind: r.subjectKind, subjectId: r.subjectId, reason: r.reason }, r.sealed),
      },
    ]),
  );
}

const kinds = async (venueId: string) =>
  (await db.select().from(blockedData).where(eq(blockedData.venueId, venueId))).map((r) => r.subjectKind).sort();

/** Every base table of the database, read as text: what a scan of a dump would find in clear. */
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

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE blocked_data, guest_blocklist, membership_audit, sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
  expect(blocking).toMatchObject({ on: true, development: true });
});

describe("erasure seals what it clears (C129)", () => {
  it("seals each reservation, guest, merge and waitlist entry whole, and leaves no value in clear", async () => {
    const v = await seedVenue();
    const name = unique("Zuleika");
    const email = `${unique("zul")}@example.com`;
    const otherEmail = `${unique("zul-alt")}@example.com`;
    const note = unique("ventana");
    const first = await book(v, "2026-11-12", { name, contact: email, note });
    const second = await book(v, "2026-11-14", { name, contact: email });
    const absorbed = await book(v, "2026-11-15", { name: `${name} B`, contact: otherEmail });
    const [root] = await db.select().from(reservations).where(eq(reservations.id, first));
    const [source] = await db.select().from(reservations).where(eq(reservations.id, absorbed));
    const merged = await mergeGuest(db, v, source.guestId as string, root.guestId as string, unique("m"), "admin");
    expect(merged.ok).toBe(true);
    const added = await addWaitlist(db, v, { partySize: 2, guestName: name, guestContact: email });
    if (!added.ok) throw new Error("waitlist add failed");
    await db.update(waitlist).set({ consentAt: new Date("2026-11-01T10:00:00Z") }).where(eq(waitlist.id, added.id));

    const expected = new Map<string, unknown>();
    for (const id of [first, second, absorbed]) expected.set(`reservation:${id}`, await reservationValues(id));
    for (const g of await db.select().from(guests).where(eq(guests.venueId, v))) {
      expected.set(`guest:${g.id}`, { email: g.email, phone: g.phone, name: g.name });
    }
    const [mergeEntry] = await db.select().from(guestAudit).where(and(eq(guestAudit.venueId, v), eq(guestAudit.action, "merged")));
    expected.set(`merge_state:${mergeEntry.id}`, mergeEntry.priorState);
    expected.set(`waitlist:${added.id}`, { guestName: name, guestContact: email, contactKey: email, consentAt: "2026-11-01T10:00:00.000Z" });

    const before = Date.now();
    const result = await erase(db, v, root.guestId as string, undefined, "admin");
    expect(result).toMatchObject({ erasedReservations: 3, erasedGuests: 2, erasedWaitlistEntries: 1, blocklistEntriesKept: 0 });
    expect(result.blockedUntil).toBeInstanceOf(Date);
    const years = ((result.blockedUntil as Date).getTime() - before) / YEAR_MS;
    expect(years).toBeGreaterThan(2.99);
    expect(years).toBeLessThan(3.01);

    const sealed = await opened(v);
    expect([...sealed.keys()].sort()).toEqual([...expected.keys()].sort());
    for (const [key, row] of sealed) {
      expect(row.values, key).toEqual(expected.get(key));
      expect(row.reason).toBe("erasure");
      expect(row.destroyAfter.getTime()).toBe((result.blockedUntil as Date).getTime());
    }
    const dietaryNote = (expected.get(`reservation:${first}`) as { dietary: { note: string } }).dietary.note;
    for (const value of [name, email, otherEmail, note, dietaryNote]) expect(await hitsInClear(value), value).toEqual([]);
  });

  it("answers blockedUntil over HTTP, and null on a repeat that seals nothing more", async () => {
    const v = await seedVenue();
    await addKey(db, `admin-${v}`, `admin-${v}`, [v], "admin");
    const email = `${unique("http")}@example.com`;
    await book(v, "2026-11-12", { name: unique("Iker"), contact: email });
    const call = () =>
      app.request(`/v1/venues/${v}/erasure`, {
        method: "POST",
        headers: { apikey: `admin-${v}`, "content-type": "application/json" },
        body: JSON.stringify({ guestId: email }),
      });
    const res = await call();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { blockedUntil: string };
    const [row] = await db.select().from(blockedData).where(eq(blockedData.venueId, v)).limit(1);
    expect(body.blockedUntil).toBe(row.destroyAfter.toISOString());
    const count = (await kinds(v)).length;

    const again = await call();
    expect(await again.json()).toEqual({
      erasedReservations: 0,
      erasedGuests: 0,
      erasedWaitlistEntries: 0,
      blocklistEntriesKept: 0,
      possibleMatchesKept: 0,
      possibleMatches: [],
      blockedUntil: null,
    });
    expect((await kinds(v)).length).toBe(count);
  });

  it("seals the reservations and the guests an erasure by principal clears", async () => {
    const v = await seedVenue();
    const id = await book(v, "2026-11-12", { name: unique("Noa"), contact: `${unique("noa")}@example.com`, principal: unique("widget") });
    const [row] = await db.select().from(reservations).where(eq(reservations.id, id));
    const values = await reservationValues(id);
    const result = await erase(db, v, undefined, row.ownerPrincipal, "admin");
    expect(result).toMatchObject({ erasedReservations: 1, erasedGuests: 1 });
    expect(result.blockedUntil).not.toBeNull();
    const sealed = await opened(v);
    expect(sealed.get(`reservation:${id}`)?.values).toEqual(values);
    expect(sealed.get(`guest:${row.guestId}`)?.values).toMatchObject({ name: values.guestName });
    expect(await kinds(v)).toEqual(["guest", "reservation"]);
  });

  it("seals a waitlist entry reached by the contact fallback, and keeps the blocklist entry live and unsealed", async () => {
    const v = await seedVenue();
    const email = `${unique("wl")}@example.com`;
    const added = await addWaitlist(db, v, { partySize: 2, guestName: unique("Lia"), guestContact: email });
    if (!added.ok) throw new Error("waitlist add failed");
    const blocked = await addToBlocklist(db, blocklistKeys, v, "admin-user", { contact: email }, "no_show");
    expect(blocked.ok).toBe(true);
    const result = await erase(db, v, email, undefined, "admin");
    expect(result).toMatchObject({ erasedWaitlistEntries: 1, blocklistEntriesKept: 1 });
    expect(await kinds(v)).toEqual(["waitlist"]);
    expect(await db.select().from(guestBlocklist).where(eq(guestBlocklist.venueId, v))).toHaveLength(1);
  });

  it("clears nothing and seals nothing when sealing fails, and erases on the next call", async () => {
    const v = await seedVenue();
    const name = unique("Bea");
    const email = `${unique("bea")}@example.com`;
    const id = await book(v, "2026-11-12", { name, contact: email, note: "cumpleaños" });
    await db.execute(sql`create or replace function blk_refuse() returns trigger language plpgsql as $$
      begin raise exception 'sealing refused'; end $$`);
    await db.execute(sql.raw(`create trigger blk_refuse before insert on blocked_data for each row
      when (new.venue_id = '${v}') execute function blk_refuse()`));
    try {
      await expect(erase(db, v, email, undefined, "admin")).rejects.toThrow();
    } finally {
      await db.execute(sql`drop trigger blk_refuse on blocked_data`);
    }
    const [row] = await db.select().from(reservations).where(eq(reservations.id, id));
    expect(row).toMatchObject({ guestName: name, guestContact: email, commentary: "cumpleaños", erased: false });
    expect(await kinds(v)).toEqual([]);

    const result = await erase(db, v, email, undefined, "admin");
    expect(result).toMatchObject({ erasedReservations: 1, erasedGuests: 1 });
    expect(await kinds(v)).toEqual(["guest", "reservation"]);
  });

  it("never seals or reads another venue's data, and a row moved to another venue does not open", async () => {
    const here = await seedVenue();
    const there = await seedVenue();
    const email = `${unique("both")}@example.com`;
    const name = unique("Ona");
    await book(here, "2026-11-12", { name, contact: email });
    const kept = await book(there, "2026-11-12", { name, contact: email });
    await erase(db, here, email, undefined, "admin");
    expect(await kinds(there)).toEqual([]);
    const [row] = await db.select().from(reservations).where(eq(reservations.id, kept));
    expect(row).toMatchObject({ guestName: name, guestContact: email, erased: false });
    const [sealed] = await db.select().from(blockedData).where(eq(blockedData.venueId, here)).limit(1);
    expect(() =>
      openSealed(devPrivate, { venueId: there, subjectKind: sealed.subjectKind, subjectId: sealed.subjectId, reason: sealed.reason }, sealed.sealed),
    ).toThrow();
  });
});

describe("retention and a blocklist removal seal what they clear (C130)", () => {
  it("seals each step's subjects once, with reason retention, and a second run seals nothing more", async () => {
    const v = await seedVenue(30);
    const other = await seedVenue(30);
    const name = unique("Eva");
    const email = `${unique("eva")}@example.com`;
    const otherEmail = `${unique("eva-alt")}@example.com`;
    const linked = await book(v, "2024-01-10", { name, contact: email, note: unique("terraza") });
    const absorbed = await book(v, "2024-01-12", { name, contact: otherEmail });
    const [root] = await db.select().from(reservations).where(eq(reservations.id, linked));
    const [source] = await db.select().from(reservations).where(eq(reservations.id, absorbed));
    expect((await mergeGuest(db, v, source.guestId as string, root.guestId as string, unique("m"), "admin")).ok).toBe(true);
    const unlinkedNote = unique("nota");
    const unlinked = await book(v, "2024-02-10", { name: unique("Sin contacto"), note: unlinkedNote });
    const staffEntry = await addWaitlist(db, v, { partySize: 2, guestName: unique("Pau"), guestContact: `${unique("pau")}@example.com` });
    if (!staffEntry.ok) throw new Error("waitlist add failed");
    await db.update(waitlist).set({ createdAt: new Date("2024-01-01T10:00:00Z") }).where(eq(waitlist.id, staffEntry.id));
    const publicEntry = randomUUID();
    await db.insert(waitlist).values({
      id: publicEntry,
      venueId: v,
      partySize: 2,
      guestName: unique("Widget"),
      guestContact: `${unique("widget")}@example.com`,
      source: "widget",
      date: "2026-12-01",
      consentAt: new Date("2026-11-30T10:00:00Z"),
    });
    const entry = await addToBlocklist(db, blocklistKeys, v, "admin-user", { contact: email }, "conduct");
    if (!entry.ok) throw new Error("blocklist add failed");
    await db.update(guestBlocklist).set({ createdAt: new Date("2024-01-01T10:00:00Z") }).where(eq(guestBlocklist.venueId, v));
    const [blockRow] = await db.select().from(guestBlocklist).where(eq(guestBlocklist.venueId, v));
    const [mergeEntry] = await db.select().from(guestAudit).where(and(eq(guestAudit.venueId, v), eq(guestAudit.action, "merged")));

    const expected = new Map<string, unknown>([
      [`reservation:${linked}`, await reservationValues(linked)],
      [`reservation:${absorbed}`, await reservationValues(absorbed)],
      [`reservation:${unlinked}`, await reservationValues(unlinked)],
      [`merge_state:${mergeEntry.id}`, mergeEntry.priorState],
      [
        `blocklist:${blockRow.id}`,
        JSON.parse(
          JSON.stringify({
            kind: blockRow.kind,
            keyId: blockRow.keyId,
            hash: blockRow.hash,
            reason: blockRow.reason,
            createdBy: blockRow.createdBy,
            createdAt: blockRow.createdAt,
          }),
        ),
      ],
    ]);
    for (const g of await db.select().from(guests).where(eq(guests.venueId, v))) {
      expected.set(`guest:${g.id}`, { email: g.email, phone: g.phone, name: g.name });
    }
    for (const w of await db.select().from(waitlist).where(eq(waitlist.venueId, v))) {
      expected.set(`waitlist:${w.id}`, JSON.parse(JSON.stringify({ guestName: w.guestName, guestContact: w.guestContact, contactKey: w.contactKey, consentAt: w.consentAt })));
    }
    const untouched = await book(other, "2024-01-10", { name: unique("Otra"), contact: `${unique("otra")}@example.com` });
    await db.update(venues).set({ retentionDays: 3650 }).where(eq(venues.id, other));
    const { dietary } = await reservationValues(untouched);

    const result = await runRetention(db, new Date());
    expect(result.failures).toEqual([]);
    const sealed = await opened(v);
    expect([...sealed.keys()].sort()).toEqual([...expected.keys()].sort());
    for (const [key, row] of sealed) {
      expect(row.values, key).toEqual(expected.get(key));
      expect(row.reason).toBe("retention");
    }
    for (const value of [name, email, otherEmail, unlinkedNote]) expect(await hitsInClear(value), value).toEqual([]);
    // Inside its venue's period: only the allergies and diets go, seven days after the visit (ADR-0067).
    expect([...(await opened(other))].map(([key, row]) => [key, row.values])).toEqual([[`reservation:${untouched}`, { dietary }]]);
    const [kept] = await db.select().from(reservations).where(eq(reservations.id, untouched));
    expect(kept.erased).toBe(false);

    const count = sealed.size;
    expect((await runRetention(db, new Date())).failures).toEqual([]);
    expect((await opened(v)).size).toBe(count);
  });

  it("leaves a step to the next run when its sealing fails, and the other steps run", async () => {
    const v = await seedVenue(30);
    const name = unique("Gil");
    const id = await book(v, "2024-01-10", { name, contact: `${unique("gil")}@example.com` });
    const entry = await addWaitlist(db, v, { partySize: 2, guestName: unique("Wl"), guestContact: `${unique("wl")}@example.com` });
    if (!entry.ok) throw new Error("waitlist add failed");
    await db.update(waitlist).set({ createdAt: new Date("2024-01-01T10:00:00Z") }).where(eq(waitlist.id, entry.id));
    await db.execute(sql`create or replace function blk_refuse() returns trigger language plpgsql as $$
      begin raise exception 'sealing refused'; end $$`);
    await db.execute(sql.raw(`create trigger blk_refuse before insert on blocked_data for each row
      when (new.venue_id = '${v}' and new.subject_kind <> 'waitlist') execute function blk_refuse()`));
    try {
      const result = await runRetention(db, new Date());
      expect(result.failures).toEqual([
        { venueId: v, step: "guests" },
        { venueId: v, step: "allergies and diets" },
      ]);
      expect(drainRetentionFailures()).toEqual(result.failures);
    } finally {
      await db.execute(sql`drop trigger blk_refuse on blocked_data`);
    }
    const [row] = await db.select().from(reservations).where(eq(reservations.id, id));
    expect(row).toMatchObject({ guestName: name, erased: false });
    expect(await kinds(v)).toEqual(["waitlist"]);

    expect((await runRetention(db, new Date())).failures).toEqual([]);
    expect(await kinds(v)).toEqual(["guest", "reservation", "waitlist"]);
  });

  it("seals each subject once when two runs overlap", async () => {
    const v = await seedVenue(30);
    for (let i = 0; i < 6; i++) {
      await book(v, "2024-01-10", { name: unique("Max"), contact: `${unique("max")}@example.com` });
      const entry = await addWaitlist(db, v, { partySize: 2, guestName: unique("Wl"), guestContact: `${unique("wl")}@example.com` });
      if (!entry.ok) throw new Error("waitlist add failed");
    }
    await db.update(waitlist).set({ createdAt: new Date("2024-01-01T10:00:00Z") }).where(eq(waitlist.venueId, v));
    const batch = { size: 2, perRun: 10 };
    const runs = await Promise.all([runRetention(db, new Date(), batch), runRetention(db, new Date(), batch)]);
    expect(runs.flatMap((r) => r.failures)).toEqual([]);
    const rows = await db.select().from(blockedData).where(eq(blockedData.venueId, v));
    const subjects = rows.map((r) => `${r.subjectKind}:${r.subjectId}`);
    expect(new Set(subjects).size).toBe(subjects.length);
    expect(await kinds(v)).toEqual([...Array(6).fill("guest"), ...Array(6).fill("reservation"), ...Array(6).fill("waitlist")]);
  });

  it("seals an entry an admin removes from the blocklist", async () => {
    const v = await seedVenue();
    const added = await addToBlocklist(db, blocklistKeys, v, "admin-user", { contact: `${unique("bl")}@example.com` }, "other");
    if (!added.ok) throw new Error("blocklist add failed");
    const [entry] = await db.select().from(guestBlocklist).where(eq(guestBlocklist.venueId, v));
    const removed = await removeFromBlocklist(db, blocklistKeys, v, "admin-user", entry.id);
    expect(removed.ok).toBe(true);
    expect(removed).not.toHaveProperty("entry.hash");
    const sealed = await opened(v);
    expect(sealed.get(`blocklist:${entry.id}`)?.values).toEqual({
      kind: entry.kind,
      keyId: entry.keyId,
      hash: entry.hash,
      reason: "other",
      createdBy: "admin-user",
      createdAt: entry.createdAt.toISOString(),
    });
  });
});

describe("sealed rows are destroyed on their date (C132)", () => {
  it("deletes only the venue's rows past their date, in bounded batches, once", async () => {
    const v = await seedVenue();
    const later = await seedVenue();
    await db.update(venues).set({ blockingYears: 6 }).where(eq(venues.id, later));
    for (const venueId of [v, later]) {
      for (let i = 0; i < 3; i++) await book(venueId, "2026-11-12", { name: unique("Ana"), contact: `${unique("ana")}@example.com` });
      for (const r of await db.select().from(reservations).where(eq(reservations.venueId, venueId))) {
        await erase(db, venueId, r.guestContact, undefined, "admin");
      }
    }
    const [{ destroyAfter }] = await db.select().from(blockedData).where(eq(blockedData.venueId, v)).limit(1);
    expect(await kinds(v)).toHaveLength(6);

    await runRetention(db, new Date(destroyAfter.getTime() - 60_000));
    expect(await kinds(v)).toHaveLength(6);

    const past = new Date(destroyAfter.getTime() + 60_000);
    await runRetention(db, past, { size: 4, perRun: 1 });
    expect(await kinds(v)).toHaveLength(2);
    await runRetention(db, past);
    expect(await kinds(v)).toEqual([]);
    expect(await kinds(later)).toHaveLength(6);
  });
});
