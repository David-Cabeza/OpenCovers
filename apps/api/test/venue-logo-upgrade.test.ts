// C117: the upgrade of a database that already holds venues with online booking. It builds one at the schema before
// migration 0060, in its own database, so the shared test database is left alone. Every venue reads `logo` null, its
// settings do not change, and it can upload afterwards.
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
  const name = "opencovers_venue_logo_upgrade_test";
  const url = new URL(admin);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.href;
  return { admin, name };
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { auth } from "../src/lib/auth";
import { addMembership } from "../src/lib/memberships";
import { png } from "./logo-files";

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

beforeAll(async () => {
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await onServer(`CREATE DATABASE ${name}`);
  await migrateBefore("0060_venue_logos");
}, 60_000);

afterAll(async () => {
  await db.$client.end();
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}, 60_000);

describe("a database with venues from before the logo upload (C117)", () => {
  it("reads logo null, keeps the settings and the theme's logoUrl, and takes an upload afterwards", async () => {
    await db.execute(sql`insert into venues (id, name, timezone, enabled) values ('old', 'Old', 'Europe/Madrid', true)`);
    await db.execute(
      sql`insert into venue_online_booking (venue_id, theme, locale) values ('old', ${JSON.stringify({ logoUrl: "https://old.example/logo.png" })}::jsonb, 'en')`,
    );
    const before = (await db.execute(sql`select * from venue_online_booking`)).rows;

    await migrateDb();

    expect((await db.execute(sql`select * from venue_online_booking`)).rows).toEqual(before);
    expect((await db.execute(sql`select count(*)::int as n from venue_logos`)).rows[0]).toEqual({ n: 0 });

    const res = await auth.api.signUpEmail({
      body: { name: "Admin", email: "old-admin@example.com", password: "password123" },
      asResponse: true,
    });
    const { user } = (await res.clone().json()) as { user: { id: string } };
    await addMembership(db, user.id, "old", "admin");
    const cookie = res.headers.get("set-cookie")!;

    const read = (await (await app.request("/v1/venues/old/online-booking", { headers: { cookie } })).json()) as any;
    expect(read).toMatchObject({ logo: null, locale: "en", theme: { logoUrl: "https://old.example/logo.png" } });
    const put = await app.request("/v1/venues/old/online-booking/logo", {
      method: "PUT",
      headers: { cookie, "content-type": "image/png", "Idempotency-Key": "old-1" },
      body: png(64, 64),
    });
    expect(put.status).toBe(200);
    expect(((await put.json()) as any).logo.version).toBe(1);
  });
});
