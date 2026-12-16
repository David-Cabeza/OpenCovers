// ADR-0048, migrations 0068 and 0070: the upgrade of a database that holds rows stored before the checks. 0068 adds
// them NOT VALID and 0070 validates each one that no stored row breaks, so neither stops the API at startup. Each case
// copies a database built at an older schema, so the shared test database is left alone. The operator's statements in
// docs/deploy.md are run here as written.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { admin, name } = vi.hoisted(() => {
  const admin = process.env.DATABASE_URL!;
  const name = "opencovers_database_checks_upgrade_test";
  const url = new URL(admin);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.href;
  return { admin, name };
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { backfillGuests } from "../src/lib/guests";

/** A database migrated up to, not including, 0068; the other one up to, not including, 0070. */
const BEFORE_CHECKS = `${name}_0067`;
const BEFORE_VALIDATION = `${name}_0069`;
const CASE = `${name}_case`;

async function onServer(statement: string) {
  const client = new Client({ connectionString: admin });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

const drop = (database: string) => onServer(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
const create = async (database: string, template = "template1") => {
  await drop(database);
  await onServer(`CREATE DATABASE ${database} TEMPLATE ${template}`);
};

async function withPool<T>(database: string, run: (pool: Pool) => Promise<T>): Promise<T> {
  const url = new URL(admin);
  url.pathname = `/${database}`;
  const pool = new Pool({ connectionString: url.href });
  try {
    return await run(pool);
  } finally {
    await pool.end();
  }
}

/** Applies the migrations before `tag`, as a database deployed before it did. */
async function migrateBefore(database: string, tag: string) {
  const folder = mkdtempSync(join(tmpdir(), "migrations-"));
  cpSync("migrations", folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8"));
  const at = journal.entries.findIndex((e: { tag: string }) => e.tag === tag);
  expect(at).toBeGreaterThan(0);
  writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, at) }));
  try {
    await withPool(database, async (pool) => {
      await pool.query("CREATE EXTENSION IF NOT EXISTS btree_gist");
      await migrate(drizzle(pool), { migrationsFolder: folder });
    });
  } finally {
    rmSync(folder, { recursive: true });
  }
}

const upgrade = (pool: Pool) => migrate(drizzle(pool), { migrationsFolder: "migrations" });

/** The SQL blocks of the upgrade note, in order. */
function operatorSql() {
  const doc = readFileSync("../../docs/deploy.md", "utf8");
  const section = doc.split("### Upgrading past migration 0070")[1]?.split("\n## ")[0] ?? "";
  const [unvalidated, offenders, repairReservation, validate] = [...section.matchAll(/```sql\n([\s\S]*?)```/g)].map(
    (m) => m[1]!,
  );
  return {
    unvalidated: unvalidated!,
    offenders: offenders!,
    repairReservation: repairReservation!,
    validate: validate!.trim().split("\n"),
  };
}

const unvalidated = async (pool: Pool) =>
  (await pool.query<{ check: string }>(operatorSql().unvalidated)).rows.map((r) => r.check);

const NAMES = [
  "api_keys_role",
  "reservations_late_only_booked",
  "reservations_party_size",
  "reservations_status",
  "reservations_window",
  "tables_seats",
  "venue_memberships_role",
  "waitlist_party_size",
  "waitlist_seated_reservation",
  "waitlist_status",
];

const VENUE = `insert into venues (id, timezone) values ('old', 'UTC')`;

const reservation = (id: string, over: { status?: string; party?: number; ends?: string; late?: number } = {}) => `
  insert into reservations (id, venue_id, date, starts_at, ends_at, party_size, status, late_minutes, late_reported_at)
  values ('${id}', 'old', '2020-01-01', '2020-01-01T20:00Z', '${over.ends ?? "2020-01-01T22:00Z"}', ${over.party ?? 2},
    '${over.status ?? "attended"}', ${over.late ?? "null"}, ${over.late === undefined ? "null" : "now()"})`;

const waitlist = (id: string, party: number, status: string) =>
  `insert into waitlist (id, venue_id, party_size, status) values ('${id}', 'old', ${party}, '${status}')`;

const allocation = (id: string, active: boolean) => `
  insert into table_allocations (reservation_id, venue_id, table_id, starts_at, ends_at, active)
  values ('${id}', 'old', 't-${id}', '2020-01-01T20:00Z', '2020-01-01T22:00Z', ${active})`;

/** One stored row that breaks one check and no other, the row the operator query names, and the operator's repair. */
type Case = { check: string; bad: string[]; row: string; repair: string };

