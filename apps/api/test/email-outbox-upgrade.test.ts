// ADR-0060, sections 8 and 9: migration 0073 on a database that already holds bookings adds `email_outbox` and leaves
// every other table and row as it was. The release from before it then starts on that database, and deletes a venue and
// its bookings as before, although it does not know the table.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { services, tables, venues } from "../src/db/schema";
import { purgeVenue, VENUE_TABLES_IN_DELETE_ORDER } from "../src/demo/purge";
import { createReadiness } from "../src/lib/readiness";
import { cancelReservation, createReservation } from "../src/lib/reservations";
import { outbox, owesBothMails } from "./email-outbox-rows";
import { migrateBefore, resetDatabase, runMigrationsBefore } from "./upgrade-helpers";

const TAG = "0073_email_outbox";
const NEXT = "0074_password_reset_audit";
const V = "outbox-upgrade";
const ids = ["r1", "r2", "r3"];
let newestBefore: number;

const appliedMigrations = async () =>
  (await db.execute<{ created_at: string }>(sql`select created_at from drizzle.__drizzle_migrations order by created_at`)).rows.map((r) => Number(r.created_at));

/** Every table but the new one: its columns, constraints, indexes and triggers as SQL, and its rows as text. */
async function everythingElse() {
  const definitions = await db.execute(sql`
    select c.relname as t, 'column' as what, a.attname as name, format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull || ' ' || coalesce(pg_get_expr(d.adbin, d.adrelid), '') as is
      from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
      where c.relkind = 'r' and c.relnamespace = 'public'::regnamespace and c.relname <> 'email_outbox'
    union all select conrelid::regclass::text, 'constraint', conname, pg_get_constraintdef(oid) || ' ' || convalidated from pg_constraint
      where connamespace = 'public'::regnamespace and conrelid <> 0 and conrelid::regclass::text <> 'email_outbox'
    union all select tablename, 'index', indexname, indexdef from pg_indexes where schemaname = 'public' and tablename <> 'email_outbox'
    union all select tgrelid::regclass::text, 'trigger', tgname, pg_get_triggerdef(oid) || ' ' || tgenabled::text from pg_trigger where not tgisinternal
    order by 1, 2, 3`);
  const names = await db.execute<{ t: string }>(
    sql`select tablename as t from pg_tables where schemaname = 'public' and tablename <> 'email_outbox' order by 1`,
  );
  const rows: Record<string, unknown[]> = {};
  for (const { t } of names.rows) {
    rows[t] = (await db.execute(sql`select x::text as row, xmin::text as written_by from ${sql.identifier(t)} x order by 1`)).rows;
  }
  return { definitions: definitions.rows, rows };
}

beforeAll(async () => {
  await migrateBefore(TAG);
  newestBefore = (await appliedMigrations()).at(-1)!;
  // In SQL: this database is older than `schema.ts`, so today's code cannot write in it. The third booking is cancelled.
  await db.execute(sql`insert into venues (id, timezone, enabled) values (${V}, 'Europe/Madrid', true)`);
  await db.execute(sql`insert into services (venue_id, name, open_start, open_end) values (${V}, 'all', '00:00', '24:00')`);
  await db.execute(sql`insert into "user" (id, name, email, email_verified, created_at, updated_at) values ('ou', 'O', 'o@example.com', false, now(), now())`);
  await db.execute(sql`insert into demo_sandbox (user_id, venue_id, normalized_email) values ('ou', ${V}, 'o@example.com')`);
  for (const [i, id] of ids.entries()) {
    const [n, guest, contact] = [String(i + 1), `guest-${id}`, `g${i + 1}@example.com`];
    const cancelled = i === 2;
    await db.execute(sql`insert into tables (id, venue_id, name, seats) values (${n}, ${V}, ${n}, 4)`);
    await db.execute(sql`insert into guests (id, venue_id, email, name, last_visit_at) values (${guest}, ${V}, ${contact}, 'G', now())`);
    await db.execute(sql`
      insert into reservations (id, venue_id, date, service, starts_at, ends_at, party_size, status, version, guest_name, guest_contact, contact_key, guest_id)
      values (${id}, ${V}, '2027-03-12', 'all', '2027-03-12T19:00:00Z', '2027-03-12T20:00:00Z', 2, ${cancelled ? "cancelled" : "booked"}, ${cancelled ? 2 : 1}, 'G', ${contact}, ${contact}, ${guest})`);
    await db.execute(sql`insert into guest_audit (venue_id, guest_id, action) values (${V}, ${guest}, 'created')`);
    await db.execute(sql`insert into events (venue_id, type, reservation_id, version, seq) values (${V}, 'created', ${id}, 1, ${i + 1})`);
    await db.execute(sql`insert into idempotency_keys (key, venue_id, reservation_id, kind, version) values (${`ou-${n}`}, ${V}, ${id}, 'create', 1)`);
    if (!cancelled) {
      await db.execute(sql`
        insert into table_allocations (reservation_id, venue_id, table_id, starts_at, ends_at)
        values (${id}, ${V}, ${n}, '2027-03-12T19:00:00Z', '2027-03-12T20:00:00Z')`);
    }
  }
  await db.execute(sql`insert into events (venue_id, type, reservation_id, version, seq) values (${V}, 'cancelled', ${ids[2]}, 2, 4)`);
  await db.execute(sql`insert into idempotency_keys (key, venue_id, reservation_id, kind, version) values ('ou-cancel', ${V}, ${ids[2]}, 'cancel', 2)`);
  await db.execute(sql`insert into tombstones (reservation_id, venue_id, hash) values (${ids[2]}, ${V}, ${"0".repeat(64)})`);
  await db.execute(sql`insert into venue_sequences (venue_id, name, last_value) values (${V}, 'events', 4)`);
}, 60_000);

