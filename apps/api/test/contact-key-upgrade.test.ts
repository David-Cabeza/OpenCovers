// ADR-0003: the upgrade of a database whose rows do not store the contact as it was read (migration 0072). It fills the
// column only where the old rows already say it, changes no other value, and dropping it gives back the old database.
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { unmergeGuest } from "../src/lib/guests";
import { erase } from "../src/lib/venue";
import { allowingNewColumns, migrateBefore, resetDatabase, runMigrationsBefore } from "./upgrade-helpers";

const TYPED = "612 34 56 78";
const EVA = "+34612345678";
const PIERRE = "+33612345678";

const BEA = "+34655112233";

/** Venues that always were in Spain, and how the erasure of Eva is asked for in each. */
const SAME = [
  { venue: "same-record", asked: "same-record-eva" },
  { venue: "same-prefix", asked: EVA },
  { venue: "same-typed", asked: TYPED },
];

const GUESTS: [venue: string, id: string, contact: string, mergedInto?: string][] = [
  ["plain", "eva", EVA],
  ["plain", "ana", "ana@example.com"],
  ["one", "one-ana", "ana@example.com"],
  ["one", "one-eva", EVA, "one-ana"],
  ["two", "two-ana", "ana@example.com"],
  ["two", "two-eva", EVA, "two-ana"],
  ["two", "two-pierre", PIERRE, "two-ana"],
  ["gone", "gone-pierre", PIERRE],
  ...SAME.flatMap(({ venue }): [string, string, string][] => [[venue, `${venue}-eva`, EVA], [venue, `${venue}-bea`, BEA]]),
  ["spaces", "spaces-ana", "ana@example.com"],
  ["spaces", "spaces-eva", EVA, "spaces-ana"],
];

/** The last one was merged into a guest that is still there, and then deleted. */
const MERGES: [venue: string, source: string, target: string][] = [
  ["one", "one-eva", "one-ana"],
  ["two", "two-eva", "two-ana"],
  ["two", "two-pierre", "two-ana"],
  ["gone", "gone-eva", "gone-pierre"],
];

const BOOKINGS: [venue: string, id: string, contact: string, guest: string | null, key: string | null][] = [
  ["plain", "typed", TYPED, "eva", EVA],
  ["plain", "email", " Ana@Example.com", "ana", "ana@example.com"],
  ["plain", "loose", TYPED, null, null],
  ["plain", "words", "call me", null, null],
  ["plain", "erased", "", null, null],
  ["one", "one-typed", TYPED, "one-ana", EVA],
  ["one", "one-email", "ANA@example.com", "one-ana", "ana@example.com"],
  ["one", "one-extension", `${TYPED} ext. 5678`, "one-ana", null],
  ["two", "two-either", TYPED, "two-ana", null],
  ["two", "two-email", "ana@example.com", "two-ana", "ana@example.com"],
  ["gone", "gone-typed", TYPED, "gone-pierre", null],
  ...SAME.flatMap(({ venue }): [string, string, string, string, string][] => [
    [venue, `${venue}-1`, TYPED, `${venue}-eva`, EVA],
    [venue, `${venue}-2`, "655 11 22 33", `${venue}-bea`, BEA],
  ]),
  ["spaces", "spaces-before", TYPED, "spaces-ana", EVA],
  ["spaces", "spaces-while-merged", "612\u00a034\u00a056\u00a078", "spaces-ana", null],
];

const ENTRIES: [venue: string, id: string, contact: string, status: "waiting" | "cancelled"][] = [
  ["plain", "entry", TYPED, "waiting"],
  ...SAME.flatMap(({ venue }): [string, string, string, "waiting" | "cancelled"][] => [
    [venue, `${venue}-waiting`, TYPED, "waiting"],
    [venue, `${venue}-cancelled`, TYPED, "cancelled"],
    [venue, `${venue}-other`, "655 11 22 33", "waiting"],
  ]),
];

