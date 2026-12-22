import { createHash, createPrivateKey } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import {
  blockedData,
  events,
  guests,
  reservations,
  selfServiceLinks,
  services,
  tables,
  tombstones,
  venues,
  waitlist,
} from "../src/db/schema";
import { DEV_PRIVATE_KEY, openSealed } from "../src/lib/blocking";
import { mergeGuest } from "../src/lib/guests";
import { cancelReservation, createReservation, modifyReservation } from "../src/lib/reservations";
import { runRetention } from "../src/lib/retention";
import { mintLink, reissueLink } from "../src/lib/self-service";
import { erase } from "../src/lib/venue";
import { addWaitlist, seatWaitlist } from "../src/lib/waitlist";

// Erasure takes its locks in the order every other writer does: the reservation row, then its links, the
// waitlist entry before the guest. Each test races erasure against one of those writers for ROUNDS rounds
// and fails on a deadlock (Postgres aborts one side with 40P01 after `deadlock_timeout`, 1 s by default,
// and the call rejects), on any rejected call, or on a state erasure should have cleaned.

const ROUNDS = 20;
const CONTACT = "eva@example.com";

async function seedVenue(venueId: string) {
  await db.insert(venues).values({ id: venueId, timezone: "Europe/Madrid" });
  await db.insert(services).values([{ venueId, name: "dinner", openStart: "00:00", openEnd: "23:59" }]);
  await db.insert(tables).values([{ id: "1", venueId, name: "T1", seats: 2 }]);
}

async function seedBooking(venueId: string) {
  await seedVenue(venueId);
  const created = await createReservation(
    db,
    venueId,
    {
      date: "2026-11-12",
      time: "21:00",
      durationMinutes: 120,
      partySize: 2,
      tableIds: ["1"],
      guestName: "Eva",
      guestContact: CONTACT,
    },
    `${venueId}-create`,
  );
  if (!created.ok) throw new Error(`create failed: ${created.code}`);
  return created.id;
}

async function link(venueId: string, reservationId: string): Promise<string> {
  const issued = await db.transaction((tx) =>
    mintLink(tx, venueId, reservationId, new Date(Date.now() + 86_400_000)),
  );
  return issued.token.split(".")[0];
}

async function settled<T>(...calls: Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(calls);
  const failed = results.filter((r) => r.status === "rejected");
  const reasons = failed.map((r) => (r as PromiseRejectedResult).reason as { cause?: { code?: string } });
  expect(reasons.map((e) => `${e.cause?.code ?? "no sqlstate"}: ${String(e)}`)).toEqual([]);
  return results.map((r) => (r as PromiseFulfilledResult<T>).value);
}

async function leftovers(venueId: string, reservationId?: string) {
  return {
    guests: await db.select().from(guests).where(eq(guests.venueId, venueId)),
    waiting: await db.select().from(waitlist).where(eq(waitlist.venueId, venueId)),
    links: await db.select().from(selfServiceLinks).where(eq(selfServiceLinks.venueId, venueId)),
    live: await db
      .select()
      .from(reservations)
      .where(and(eq(reservations.venueId, venueId), eq(reservations.erased, false), sql`${reservations.guestContact} <> ''`)),
    row: reservationId
      ? (await db.select().from(reservations).where(eq(reservations.id, reservationId)))[0]
      : undefined,
  };
}

async function waiting(): Promise<number> {
  const r = await db.execute(
    sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
  );
  return Number((r.rows[0] as { n: number }).n);
}

