// C109: the upgrade of a database that holds a venue with online booking on and no privacy notice. It builds one at the
// schema before the controller columns, in its own database, so the shared test database is left alone.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { saturdayAhead } from "./dates";

const { admin, name } = vi.hoisted(() => {
  process.env.PUBLIC_CHALLENGE_SECRET = "test-secret-for-the-public-form-challenge";
  process.env.PUBLIC_POW_DIFFICULTY = "4";
  const admin = process.env.DATABASE_URL!;
  const name = "opencovers_notice_upgrade_test";
  const url = new URL(admin);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.href;
  return { admin, name };
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { addKey } from "../src/lib/api-keys";
import { challengeConfigFromEnv, issueChallenge, solve } from "../src/lib/public-challenge";

const BOOKING_KEY = "pk_AAAAAAAAAAAAAAAAAAAAAA";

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
  await migrateBefore("0054_online_booking_controller");
}, 60_000);

afterAll(async () => {
  await db.$client.end();
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}, 60_000);

describe("a venue with online booking on and no notice, from before it was asked for (C109)", () => {
  it("stays on, books, names the venue as controller, saves other settings and needs a URL to turn on again", async () => {
    await db.execute(sql`insert into venues (id, name, timezone, enabled, public_phone) values ('old', 'Casa Vieja', 'Europe/Madrid', true, '+34 910 000 000')`);
    await db.execute(sql`insert into services (venue_id, name, open_start, open_end) values ('old', 'dinner', '19:00', '23:30')`);
    await db.execute(sql`insert into tables (id, venue_id, name, seats) values ('t', 'old', 't', 4)`);
    await db.execute(sql`insert into venue_online_booking (venue_id, enabled, booking_key) values ('old', true, ${BOOKING_KEY})`);

    await migrateDb();
    await addKey(db, "old-admin", "admin", ["old"], "admin");
    const put = (body: unknown) =>
      app.request("/v1/venues/old/online-booking", {
        method: "PUT",
        headers: { apikey: "old-admin", "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const config = await (await app.request(`/v1/public/${BOOKING_KEY}`)).json();
    expect(config.privacyNoticeUrl).toBeNull();
    expect(config.controller).toEqual({ name: "Casa Vieja", contact: "+34 910 000 000" });

    const challenge = issueChallenge(challengeConfigFromEnv(), BOOKING_KEY, Date.now() - 10_000);
    const booked = await app.request(`/v1/public/${BOOKING_KEY}/reservations`, {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        date: saturdayAhead(),
        time: "21:00",
        partySize: 2,
        guest: { name: "Ana", contact: "ana@example.com" },
        challenge,
        solution: solve(challenge),
      }),
    });
    expect(booked.status).toBe(200);

    const saved = await put({ enabled: true, askConsent: true });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ enabled: true, askConsent: true, privacyNoticeUrl: null, controllerName: null, controllerContact: null });

    expect((await put({ enabled: false })).status).toBe(200);
    const again = await put({ enabled: true });
    expect([again.status, (await again.json()).code]).toEqual([409, "privacy_notice_required"]);
  });
});