const CASES: Case[] = [
  {
    check: "reservations_status",
    bad: [reservation("r", { status: "completed" }), allocation("r", false)],
    row: "r",
    repair: "", // the block of docs/deploy.md
  },
  {
    check: "reservations_party_size",
    bad: [reservation("r", { party: 0 })],
    row: "r",
    repair: "update reservations set party_size = 2 where id = 'r'",
  },
  {
    check: "reservations_window",
    bad: [reservation("r", { ends: "2020-01-01T20:00Z" })],
    row: "r",
    repair: "update reservations set ends_at = '2020-01-01T22:00Z' where id = 'r'",
  },
  {
    check: "reservations_late_only_booked",
    bad: [reservation("r", { status: "seated", late: 10 })],
    row: "r",
    repair: "update reservations set late_minutes = null, late_reported_at = null, late_acknowledged_at = null where id = 'r'",
  },
  {
    check: "tables_seats",
    bad: [`insert into tables (id, venue_id, seats) values ('t0', 'old', 0)`],
    row: "old / t0",
    repair: "update tables set seats = 2 where id = 't0'",
  },
  {
    check: "waitlist_status",
    bad: [waitlist("w", 2, "expired")],
    row: "w",
    repair: "update waitlist set status = 'cancelled' where id = 'w'",
  },
  {
    check: "waitlist_party_size",
    bad: [waitlist("w", 0, "waiting")],
    row: "w",
    repair: "update waitlist set party_size = 2 where id = 'w'",
  },
  {
    check: "waitlist_seated_reservation",
    bad: [waitlist("w", 2, "seated")],
    row: "w",
    repair: "update waitlist set status = 'cancelled' where id = 'w'",
  },
  {
    check: "venue_memberships_role",
    bad: [
      `insert into "user" (id, name, email, email_verified, created_at, updated_at) values ('u', 'n', 'u@example.com', false, now(), now())`,
      `insert into venue_memberships (user_id, venue_id, role) values ('u', 'old', 'owner')`,
    ],
    row: "u / old",
    repair: "update venue_memberships set role = 'read' where user_id = 'u'",
  },
  {
    check: "api_keys_role",
    bad: [`insert into api_keys (hash, principal, role) values ('k', 'p', 'owner')`],
    row: "k",
    repair: "update api_keys set role = 'read' where hash = 'k'",
  },
];

/** Rows that break nothing, so a check is not validated only because its table is empty. */
const GOOD = [
  VENUE,
  reservation("good", { status: "booked", late: 10 }),
  allocation("good", true),
  `insert into tables (id, venue_id, seats) values ('good', 'old', 2)`,
  waitlist("good", 2, "waiting"),
  `insert into api_keys (hash, principal, role) values ('good', 'p', 'admin')`,
];

beforeAll(async () => {
  await create(BEFORE_CHECKS);
  await migrateBefore(BEFORE_CHECKS, "0068_database_checks");
  await create(BEFORE_VALIDATION);
  await migrateBefore(BEFORE_VALIDATION, "0070_validate_database_checks");
}, 120_000);

afterAll(async () => {
  await db.$client.end();
  for (const database of [name, CASE, BEFORE_CHECKS, BEFORE_VALIDATION]) await drop(database);
}, 60_000);

// Each case creates and drops a database, which waits for a checkpoint: slow while the other files run.
describe("migrations 0068 to 0070 on a database with rows from before the checks", { timeout: 60_000 }, () => {
  it.each([
    ["from before 0068, with all pending migrations in one transaction", BEFORE_CHECKS],
    ["from 0069", BEFORE_VALIDATION],
  ])("validates all ten on clean data, %s", async (_from, template) => {
    await create(CASE, template);
    await withPool(CASE, async (pool) => {
      for (const statement of GOOD) await pool.query(statement);
      await upgrade(pool);
      const rows = (
        await pool.query("select conname, convalidated from pg_constraint where conname = any($1) order by conname", [NAMES])
      ).rows;
      expect(rows).toEqual(NAMES.map((conname) => ({ conname, convalidated: true })));
    });
  });

  it.each(CASES)("leaves only $check NOT VALID for its bad row, and takes the documented repair", async (c) => {
    await create(CASE, BEFORE_CHECKS);
    await withPool(CASE, async (pool) => {
      for (const statement of [...GOOD, ...c.bad]) await pool.query(statement);
      await upgrade(pool);
      expect(await unvalidated(pool)).toEqual([c.check]);

      const doc = operatorSql();
      expect((await pool.query(doc.offenders)).rows).toEqual([{ check: c.check, row: c.row }]);
      const validate = doc.validate.find((line) => line.endsWith(` ${c.check};`))!;
      await expect(pool.query(validate)).rejects.toMatchObject({ constraint: c.check });

      await pool.query(c.repair || doc.repairReservation.replaceAll("RESERVATION_ID", c.row));
      expect((await pool.query(doc.offenders)).rows).toEqual([]);
      await pool.query(validate);
      expect(await unvalidated(pool)).toEqual([]);
    });
  });

  it("has one documented VALIDATE line for each check", () => {
    expect(operatorSql().validate.map((line) => line.match(/ (\w+);$/)?.[1]).sort()).toEqual(NAMES);
  });

  it("starts the API with a bad row, and still refuses a new violation", async () => {
    await create(name, BEFORE_CHECKS);
    await db.execute(sql.raw(VENUE));
    await db.execute(sql.raw(reservation("bad-party", { party: 0 })));

    // What the API image runs before it serves (db/run-migrate.ts).
    await migrateDb();
    await backfillGuests(db);
    expect((await app.request("/health")).status).toBe(200);

    // The old row is still there, unread.
    expect((await db.execute(sql`select 1 from reservations`)).rows).toHaveLength(1);
    await expect(db.execute(sql.raw(reservation("new", { party: 0 })))).rejects.toMatchObject({
      cause: { constraint: "reservations_party_size" },
    });
  });
});