async function until(done: () => Promise<boolean>) {
  // 5 seconds, times TEST_TIMEOUT_FACTOR: the lock-order check slows the writers it waits for.
  for (let i = 0; i < 200 * (Number(process.env.TEST_TIMEOUT_FACTOR) || 1); i++) {
    if (await done()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out waiting for the interleaving");
}

/** Holds one row's lock from a transaction of its own until `release` runs. */
async function holdRow(table: typeof waitlist | typeof reservations, venueId: string, rowId: string) {
  let release!: () => void;
  const hold = new Promise<void>((r) => (release = r));
  let held!: () => void;
  const locked = new Promise<void>((r) => (held = r));
  const tx = db.transaction(async (t) => {
    await t.select({ id: table.id }).from(table).where(and(eq(table.venueId, venueId), eq(table.id, rowId))).for("update");
    held();
    await hold;
  });
  await locked;
  return { release, done: tx };
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE blocked_data, sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
});

describe("erasure racing the writers that lock a reservation first", () => {
  it("settles a guest cancel and an erasure without a deadlock", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const venueId = `lock-cancel-${round}`;
      const id = await seedBooking(venueId);
      const linkId = await link(venueId, id);
      const [cancel, erased] = await settled(
        cancelReservation(db, venueId, id, `${venueId}-cancel`, null, { linkId, cutoffMinutes: -100_000_000 }),
        erase(db, venueId, CONTACT),
      );
      if (!cancel.ok) {
        expect(["self_service_link_invalid", "reservation_not_found"]).toContain(cancel.code);
      }
      expect(erased.erasedReservations).toBe(1);
      const left = await leftovers(venueId, id);
      expect(left.row?.erased).toBe(true);
      expect(left.links).toEqual([]);
      expect(left.guests).toEqual([]);
    }
  });

  it("settles a link reissue and an erasure without a deadlock", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const venueId = `lock-reissue-${round}`;
      const id = await seedBooking(venueId);
      await link(venueId, id);
      const [reissue, erased] = await settled(
        reissueLink(db, venueId, id, `${venueId}-reissue`),
        erase(db, venueId, CONTACT),
      );
      if (!reissue.ok) {
        expect(["reservation_not_found", "invalid_transition"]).toContain(reissue.code);
      }
      expect(erased.erasedReservations).toBe(1);
      const left = await leftovers(venueId, id);
      expect(left.row?.erased).toBe(true);
      expect(left.links).toEqual([]);
      expect(left.guests).toEqual([]);
    }
  });

  it("settles a waitlist seat and an erasure of the same guest without a deadlock", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const venueId = `lock-seat-${round}`;
      await seedVenue(venueId);
      const added = await addWaitlist(db, venueId, { partySize: 2, guestName: "Eva", guestContact: CONTACT });
      if (!added.ok) throw new Error("waitlist add failed");
      const [seat] = await settled(
        seatWaitlist(db, venueId, added.id, `${venueId}-seat`, null),
        erase(db, venueId, CONTACT),
      );
      if (!seat.ok) expect(seat.code).toBe("waitlist_entry_not_found");
      const left = await leftovers(venueId);
      expect(left.waiting).toEqual([]);
      expect(left.live).toEqual([]);
      expect(left.guests).toEqual([]);
    }
  });
});

describe("erasure racing a modify", () => {
  it("never writes an erased event with a version below the reservation's last", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const venueId = `lock-modify-${round}`;
      const id = await seedBooking(venueId);
      await settled(
        modifyReservation(db, venueId, id, { partySize: 1 }, `${venueId}-modify`),
        erase(db, venueId, CONTACT),
      );
      const feed = await db.select().from(events).where(eq(events.reservationId, id)).orderBy(events.id);
      const versions = feed.map((e) => e.version);
      expect(versions, feed.map((e) => `${e.type}:${e.version}`).join(" ")).toEqual([...versions].sort((a, b) => a - b));
      expect(feed.filter((e) => e.type === "erased")).toHaveLength(1);
    }
  });
});

describe("erasure racing guest retention", () => {
  it("settles a retention run and an erasure of the same guest without a deadlock", async () => {
    // Erasure locks the reservation, then waits on the waitlist entry held here. Retention then takes the guest
    // and wants the same reservation. When the entry frees, erasure wants the guest that retention holds.
    // runRetention walks every venue, so the ones earlier tests left would count against the wait below.
    await db.execute(sql`TRUNCATE TABLE venues, idempotency_keys CASCADE`);
    const venueId = "lock-retention";
    const id = await seedBooking(venueId);
    const added = await addWaitlist(db, venueId, { partySize: 2, guestName: "Eva", guestContact: CONTACT });
    if (!added.ok) throw new Error("waitlist add failed");
    const hold = await holdRow(waitlist, venueId, added.id);
    const before = await waiting();
    const erasing = erase(db, venueId, CONTACT);
    await until(async () => (await waiting()) > before);
    let retentionDone = false;
    const retention = runRetention(db, new Date(Date.now() + 10 * 365 * 86_400_000)).finally(() => (retentionDone = true));
    // Before the fix retention blocked on the reservation here, holding the guest.
    await until(async () => retentionDone || (await waiting()) > before + 1);
    hold.release();
    await settled(erasing, retention, hold.done);
    expect((await retention).failures).toEqual([]);
    const left = await leftovers(venueId, id);
    expect(left.row?.erased).toBe(true);
    expect(left.waiting).toEqual([]);
    expect(left.live).toEqual([]);
    expect(left.guests).toEqual([]);
  });
});

