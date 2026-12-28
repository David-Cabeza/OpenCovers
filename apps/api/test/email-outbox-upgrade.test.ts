// ADR-0060, sections 8 and 9: migration 0073 on a database that already holds bookings adds `email_outbox` and leaves
// every other table and row as it was. The release from before it then starts on that database, and deletes a venue and
// its bookings as before, although it does not know the table.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { demoSandboxes, services, tables, user, venues } from "../src/db/schema";
import { purgeVenue, VENUE_TABLES_IN_DELETE_ORDER } from "../src/demo/purge";
import { createReadiness } from "../src/lib/readiness";
import { cancelReservation, createReservation } from "../src/lib/reservations";
import { outbox, owesBothMails } from "./email-outbox-rows";
import { migrateBefore, resetDatabase, runMigrationsBefore } from "./upgrade-helpers";

const TAG = "0073_email_outbox";
const NEXT = "0074_password_reset_audit";
const V = "outbox-upgrade";
const ids: string[] = [];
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
  const now = new Date();
  await db.insert(venues).values({ id: V, timezone: "Europe/Madrid", enabled: true });
  await db.insert(services).values({ venueId: V, name: "all", openStart: "00:00", openEnd: "24:00" });
  await db.insert(tables).values(["1", "2", "3"].map((id) => ({ id, venueId: V, name: id, seats: 4 })));
  await db.insert(user).values({ id: "ou", name: "O", email: "o@example.com", emailVerified: false, createdAt: now, updatedAt: now });
  await db.insert(demoSandboxes).values({ userId: "ou", venueId: V, normalizedEmail: "o@example.com" });
  for (const table of ["1", "2", "3"]) {
    const booking = { date: "2027-03-12", time: "20:00", durationMinutes: 60, partySize: 2, tableIds: [table], guestName: "G", guestContact: `g${table}@example.com` };
    const made = await createReservation(db, V, booking, `ou-${table}`);
    if (!made.ok) throw new Error(made.code);
    ids.push(made.id);
  }
  await cancelReservation(db, V, ids[2]!, "ou-cancel", null);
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