const rowsOf = async (table: "reservations" | "waitlist" | "guests" | "guest_audit" | "events", without = "") =>
  (await db.execute<{ row: object }>(sql`select to_jsonb(t) - ${without}::text as row from ${sql.identifier(table)} t order by t::text`)).rows.map(
    (r) => r.row,
  );

const everything = async (without = "") => ({
  reservations: await rowsOf("reservations", without),
  waitlist: await rowsOf("waitlist", without),
  guests: await rowsOf("guests"),
  audit: await rowsOf("guest_audit", without && "left_ids"),
  events: await rowsOf("events"),
});

const oldBooking = (venue: string, id: string, contact: string, guest: string | null) =>
  db.execute(sql`
    insert into reservations (id, venue_id, date, starts_at, ends_at, party_size, status, guest_name, guest_contact, guest_id, erased)
    values (${id}, ${venue}, '2027-01-10', '2027-01-10T20:00:00Z', '2027-01-10T22:00:00Z', 2, 'booked', ${contact && "x"}, ${contact}, ${guest}, ${id === "erased"})`);

const keys = async (table: "reservations" | "waitlist") =>
  Object.fromEntries(
    (await db.execute<{ id: string; contact_key: string | null }>(sql`select id, contact_key from ${sql.identifier(table)}`)).rows.map(
      (r) => [r.id, r.contact_key],
    ),
  );

let before: Awaited<ReturnType<typeof everything>>;

const beforeAllowingNewColumns = () => Object.fromEntries(Object.entries(before).map(([table, rows]) => [table, allowingNewColumns(rows)]));

beforeAll(async () => {
  await migrateBefore("0072_contact_key");
  for (const id of ["plain", "one", "two", "gone"]) {
    await db.execute(sql`insert into venues (id, name, timezone, phone_country) values (${id}, ${id}, 'Europe/Madrid', 'FR')`);
  }
  for (const id of ["spaces", ...SAME.map(({ venue }) => venue)]) {
    await db.execute(sql`insert into venues (id, name, timezone) values (${id}, ${id}, 'Europe/Madrid')`);
  }
  for (const [venue, id, contact, mergedInto] of GUESTS) {
    const email = contact.includes("@") ? contact : null;
    await db.execute(sql`
      insert into guests (id, venue_id, email, phone, name, merged_into, last_visit_at)
      values (${id}, ${venue}, ${email}, ${email ? null : contact}, 'x', ${mergedInto ?? null}, '2026-01-10T20:00:00Z')`);
  }
  for (const [venue, source, target] of MERGES) {
    await db.execute(sql`
      insert into guest_audit (venue_id, guest_id, target_guest_id, action, principal) values (${venue}, ${source}, ${target}, 'merged', 'test')`);
  }
  for (const [venue, id, contact, guest] of BOOKINGS) await oldBooking(venue, id, contact, guest);
  await db.execute(sql`
    insert into guest_audit (venue_id, guest_id, target_guest_id, action, principal, prior_state, reservation_ids)
    values ('spaces', 'spaces-eva', 'spaces-ana', 'merged', 'test', ${JSON.stringify({ email: null, phone: EVA, name: "x", lastVisitAt: "2026-01-10T20:00:00Z" })}, '["spaces-before"]')`);
  for (const [venue, id, contact, status] of ENTRIES) {
    await db.execute(sql`
      insert into waitlist (id, venue_id, party_size, guest_name, guest_contact, status) values (${id}, ${venue}, 2, 'x', ${contact}, ${status})`);
  }
  before = await everything();
}, 60_000);

afterAll(async () => {
  await db.$client.end();
  await resetDatabase();
}, 60_000);