const devPrivate = createPrivateKey({ key: Buffer.from(DEV_PRIVATE_KEY, "base64"), format: "der", type: "pkcs8" });

/** A booking for the erased contact on a night of its own, so it never competes for a table. */
async function bookOnNight(venueId: string, night: number, contact = CONTACT) {
  const created = await createReservation(
    db,
    venueId,
    {
      date: new Date(Date.UTC(2026, 10, 13 + night)).toISOString().slice(0, 10),
      time: "21:00",
      durationMinutes: 120,
      partySize: 2,
      tableIds: ["1"],
      guestName: "Eva",
      guestContact: contact,
    },
    `${venueId}-night-${night}`,
  );
  if (!created.ok) throw new Error(`create failed: ${created.code}`);
  return created.id;
}

/**
 * One booking and one waitlist entry for the contact, and an erasure of it stopped between its two passes: it holds the
 * first booking's row and waits on the entry, so it does not hold the guest yet and a new booking goes through.
 */
async function erasureBetweenPasses(venueId: string, first: string, subject: string) {
  const added = await addWaitlist(db, venueId, { partySize: 2, guestName: "Eva", guestContact: CONTACT });
  if (!added.ok) throw new Error("waitlist add failed");
  const hold = await holdRow(waitlist, venueId, added.id);
  const before = await waiting();
  const erasing = erase(db, venueId, subject);
  erasing.catch(() => {});
  await until(async () => (await waiting()) > before);
  const resume = async () => {
    hold.release();
    await hold.done;
  };
  return { first, entry: added.id, erasing, resume };
}

