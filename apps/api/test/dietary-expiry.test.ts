// ADR-0067 (C82, C130): the allergies and diets of a booking go when it is cancelled, and seven nights after the night of
// the visit. Each value carries a mark of its own, so a search of every table says which bookings still hold one.
import { createPrivateKey } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.PUBLIC_CHALLENGE_SECRET = "test-secret-for-the-dietary-expiry";
  process.env.DIETARY = "on";
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { blockedData, emailOutbox, events, guests, reservations, services, tables, venues, waitlist } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { DEV_PRIVATE_KEY, openSealed } from "../src/lib/blocking";
import type { DietaryValue, StoredDietary } from "../src/lib/dietary";
import { startVenueExport } from "../src/lib/export";
import { cancelReservation, createReservation, modifyReservation, setStatus } from "../src/lib/reservations";
import { RETENTION_BATCH, runRetention } from "../src/lib/retention";
import { runScheduledRetention } from "../src/lib/retention-status";
import { mintLink } from "../src/lib/self-service";
import { addDays, localDateTime, nightOf, toTimestamp } from "../src/lib/time";
import { addWaitlist } from "../src/lib/waitlist";
import { owesBothMails } from "./email-outbox-rows";
import { drainRetentionFailures } from "./retention-failures";

const devPrivate = createPrivateKey({ key: Buffer.from(DEV_PRIVATE_KEY, "base64"), format: "der", type: "pkcs8" });
const DAY_CHANGE = "05:00";
/** 22:00 of the 16th in Auckland and 03:00 of the 16th in Los Angeles, where it is still the night of the 15th. */
const NOW = new Date("2027-06-16T10:00:00Z");
const ANA = "ana-expiry@example.com";
const MARK = /zzalg\d+z/g;

type Status = "booked" | "seated" | "attended" | "no_show";

function at(instant: Date) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(instant);
}

let counter = 0;
const key = () => `expiry-${++counter}`;
const ok = <T extends { ok: boolean }>(result: T) => {
  if (!result.ok) throw new Error(`refused: ${JSON.stringify(result)}`);
  return result as Extract<T, { ok: true }>;
};