describe("a database whose rows do not store the contact as it was read", () => {
  it("gets it where the old rows say it, and keeps every other value", async () => {
    await runMigrationsBefore("0073_email_outbox");
    expect(await everything("contact_key")).toEqual(before);
    await migrateDb(); // The cases below run today's code, which needs today's schema.

    expect(await keys("reservations")).toEqual(Object.fromEntries(BOOKINGS.map(([, id, , , key]) => [id, key])));
    expect(await keys("waitlist")).toEqual(Object.fromEntries(ENTRIES.map(([, id]) => [id, null])));
    expect(await everything()).toEqual(beforeAllowingNewColumns());
  });

  it("empties it when the release before it erases a booking", async () => {
    await oldBooking("plain", "erased-by-the-old-release", TYPED, "eva");
    await db.execute(sql`update reservations set contact_key = ${EVA} where id = 'erased-by-the-old-release'`);

    // What that release writes: it does not know the column.
    await db.execute(sql`
      update reservations set guest_name = '', guest_contact = '', guest_id = null, erased = true where id = 'erased-by-the-old-release'`);

    expect(await keys("reservations")).toMatchObject({ "erased-by-the-old-release": null });
    await db.execute(sql`delete from reservations where id = 'erased-by-the-old-release'`);
  });

  it("goes back to what it was, and migrates again", async () => {
    await db.execute(sql`drop trigger reservations_contact_key_follows on reservations`);
    await db.execute(sql`drop function contact_key_follows_contact()`);
    await db.execute(sql`alter table reservations drop column contact_key`);
    await db.execute(sql`alter table waitlist drop column contact_key`);
    await db.execute(sql`alter table guest_audit drop column left_ids`);
    expect(await everything()).toEqual(beforeAllowingNewColumns());

    const migration = readFileSync("migrations/0072_contact_key.sql", "utf8");
    for (const statement of migration.split("--> statement-breakpoint")) await db.execute(sql.raw(statement));
    expect(await keys("reservations")).toEqual(Object.fromEntries(BOOKINGS.map(([, id, , , key]) => [id, key])));
  });

  it("counts at an erasure what stayed without it, and leaves it", async () => {
    expect(await erase(db, "plain", "eva")).toMatchObject({
      erasedReservations: 1,
      erasedGuests: 1,
      erasedWaitlistEntries: 0,
      // The booking with no guest and the waitlist entry.
      possibleMatchesKept: 2,
    });
    expect(await erase(db, "two", "two-eva")).toMatchObject({ erasedReservations: 0, erasedGuests: 1, possibleMatchesKept: 2 });
    expect(await erase(db, "one", "one-eva")).toMatchObject({ erasedReservations: 1, erasedGuests: 1 });

    const { rows } = await db.execute<{ id: string }>(
      sql`select id from reservations where guest_contact <> '' and venue_id in ('plain', 'one', 'two', 'gone') order by id`,
    );
    expect(rows.map((r) => r.id)).toEqual(["email", "gone-typed", "loose", "one-email", "one-extension", "two-either", "two-email", "words"]);
  });

  // Also what a copy from before the upgrade needs, once it is restored and its erasures are made again.
  it.each(SAME)("covers every row of the person where the country never changed, asked by $asked", async ({ venue, asked }) => {
    expect(await erase(db, venue, asked)).toMatchObject({
      erasedReservations: 1,
      erasedGuests: 1,
      erasedWaitlistEntries: 2,
      possibleMatchesKept: 0,
    });
    expect(await erase(db, venue, "655 11 22 33")).toMatchObject({
      erasedReservations: 1,
      erasedGuests: 1,
      erasedWaitlistEntries: 1,
      possibleMatchesKept: 0,
    });
  });

  it("gives an unmerged guest every booking made with its phone, however the spaces were typed", async () => {
    expect((await unmergeGuest(db, "spaces", "spaces-eva", "test")).ok).toBe(true);
    expect(await erase(db, "spaces", "spaces-eva")).toMatchObject({ erasedReservations: 2, erasedGuests: 1, possibleMatchesKept: 0 });
  });
});
