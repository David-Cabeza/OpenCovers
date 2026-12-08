// ADR-0044, step 3: the upgrade of a database whose membership audit entries were numbered by one instance-wide
// sequence. It builds one at the schema before the venue's own audit numbers, in its own database, so the shared test
// database is left alone.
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
  const name = "opencovers_audit_seq_upgrade_test";
  const url = new URL(admin);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.href;
  return { admin, name };
});

import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { decodeAuditCursor, encodeAuditCursor, listMembershipAudit, recordMembershipAudit } from "../src/lib/membership-audit";

async function onServer(statement: string) {
  const client = new Client({ connectionString: admin });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

/** Applies the migrations before `tag`, as a database deployed before it did. */
async function migrateBefore(tag: string) {
  const folder = mkdtempSync(join(tmpdir(), "migrations-"));
  cpSync("migrations", folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8"));
  const at = journal.entries.findIndex((e: { tag: string }) => e.tag === tag);
  expect(at).toBeGreaterThan(0);
  writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, at) }));
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await pool.query("CREATE EXTENSION IF NOT EXISTS btree_gist");
    await migrate(drizzle(pool), { migrationsFolder: folder });
  } finally {
    await pool.end();
    rmSync(folder, { recursive: true });
  }
}

const write = (venueId: string) =>
  db.transaction((tx) => recordMembershipAudit(tx, venueId, [{ action: "email_identity_confirmed", actorUserId: "u" }]));
/** The ids a reader sees, newest first, from the start or from an audit cursor, following every page. */
async function ids(venueId: string, cursor?: string) {
  const seen: number[] = [];
  let after = cursor === undefined ? undefined : decodeAuditCursor(venueId, cursor)!;
  for (;;) {
    const page = await listMembershipAudit(db, venueId, { after, limit: 2 });
    seen.push(...page.entries.map((e) => Number(e.id)));
    if (page.next === null) return seen;
    after = decodeAuditCursor(venueId, encodeAuditCursor(venueId, page.next))!;
  }
}

beforeAll(async () => {
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await onServer(`CREATE DATABASE ${name}`);
  await migrateBefore("0062_membership_audit_seq");
}, 60_000);

afterAll(async () => {
  await db.$client.end();
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}, 60_000);

describe("ADR-0044 on a database with audit entries from before it", () => {
  it("keeps every number, continues old cursors, and counts each venue on from the instance's last number", async () => {
    await db.execute(sql`insert into venues (id, timezone) values ('a', 'Europe/Madrid'), ('b', 'Europe/Madrid'), ('c', 'Europe/Madrid')`);
    // Ids 1 to 6 from the one sequence, the two venues in turn: a holds 1, 3, 5 and b holds 2, 4, 6. c has none.
    await db.execute(sql`
      insert into membership_audit (venue_id, action, actor_user_id)
      select case when n % 2 = 1 then 'a' else 'b' end, 'email_identity_confirmed', 'u' from generate_series(1, 6) as n order by n`);
    // The events counters of step 2 are already there, and stay as they were.
    const eventCounters = await db.execute<{ venue_id: string; last_value: string }>(
      sql`select venue_id, last_value from venue_sequences where name = 'events' order by venue_id`,
    );
    // The cursor a reader of a held after its first page, before the upgrade: a:3.
    const before = await db.execute<{ id: string }>(
      sql`select id from membership_audit where venue_id = 'a' order by id desc limit 2`,
    );
    const oldCursor = encodeAuditCursor("a", Number(before.rows[1].id));
    expect(oldCursor).toBe("a:3");

    await migrateDb();

    const rows = await db.execute<{ id: string; seq: string }>(sql`select id, seq from membership_audit order by id`);
    expect(rows.rows.map((r) => [Number(r.id), Number(r.seq)])).toEqual([1, 2, 3, 4, 5, 6].map((n) => [n, n]));
    const counters = await db.execute<{ venue_id: string; last_value: string }>(
      sql`select venue_id, last_value from venue_sequences where name = 'audit' order by venue_id`,
    );
    // Each venue starts above every number the instance issued, its own highest or not.
    expect(counters.rows.map((r) => [r.venue_id, Number(r.last_value)])).toEqual([
      ["a", 6],
      ["b", 6],
      ["c", 6],
    ]);
    expect(
      (
        await db.execute<{ venue_id: string; last_value: string }>(
          sql`select venue_id, last_value from venue_sequences where name = 'events' order by venue_id`,
        )
      ).rows,
    ).toEqual(eventCounters.rows);

    // The cursor from before the upgrade continues where it stopped.
    expect(await ids("a", oldCursor)).toEqual([1]);
    await write("a");
    await write("b");
    await write("a");
    expect(await ids("a")).toEqual([8, 7, 5, 3, 1]);
    expect(await ids("a", oldCursor)).toEqual([1]);
    expect(await ids("b")).toEqual([7, 6, 4, 2]);
    // A venue with no entries starts above the instance's number too.
    await write("c");
    expect(await ids("c")).toEqual([7]);

    // A venue created after the upgrade counts from 1.
    await db.execute(sql`insert into venues (id, timezone) values ('d', 'Europe/Madrid')`);
    await write("d");
    await write("d");
    expect(await ids("d")).toEqual([2, 1]);
  });
});
