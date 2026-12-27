// ADR-0060, section 7: erasing a booking deletes the mails it owes, on request and by retention, in the erasure's own
// transaction. The rows are written by hand, because nothing in the engine writes one yet.
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { emailOutbox, reservations, services, tables, venues } from "../src/db/schema";
import { mergeGuest } from "../src/lib/guests";
import { createReservation } from "../src/lib/reservations";
import { runRetention } from "../src/lib/retention";
import { erase, type DbTx } from "../src/lib/venue";
import { outbox, owesBothMails, waitingMail } from "./email-outbox-rows";

const V = "eo-venue";
const OTHER = "eo-other";
const EVA = "eva@example.com";
const ANA = "ana@example.com";
let n = 0;

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE TABLE venues, idempotency_keys RESTART IDENTITY CASCADE`);
  for (const venueId of [V, OTHER]) {
    await db.insert(venues).values({ id: venueId, timezone: "Europe/Madrid" });
    await db.insert(services).values({ venueId, name: "all", openStart: "00:00", openEnd: "24:00" });
    await db.insert(tables).values(["1", "2", "3", "4"].map((id) => ({ id, venueId, name: id, seats: 4 })));
  }
});

async function book(venueId: string, guestContact: string, tableId = "1", date = "2027-03-12") {
  const made = await createReservation(
    db,
    venueId,
    { date, time: "20:00", durationMinutes: 60, partySize: 2, tableIds: [tableId], guestName: "G", guestContact },
    `eo-${++n}`,
  );
  if (!made.ok) throw new Error(made.code);
  return made.id;
}

const guestOf = async (id: string) => (await db.select().from(reservations).where(eq(reservations.id, id)))[0]!.guestId!;
const both = (...ids: string[]) => ids.flatMap((id) => [`${id}/guest`, `${id}/venue`]).sort();

async function waitingForALock(atLeast: number) {
  for (let i = 0; i < 400; i++) {
    const { rows } = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
    );
    if (rows[0]!.n >= atLeast) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("nobody waited for the lock");
}

/** Runs `write` in a transaction and leaves it open until `commit` is called. */
async function open(write: (tx: DbTx) => Promise<unknown>) {
  let commit!: () => void;
  const hold = new Promise<void>((r) => (commit = r));
  let written!: () => void;
  const ready = new Promise<void>((r) => (written = r));
  const done = db.transaction(async (tx) => {
    await write(tx);
    written();
    await hold;
  });
  await Promise.race([ready, done]);
  return { commit, done };
}

describe("erasing a person takes the mails they are owed", () => {
  it("deletes the guest's and the venue's mail of each booking, in any state, and nobody else's", async () => {
    const waits = await book(V, EVA, "1");
    const givenUp = await book(V, EVA, "2");
    const ana = await book(V, ANA, "3");
    const elsewhere = await book(OTHER, EVA);
    for (const id of [waits, ana]) await owesBothMails(db, V, id);
    await owesBothMails(db, OTHER, elsewhere);
    await db.insert(emailOutbox).values([
      waitingMail(V, givenUp, { state: "failed", finishedAt: new Date() }),
      waitingMail(V, givenUp, { recipient: "venue", state: "uncertain", inDoubt: true, finishedAt: new Date() }),
    ]);

    expect(await erase(db, V, EVA)).toMatchObject({ erasedReservations: 2, erasedGuests: 1 });
    expect(await outbox()).toEqual([...both(ana), ...both(elsewhere)].sort());
  });

  it("deletes them for a booking reached by its guest record and for one reached only by its contact", async () => {
    const linked = await book(V, EVA, "1");
    const byContact = await book(V, EVA, "2");
    await db.update(reservations).set({ guestId: null }).where(eq(reservations.id, byContact));
    await owesBothMails(db, V, linked);
    await owesBothMails(db, V, byContact);

    expect((await erase(db, V, await guestOf(linked))).erasedReservations).toBe(2);
    expect(await outbox()).toEqual([]);
  });

  it("deletes them when retention erases, linked to a guest record or not", async () => {
    const linked = await book(V, EVA, "1");
    const unlinked = await book(V, ANA, "2");
    const recent = await book(OTHER, EVA);
    await db.update(reservations).set({ guestId: null }).where(eq(reservations.id, unlinked));
    await db.update(venues).set({ retentionDays: 1000 }).where(eq(venues.id, OTHER));
    for (const id of [linked, unlinked]) await owesBothMails(db, V, id);
    await owesBothMails(db, OTHER, recent);

    await runRetention(db, new Date("2028-06-01T12:00:00Z"));

    const erased = await db.select({ id: reservations.id }).from(reservations).where(eq(reservations.erased, true));
    expect(erased.map((r) => r.id).sort()).toEqual([linked, unlinked].sort());
    expect(await outbox()).toEqual(both(recent));
  });

  it("keeps the mails when the erasure rolls back", async () => {
    const id = await book(V, EVA);
    await owesBothMails(db, V, id);
    await db.execute(sql`create function eo_refuse() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`);
    await db.execute(sql`create trigger eo_refuse before insert on events for each row execute function eo_refuse()`);
    try {
      await expect(erase(db, V, EVA)).rejects.toThrow();
    } finally {
      await db.execute(sql`drop trigger eo_refuse on events`);
      await db.execute(sql`drop function eo_refuse()`);
    }
    expect(await outbox()).toEqual(both(id));
  });
});

describe("an erasure that goes by the contact stored with each booking (ADR-0003)", () => {
  const TYPED = "612 34 56 78";
  const SPAIN = "+34612345678";
  const FRANCE = "+33612345678";

  async function owed(contact: string, tableId: string) {
    const id = await book(V, contact, tableId);
    await owesBothMails(db, V, id);
    return id;
  }
  const country = (phoneCountry: "ES" | "FR") => db.update(venues).set({ phoneCountry }).where(eq(venues.id, V));

  it("deletes the mails of a booking made while the person was merged into another guest, and none of the other's", async () => {
    const ana = await owed(ANA, "1");
    const eva = await guestOf(await owed(EVA, "2"));
    expect((await mergeGuest(db, V, eva, await guestOf(ana), "eo-merge", "test")).ok).toBe(true);
    const whileMerged = await owed(EVA, "3");
    expect(await guestOf(whileMerged)).toBe(await guestOf(ana));

    expect(await erase(db, V, eva)).toMatchObject({ erasedReservations: 2, possibleMatchesKept: 0 });
    expect(await outbox()).toEqual(both(ana));
  });

  it("deletes them for a booking older than the stored contact, whose text nobody can read, by the guest it links to", async () => {
    const old = await owed(EVA, "1");
    await db.update(reservations).set({ contactKey: null, guestContact: "call the hotel" }).where(eq(reservations.id, old));

    expect(await erase(db, V, await guestOf(old))).toMatchObject({ erasedReservations: 1, possibleMatchesKept: 0 });
    expect(await outbox()).toEqual([]);
  });

  it("deletes them for a contact nobody could read, by its text, stored as unread or older than that", async () => {
    await owed("call the hotel", "1");
    const old = await owed("call the hotel", "2");
    await db.update(reservations).set({ contactKey: null }).where(eq(reservations.id, old));
    const other = await owed("call the office", "3");

    const erased = await erase(db, V, undefined, undefined, "test", null, "call the hotel");
    expect(erased).toMatchObject({ erasedReservations: 2, possibleMatchesKept: 0 });
    expect(await outbox()).toEqual(both(other));
  });

  it("keeps them for the bookings that can be another person's, which stay and are counted", async () => {
    await country("FR");
    const french = await owed(TYPED, "1");
    await country("ES");
    const spanish = await owed(TYPED, "2");
    const words = await owed("Eva 612345678", "3");

    // Two bookings, their two guest records, and the one that nobody could read.
    expect(await erase(db, V, TYPED)).toMatchObject({ erasedReservations: 0, possibleMatchesKept: 5 });
    expect(await outbox()).toEqual(both(french, spanish, words));

    expect(await erase(db, V, SPAIN)).toMatchObject({ erasedReservations: 1, possibleMatchesKept: 3 });
    expect(await outbox()).toEqual(both(french, words));
  });

  it("keeps them for a booking that only loses its link to the erased guest", async () => {
    const eva = await guestOf(await owed(SPAIN, "1"));
    const pierre = await owed(FRANCE, "2");
    await db.update(reservations).set({ guestId: eva }).where(eq(reservations.id, pierre));

    expect((await erase(db, V, eva)).erasedReservations).toBe(1);
    const [left] = await db.select().from(reservations).where(eq(reservations.id, pierre));
    expect(left).toMatchObject({ erased: false, guestContact: FRANCE, guestId: null });
    expect(await outbox()).toEqual(both(pierre));
  });
});

describe("erasing a person while something else has their booking", () => {
  it("deletes the mails that a write in flight on the booking adds before it commits", async () => {
    const id = await book(V, EVA);
    const write = await open(async (tx) => {
      await tx.select().from(reservations).where(eq(reservations.id, id)).for("update");
      await owesBothMails(tx, V, id);
    });
    const erasing = erase(db, V, EVA);
    await waitingForALock(1);
    write.commit();
    await write.done;
    expect((await erasing).erasedReservations).toBe(1);
    expect(await outbox()).toEqual([]);
  });

  it("waits for a worker that is taking the mail, and deletes it", async () => {
    const id = await book(V, EVA);
    await owesBothMails(db, V, id);
    // As a worker takes it: without waiting, and with no lock on the booking.
    const claim = await open((tx) =>
      tx.execute(sql`with due as (select reservation_id, recipient from email_outbox where recipient = 'guest' for update skip locked)
        update email_outbox o set claim = ${randomUUID()} from due where o.reservation_id = due.reservation_id and o.recipient = due.recipient`),
    );
    const erasing = erase(db, V, EVA);
    await waitingForALock(1);
    claim.commit();
    await claim.done;
    expect((await erasing).erasedReservations).toBe(1);
    expect(await outbox()).toEqual([]);
  });

  it("erases once and leaves no mail when a request by contact, one by guest record and retention run together", async () => {
    for (let round = 0; round < 10; round++) {
      const id = await book(V, EVA, "1", `2027-03-${10 + round}`);
      await owesBothMails(db, V, id);
      const guestId = await guestOf(id);
      const [byContact, byRecord] = await Promise.all([
        erase(db, V, EVA),
        erase(db, V, guestId),
        runRetention(db, new Date("2028-06-01T12:00:00Z")),
      ]);
      expect(byContact.erasedReservations + byRecord.erasedReservations).toBeLessThanOrEqual(1);
      expect((await db.select().from(reservations).where(eq(reservations.id, id)))[0]!.erased).toBe(true);
      expect(await outbox()).toEqual([]);
    }
  });
});