async function makeVenue(timezone: string) {
  const id = `expiry-venue-${++counter}`;
  await db.insert(venues).values({ enabled: true, id, timezone, dayChangeTime: DAY_CHANGE });
  await db.insert(services).values({ venueId: id, name: "all", openStart: "00:00", openEnd: "24:00" });
  await db.insert(tables).values(Array.from({ length: 60 }, (_, i) => ({ id: `${id}-t${i}`, venueId: id, name: `T${i}`, seats: 4 })));
  const writer = `${id}-writer`;
  await addKey(db, writer, `writer-${id}`, [id], "write");
  const tonight = nightOf(NOW, DAY_CHANGE, timezone);
  let table = 0;

  /** A booking with an allergy of its own, on the calendar date `days` from the current night. */
  async function book(days: number, options: { time?: string; status?: Status; contact?: string } = {}) {
    const mark = `zzalg${++counter}z`;
    const dietary: DietaryValue = { allergens: ["peanuts"], diets: ["halal"], note: mark, consentVersion: "2026-12-a" };
    const { id: reservationId } = ok(
      await createReservation(
        db,
        id,
        {
          date: addDays(tonight, days),
          time: options.time ?? "13:00",
          durationMinutes: 90,
          partySize: 2,
          tableIds: [`${id}-t${table++}`],
          guestName: "Ana",
          guestContact: options.contact ?? ANA,
          dietary,
          origin: { channel: "staff", actor: null },
        },
        key(),
      ),
    );
    const status = options.status ?? "booked";
    const path = { booked: [], seated: ["seated"], attended: ["seated", "attended"], no_show: ["no_show"] } as const;
    for (const next of path[status]) ok(await setStatus(db, id, reservationId, next, key(), null));
    return { id: reservationId, mark };
  }

  const request = (method: string, path: string, body?: unknown, idem = key()) =>
    app.request(`/v1/venues/${id}${path}`, {
      method,
      headers: { apikey: writer, "content-type": "application/json", ...(method === "POST" ? { "Idempotency-Key": idem } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const cancel = async (reservationId: string) => void ok(await cancelReservation(db, id, reservationId, key(), null));
  return { id, timezone, tonight, book, request, cancel };
}

type Venue = Awaited<ReturnType<typeof makeVenue>>;
type Booking = Awaited<ReturnType<Venue["book"]>>;

const row = async (id: string) => (await db.select().from(reservations).where(eq(reservations.id, id)))[0];
const rows = () => db.select().from(reservations).orderBy(reservations.id);
const marksIn = (text: string) => [...new Set(text.match(MARK) ?? [])].sort();
const marksOf = (bookings: Booking[]) => bookings.map((b) => b.mark).sort();

/** The marks in clear in each table of the database that has any. */
async function marksByTable(): Promise<Record<string, string[]>> {
  const { rows: names } = await db.execute<{ name: string }>(
    sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
  );
  const found: Record<string, string[]> = {};
  for (const { name } of names) {
    const { rows: text } = await db.execute<{ row: string }>(sql`select t::text as row from ${sql.identifier(name)} t`);
    const marks = marksIn(text.map((r) => r.row).join("\n"));
    if (marks.length > 0) found[name] = marks;
  }
  return found;
}

/** What the blocked store holds of a venue, opened as the operator would (ADR-0045). */
async function sealed(venueId: string) {
  const held = await db.select().from(blockedData).where(eq(blockedData.venueId, venueId));
  return held.map((r) => ({
    kind: r.subjectKind,
    reason: r.reason,
    id: r.subjectId,
    values: openSealed(devPrivate, { venueId, subjectKind: r.subjectKind, subjectId: r.subjectId, reason: r.reason }, r.sealed) as {
      dietary: StoredDietary;
    },
  }));
}

async function exportText(venueId: string) {
  const started = await startVenueExport(db, venueId, null, { log: () => undefined });
  if (!started.ok) throw new Error("export not started");
  let text = "";
  for await (const chunk of started.run.chunks) text += chunk;
  return text;
}

/** Makes the database refuse to store a row of this venue in `table` while `run` lasts. */
async function withInsertsRefused(table: "blocked_data" | "events", venueId: string, run: () => Promise<void>) {
  await db.execute(sql`create or replace function expiry_refuse() returns trigger language plpgsql as $$
    begin raise exception 'insert refused'; end $$`);
  await db.execute(sql.raw(`create trigger expiry_refuse before insert on ${table} for each row
    when (new.venue_id = '${venueId}') execute function expiry_refuse()`));
  try {
    await run();
  } finally {
    await db.execute(sql.raw(`drop trigger expiry_refuse on ${table}`));
    await db.execute(sql`drop function expiry_refuse()`);
  }
}

beforeAll(migrateDb);
beforeEach(async () => {
  await db.execute(sql`TRUNCATE TABLE idempotency_keys, tombstones, events, venue_sequences, venues, api_keys RESTART IDENTITY CASCADE`);
  at(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(() => {
  delete process.env.DIETARY;
});

describe("what is left after a retention run", () => {
  it("is the allergy of each visit of the last six nights or to come, and nothing of the rest, in two time zones", async () => {
    const auckland = await makeVenue("Pacific/Auckland");
    const losAngeles = await makeVenue("America/Los_Angeles");
    expect([auckland.tonight, losAngeles.tonight]).toEqual(["2027-06-16", "2027-06-15"]);

    const kept = new Map<string, Booking[]>();
    const gone = new Map<string, Booking[]>();
    const cancelledNow: string[] = [];
    for (const v of [auckland, losAngeles]) {
      const past: Status[] = ["booked", "seated", "attended", "no_show"];
      const bookAll = async (days: number) => {
        const made: Booking[] = [];
        for (const status of past) made.push(await v.book(days, { status }));
        return made;
      };
      const stays = [
        ...(await bookAll(-6)),
        // 01:00 of the next date is still that night, and 04:59 is its last minute.
        await v.book(-5, { time: "01:00" }),
        await v.book(-1, { status: "no_show" }),
        await v.book(0, { time: "23:30" }),
        await v.book(1),
        await v.book(30),
        await v.book(30, { contact: "someone-else@example.com" }),
      ];
      const goes = [...(await bookAll(-7)), await v.book(-6, { time: "01:00" }), ...(await bookAll(-8)), await v.book(-60)];
      for (const days of [-8, -7, -6, 1, 30]) {
        const cancelled = await v.book(days);
        await v.cancel(cancelled.id);
        cancelledNow.push(cancelled.id);
        goes.push(cancelled);
        // One that an engine from before the rule cancelled: it kept the value.
        const older = await v.book(days);
        const { dietary } = await row(older.id);
        await v.cancel(older.id);
        await db.delete(blockedData).where(eq(blockedData.subjectId, older.id));
        await db.update(reservations).set({ dietary }).where(eq(reservations.id, older.id));
        goes.push(older);
      }
      kept.set(v.id, stays);
      gone.set(v.id, goes);
      ok(await addWaitlist(db, v.id, { partySize: 2, guestName: "Ana", guestContact: ANA }, key()));
      await owesBothMails(db, v.id, stays[0].id);
    }

    // One instant, 01:00 of the 10th in Auckland and 06:00 of the 9th in Los Angeles: seven nights ago there, six here.
    const shared = new Date("2027-06-09T13:00:00Z");
    for (const [v, list] of [[auckland, gone], [losAngeles, kept]] as const) {
      const { date, time } = localDateTime(shared, v.timezone);
      const days = Math.round((Date.parse(date) - Date.parse(v.tonight)) / 86_400_000);
      const booking = await v.book(days, { time });
      expect((await row(booking.id)).startsAt).toEqual(shared);
      list.get(v.id)!.push(booking);
    }

    const goneIds = new Set([...gone.values()].flat().map((b) => b.id));
    const before = await rows();
    const others = async () => ({
      guests: await db.select().from(guests).orderBy(guests.id),
      waitlist: await db.select().from(waitlist).orderBy(waitlist.id),
      mails: await db.select().from(emailOutbox).orderBy(emailOutbox.reservationId, emailOutbox.recipient),
      events: await db.select().from(events).orderBy(events.id),
    });
    const othersBefore = await others();
    expect(othersBefore.mails).toHaveLength(4);

    expect((await runRetention(db, NOW)).failures).toEqual([]);

    // The reservations differ in nothing but the values that went, and no other table changes.
    expect(await rows()).toEqual(before.map((r) => (goneIds.has(r.id) ? { ...r, dietary: null } : r)));
    expect(await others()).toEqual(othersBefore);
    expect(await marksByTable()).toEqual({ reservations: marksOf([...kept.values()].flat()) });

    for (const v of [auckland, losAngeles]) {
      expect(marksIn(await exportText(v.id))).toEqual(marksOf(kept.get(v.id)!));
      // The blocked store has each value that went, once and whole, and none of those that stay.
      const store = await sealed(v.id);
      expect(store.map((s) => s.values.dietary.note).sort()).toEqual(marksOf(gone.get(v.id)!));
      for (const s of store) {
        expect(s).toMatchObject({ kind: "reservation", reason: "retention" });
        expect(Object.keys(s.values)).toEqual(["dietary"]);
        expect(gone.get(v.id)!.find((b) => b.id === s.id)?.mark).toBe(s.values.dietary.note);
        const stored = before.find((r) => r.id === s.id)!.dietary;
        if (stored) expect(s.values.dietary).toEqual(stored);
        else expect(cancelledNow).toContain(s.id);
      }
      const read = async (path: string) => (await v.request("GET", path)).text();
      for (const b of kept.get(v.id)!) expect(marksIn(await read(`/reservations/${b.id}`))).toEqual([b.mark]);
      for (const b of gone.get(v.id)!) {
        expect(JSON.parse(await read(`/reservations/${b.id}`))).not.toHaveProperty("dietary");
        expect(marksIn(await read(`/reservations/${b.id}/trace`))).toEqual([]);
      }
      expect(marksIn(await read("/events?limit=1000"))).toEqual([]);
    }

    // A second run finds nothing more to do.
    const afterFirst = { rows: await rows(), sealed: await db.$count(blockedData) };
    expect((await runRetention(db, NOW)).failures).toEqual([]);
    expect({ rows: await rows(), sealed: await db.$count(blockedData) }).toEqual(afterFirst);
  });

  it.each(["Pacific/Auckland", "America/Los_Angeles"])("goes when the seventh night begins, and not a minute before, in %s", async (timezone) => {
    const v = await makeVenue(timezone);
    const visit = await v.book(-6, { time: "05:00" });
    const seventh = toTimestamp(addDays(v.tonight, 1), DAY_CHANGE, timezone);

    await runRetention(db, new Date(seventh.getTime() - 60_000));
    expect((await row(visit.id)).dietary?.note).toBe(visit.mark);
    await runRetention(db, seventh);
    expect((await row(visit.id)).dietary).toBeNull();
  });

  it("clears a backlog in batches, and the next run goes on where the last one stopped", async () => {
    const v = await makeVenue("Europe/Madrid");
    for (let i = 0; i < 5; i++) await v.book(-8);
    const ahead = await v.book(1);
    const left: number[] = [];
    for (let run = 0; run < 4; run++) {
      await runRetention(db, NOW, { size: 2, perRun: 1 });
      left.push((await marksByTable()).reservations.length);
    }
    expect(left).toEqual([4, 2, 1, 1]);
    expect((await row(ahead.id)).dietary?.note).toBe(ahead.mark);
  });

  it("clears 25 batches of 200 in one run, so a backlog does not go one batch an hour", async () => {
    expect(RETENTION_BATCH).toEqual({ size: 200, perRun: 25 });
    const v = await makeVenue("Europe/Madrid");
    for (let i = 0; i < 26; i++) await v.book(-8);
    await runRetention(db, NOW, { ...RETENTION_BATCH, size: 1 });
    expect((await marksByTable()).reservations).toHaveLength(1);
    expect(await sealed(v.id)).toHaveLength(25);
  });
});

describe("retention against other work", () => {
  it("seals and clears each value once when two runs meet", async () => {
    const v = await makeVenue("Europe/Madrid");
    const goes: Booking[] = [];
    for (let i = 0; i < 25; i++) goes.push(await v.book(-8));
    const ahead = await v.book(1);
    const batch = { size: 3, perRun: 25 };
    const results = await Promise.all([runRetention(db, NOW, batch), runRetention(db, NOW, batch), runRetention(db, NOW, batch)]);
    expect(results.flatMap((r) => r.failures)).toEqual([]);
    // A run that found rows held by another leaves them, so one more run takes what is left.
    await runRetention(db, NOW);
    expect(await marksByTable()).toEqual({ reservations: [ahead.mark] });
    expect((await sealed(v.id)).map((s) => s.values.dietary.note).sort()).toEqual(marksOf(goes));
  });

  it("neither waits for a booking that is being moved ahead nor clears it", async () => {
    const v = await makeVenue("Europe/Madrid");
    const visit = await v.book(-8);
    const other = await v.book(-8);
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked = () => {};
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const writer = db.transaction(async (tx) => {
      await tx.select().from(reservations).where(eq(reservations.id, visit.id)).for("update");
      locked();
      await released;
    });
    await isLocked;
    const moved = modifyReservation(db, v.id, visit.id, { date: addDays(v.tonight, 3), version: 1 }, key());
    expect((await runRetention(db, NOW)).failures).toEqual([]);
    expect(await marksByTable()).toEqual({ reservations: [visit.mark] });
    expect((await sealed(v.id)).map((s) => s.id)).toEqual([other.id]);
    release();
    await writer;
    ok(await moved);

    await runRetention(db, NOW);
    expect((await row(visit.id)).dietary?.note).toBe(visit.mark);
  });

  it("reports a value it could not seal, keeps it, goes on with the other venues, and takes it on the next run", async () => {
    const broken = await makeVenue("Europe/Madrid");
    const fine = await makeVenue("Europe/Madrid");
    const stuck = await broken.book(-8);
    await fine.book(-8);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const health = async () => (await app.request("/health/retention")).status;

    await withInsertsRefused("blocked_data", broken.id, () => runScheduledRetention(db));

    expect(drainRetentionFailures()).toEqual([{ venueId: broken.id, step: "allergies and diets" }]);
    expect(await marksByTable()).toEqual({ reservations: [stuck.mark] });
    expect(await health()).toBe(503);
    expect(logged).toHaveBeenCalledWith("retention step failed", { venueId: broken.id, step: "allergies and diets" }, expect.anything());
    expect(marksIn(JSON.stringify(logged.mock.calls))).toEqual([]);

    await runScheduledRetention(db);
    expect(await marksByTable()).toEqual({});
    expect(await sealed(broken.id)).toHaveLength(1);
    expect(await health()).toBe(200);
  });
});

describe("a cancel", () => {
  const cancels: Record<string, (v: Venue, id: string) => Promise<Response>> = {
    staff: (v, id) => v.request("POST", `/reservations/${id}/cancel`, {}, `cancel-${id}`),
    "the guest, with their link": async (v, id) => {
      const link = await db.transaction((tx) => mintLink(tx, v.id, id, new Date(NOW.getTime() + 40 * 86_400_000)));
      return app.request("/v1/public/self-service/cancel", {
        method: "POST",
        headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID(), "X-Self-Service-Token": link.token },
        body: "{}",
      });
    },
  };
  for (const [who, cancel] of Object.entries(cancels)) {
    it.each(["on", "off"])(`by ${who} clears and seals the allergy in the same write, and no other booking's, with the switch %s`, async (flag) => {
      const v = await makeVenue("Europe/Madrid");
      const booking = await v.book(5);
      const sameGuest = await v.book(6);
      const { dietary } = await row(booking.id);
      process.env.DIETARY = flag;
      try {
        const res = await cancel(v, booking.id);
        expect(res.status).toBe(200);
        expect(marksIn(await res.text())).toEqual([]);
      } finally {
        process.env.DIETARY = "on";
      }
      expect(await row(booking.id)).toMatchObject({ status: "cancelled", dietary: null, version: 2 });
      expect(await marksByTable()).toEqual({ reservations: [sameGuest.mark] });
      expect(await sealed(v.id)).toEqual([{ kind: "reservation", reason: "retention", id: booking.id, values: { dietary } }]);
      const feed = await db.select().from(events).where(eq(events.reservationId, booking.id)).orderBy(events.version);
      expect(feed.map((e) => [e.type, e.version])).toEqual([["created", 1], ["cancelled", 2]]);
    });
  }

  it("cannot be undone, and neither a repeat of its key nor a late retry of the create brings the allergy back", async () => {
    const v = await makeVenue("Europe/Madrid");
    const body = { date: addDays(v.tonight, 5), time: "13:00", partySize: 2, tables: [`${v.id}-t50`], dietary: { allergens: ["milk"], note: "zzalg0z", consented: true } };
    const created = await (await v.request("POST", "/reservations", body, "create-once")).json();
    expect(created.dietary.note).toBe("zzalg0z");
    const cancelled = await (await cancels.staff(v, created.id)).json();
    expect(cancelled.undoTo).toBeNull();

    expect((await v.request("POST", `/reservations/${created.id}/status/undo`, { version: cancelled.version })).status).toBe(409);
    expect((await cancels.staff(v, created.id)).status).toBe(200);
    const replayed = await (await v.request("POST", "/reservations", body, "create-once")).json();
    expect(replayed).toMatchObject({ id: created.id, status: "cancelled" });
    expect((await v.request("POST", `/reservations/${created.id}/modify`, { dietary: body.dietary })).status).toBe(409);
    expect(await marksByTable()).toEqual({});
    expect(await sealed(v.id)).toHaveLength(1);
  });

  it("that cannot seal the allergy cancels nothing, and works on the next try", async () => {
    const v = await makeVenue("Europe/Madrid");
    const booking = await v.book(5);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await withInsertsRefused("blocked_data", v.id, async () => {
      expect((await cancels.staff(v, booking.id)).status).toBe(500);
    });
    expect(await row(booking.id)).toMatchObject({ status: "booked", version: 1, dietary: { note: booking.mark } });
    expect((await cancels.staff(v, booking.id)).status).toBe(200);
    expect(await marksByTable()).toEqual({});
  });

  it("that fails after sealing the allergy leaves no sealed copy behind", async () => {
    const v = await makeVenue("Europe/Madrid");
    const booking = await v.book(5);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await withInsertsRefused("events", v.id, async () => {
      expect((await cancels.staff(v, booking.id)).status).toBe(500);
    });
    expect(await row(booking.id)).toMatchObject({ status: "booked", version: 1, dietary: { note: booking.mark } });
    expect(await sealed(v.id)).toEqual([]);

    expect((await cancels.staff(v, booking.id)).status).toBe(200);
    expect(await sealed(v.id)).toHaveLength(1);
  });
});