afterAll(async () => {
  await db.$client.end();
  await resetDatabase();
}, 60_000);

it("adds an empty table, and changes no other table and no row", async () => {
  const before = await everythingElse();
  expect(before.rows.reservations).toHaveLength(3);

  await runMigrationsBefore(NEXT);

  expect(await everythingElse()).toEqual(before);
  expect(await outbox()).toEqual([]);
  await migrateDb(); // The cases below run today's code, which needs today's schema.
});

it.each([
  ["idx_email_outbox_due", "state = 'pending' and next_attempt_at <= now() order by next_attempt_at"],
  ["idx_email_outbox_finished", "state <> 'pending' and finished_at <= now() order by finished_at"],
])("finds mails by time with %s, not by reading the whole table", async (index, which) => {
  const plan = await db.transaction(async (tx) => {
    await tx.execute(sql`set local enable_seqscan = off`);
    return (await tx.execute(sql`explain (format json) select 1 from email_outbox where ${sql.raw(which)}`)).rows;
  });
  expect(JSON.stringify(plan)).toContain(`"Index Name":"${index}"`);
});

it("lets the release from before start: it has nothing to migrate and says it is ready", async () => {
  const before = await everythingElse();
  await runMigrationsBefore(TAG);
  expect(await everythingElse()).toEqual(before);
  expect(await createReadiness(db.$client, () => newestBefore)()).toBe(true);
});

it("lets that release delete a booking or a whole venue that is owed mails", async () => {
  // Its purge names its tables from the same list, which the new one is not in.
  expect(VENUE_TABLES_IN_DELETE_ORDER).not.toContain("email_outbox");
  for (const id of ids) await owesBothMails(db, V, id);

  await db.execute(sql`delete from table_allocations where reservation_id = ${ids[0]}`);
  await db.execute(sql`delete from reservations where id = ${ids[0]}`);
  expect(await outbox()).toEqual(ids.slice(1).flatMap((id) => [`${id}/guest`, `${id}/venue`]).sort());

  await purgeVenue(db, V);
  expect(await outbox()).toEqual([]);
  expect((await db.execute(sql`select 1 from venues where id = ${V}`)).rows).toEqual([]);
});

// 0073 adds this table and nothing else (the first case), so dropping it after every migration leaves a database that
// lacks only 0073. Red here means that booking or cancelling now needs 0073. ADR-0060 plans that for the cancel, so the
// change that builds it takes the cancel out of this case.
it("books and cancels on a database without the table", async () => {
  await db.execute(sql`drop table email_outbox cascade`);
  const venueId = "without-outbox";
  await db.insert(venues).values({ id: venueId, timezone: "Europe/Madrid", enabled: true });
  await db.insert(services).values({ venueId, name: "all", openStart: "00:00", openEnd: "24:00" });
  await db.insert(tables).values({ id: "1", venueId, name: "1", seats: 4 });
  const booking = { date: "2027-03-12", time: "20:00", durationMinutes: 60, partySize: 2, tableIds: ["1"], guestName: "G", guestContact: "g@example.com" };
  const made = await createReservation(db, venueId, booking, "without-outbox-create");
  if (!made.ok) throw new Error(made.code);
  expect(await cancelReservation(db, venueId, made.id, "without-outbox-cancel", null)).toMatchObject({ ok: true });
});