async function waitingOnAReservation(): Promise<boolean> {
  const r = await db.execute(
    sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like '%from "reservations"%for update%'`,
  );
  return Number((r.rows[0] as { n: number }).n) > 0;
}

describe("erasure with a booking made between its two passes", () => {
  it.each([
    ["nobody else holds", false],
    ["another writer holds", true],
  ])("erases, counts, seals and hashes once a booking that %s", async (_, heldElsewhere) => {
    const venueId = `lock-late-${heldElsewhere}`;
    const first = await seedBooking(venueId);
    const run = await erasureBetweenPasses(venueId, first, CONTACT);
    const late = await bookOnNight(venueId, 0);
    const [guest] = await db.select().from(guests).where(eq(guests.venueId, venueId));
    const other = heldElsewhere ? await holdRow(reservations, venueId, late) : undefined;
    await run.resume();
    if (other) {
      await until(waitingOnAReservation);
      other.release();
      await other.done;
    }

    const erased = await run.erasing;

    expect(erased).toMatchObject({ erasedReservations: 2, erasedGuests: 1, erasedWaitlistEntries: 1 });
    expect(erased.blockedUntil).not.toBeNull();
    const ids = [first, late].sort();
    const rows = await db.select().from(reservations).where(eq(reservations.venueId, venueId)).orderBy(reservations.id);
    expect(rows.map((r) => [r.id, r.erased, r.guestName, r.guestContact, r.guestId])).toEqual(
      ids.map((id) => [id, true, "", "", null]),
    );
    const sealed = await db.select().from(blockedData).where(eq(blockedData.venueId, venueId));
    expect(sealed.map((r) => `${r.subjectKind}:${r.subjectId}`).sort()).toEqual(
      [`guest:${guest.id}`, ...ids.map((id) => `reservation:${id}`), `waitlist:${run.entry}`].sort(),
    );
    const copy = sealed.find((r) => r.subjectId === late)!;
    expect(
      openSealed(devPrivate, { venueId, subjectKind: copy.subjectKind, subjectId: late, reason: copy.reason }, copy.sealed),
    ).toMatchObject({ guestName: "Eva", guestContact: CONTACT, guestId: guest.id });
    const hashes = ids.map((id) => [id, createHash("sha256").update(id).digest("hex")]);
    const stones = await db.select().from(tombstones).where(eq(tombstones.venueId, venueId)).orderBy(tombstones.reservationId);
    expect(stones.map((t) => [t.reservationId, t.hash])).toEqual(hashes);
    const feed = await db.select().from(events).where(and(eq(events.venueId, venueId), eq(events.type, "erased")));
    expect(feed.map((e) => [e.reservationId, e.tombstoneHash]).sort()).toEqual(hashes);
    expect(await erase(db, venueId, CONTACT)).toMatchObject({ erasedReservations: 0, erasedGuests: 0, erasedWaitlistEntries: 0 });
  });

  it("settles against a merge of the guest and erases every booking of it", async () => {
    // A merge locks reservations by id, so the late booking has to sort before the one erasure holds. Seed until that
    // one has a high id, so a late one sorts before it at least every other try.
    let venueId = "";
    let first = "";
    for (let n = 0; first < "8"; n++) {
      venueId = `lock-late-merge-${n}`;
      first = await seedBooking(venueId);
    }
    const otherId = await bookOnNight(venueId, 0, "ana@example.com");
    const rows = await db.select().from(guests).where(eq(guests.venueId, venueId));
    const from = rows.find((g) => g.email === CONTACT)!.id;
    const into = rows.find((g) => g.email === "ana@example.com")!.id;
    const run = await erasureBetweenPasses(venueId, first, from);
    const late: string[] = [];
    for (let night = 1; !late.some((id) => id < first); night++) late.push(await bookOnNight(venueId, night));
    const before = await waiting();
    const merging = mergeGuest(db, venueId, from, into, `${venueId}-merge`, "test");
    merging.catch(() => {});
    await until(async () => (await waiting()) > before);
    await run.resume();

    const [erased, merged] = await settled<unknown>(run.erasing, merging);

    expect(merged).toMatchObject({ ok: true });
    expect(erased).toMatchObject({ erasedReservations: late.length + 1, erasedGuests: 1, erasedWaitlistEntries: 1 });
    const live = await db
      .select({ id: reservations.id, contact: reservations.guestContact })
      .from(reservations)
      .where(and(eq(reservations.venueId, venueId), eq(reservations.erased, false)));
    expect(live).toEqual([{ id: otherId, contact: "ana@example.com" }]);
    expect((await db.select().from(guests).where(eq(guests.venueId, venueId))).map((g) => g.id)).toEqual([into]);
  });
});

describe("erasure with a waitlist entry added between its two passes", () => {
  it("settles against a seat that holds the entry and wants the guest, and erases both entries", async () => {
    // A seat locks the entry, then the guest rows its walk-in touches. Erasure holds the guest when its second pass
    // reaches an entry added since the first, so waiting for that entry closes a cycle.
    const venueId = "lock-late-entry";
    const first = await seedBooking(venueId);
    const run = await erasureBetweenPasses(venueId, first, CONTACT);
    const added = await addWaitlist(db, venueId, { partySize: 2, guestName: "Eva", guestContact: CONTACT });
    if (!added.ok) throw new Error("waitlist add failed");

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: (pid: number) => void;
    const locked = new Promise<number>((r) => (held = r));
    const seating = db.transaction(async (t) => {
      await t.select({ id: waitlist.id }).from(waitlist).where(eq(waitlist.id, added.id)).for("update");
      held(Number((await t.execute(sql`select pg_backend_pid() as pid`)).rows[0].pid));
      await gate;
      await t.select({ id: guests.id }).from(guests).where(eq(guests.venueId, venueId)).for("update");
    });
    seating.catch(() => {});
    const pid = await locked;
    await run.resume();
    await until(async () => {
      const r = await db.execute(sql`select count(*)::int as n from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))`);
      return Number((r.rows[0] as { n: number }).n) > 0;
    });
    release();

    const [erased] = await settled(run.erasing, seating);
    expect(erased).toMatchObject({ erasedReservations: 1, erasedGuests: 1, erasedWaitlistEntries: 2 });
    const left = await leftovers(venueId, first);
    expect(left.waiting).toEqual([]);
    expect(left.guests).toEqual([]);
    const sealed = await db.select().from(blockedData).where(eq(blockedData.venueId, venueId));
    expect(sealed.filter((r) => r.subjectKind === "waitlist").map((r) => r.subjectId).sort()).toEqual(
      [run.entry, added.id].sort(),
    );
  });
});
