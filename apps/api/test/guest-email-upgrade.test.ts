// C115: the upgrade of a database whose venues had the stored email switch on or off. It builds one at the schema
// before migration 0058, in its own database, so the shared test database is left alone. No venue sends differently
// after the upgrade: a venue that was on is `on`, one that was off is `default` with no confirmation, so it sends nothing.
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
  const name = "opencovers_email_default_upgrade_test";
  const url = new URL(admin);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.href;
  return { admin, name };
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { addKey } from "../src/lib/api-keys";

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
  await migrateBefore("0058_guest_email_default");
}, 60_000);

afterAll(async () => {
  await db.$client.end();
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}, 60_000);

const OLD = [
  { id: "was-on", stored: true },
  { id: "was-on-bare", stored: true },
  { id: "was-off", stored: false },
  { id: "was-off-ready", stored: false },
];

const stubFetch = () => {
  const posted: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    posted.push(JSON.parse(init.body).to[0]);
    return new Response("{}", { status: 200 });
  });
  return posted;
};

describe("a database whose venues had the email switch stored as a boolean (C115)", () => {
  it("keeps on as on, moves off to default with no confirmation, and changes no venue's sending", async () => {
    for (const { id, stored } of OLD) {
      await db.execute(
        sql`insert into venues (id, name, timezone, enabled, notice_address, notifications_enabled, resend_api_key, from_email) values (${id}, ${id}, 'Europe/Madrid', true, 'avisos@example.invalid', ${stored}, 're_old_key', 'old@example.invalid')`,
      );
      await db.execute(sql`insert into services (venue_id, name, open_start, open_end) values (${id}, 'dinner', '19:00', '23:30')`);
      await db.execute(sql`insert into tables (id, venue_id, name, seats) values (${`${id}-t`}, ${id}, 't', 4)`);
    }
    // A venue off by choice that already holds the whole identity: the upgrade must not switch it on.
    await db.execute(
      sql`insert into venue_online_booking (venue_id, booking_key, controller_name, controller_contact, privacy_notice_url) values ('was-off-ready', 'pk_aaaaaaaaaaaaaaaaaaaaaa', 'Casa', 'c@example.invalid', 'https://example.invalid/p')`,
    );
    const before = Object.fromEntries(
      (await db.execute(sql`select id, notifications_enabled from venues`)).rows.map((r) => [r.id, r.notifications_enabled]),
    );

    await migrateDb();

    const rows = await db.execute(
      sql`select id, notifications_enabled, email_confirmed_by, email_confirmed_at, email_confirmed_digest, email_confirmed_template, resend_api_key, from_email from venues order by id`,
    );
    for (const row of rows.rows) {
      expect(row).toMatchObject({
        notifications_enabled: before[row.id as string] ? true : null,
        email_confirmed_by: null,
        email_confirmed_at: null,
        email_confirmed_digest: null,
        email_confirmed_template: null,
        resend_api_key: "re_old_key",
        from_email: "old@example.invalid",
      });
    }

    for (const { id, stored } of OLD) {
      await addKey(db, `key-${id}`, id, [id], "admin");
      const res = await app.request(`/v1/venues/${id}/config`, { headers: { apikey: `key-${id}` } });
      const config = await res.json();
      // The effective value after the upgrade is the stored value before it.
      expect(config).toMatchObject({ notificationsEnabled: stored, notificationsChoice: stored ? "on" : "default" });
      expect(config.emailDefault.confirmedAt).toBeNull();
      expect(config.emailDefault.missing).toContain("confirmation");
      expect(config.mailSender).toBe(stored ? "venue" : "none");
    }

    // The sends agree with the reads: the venue that was on sends its two mails, those that were off send none.
    const posted = stubFetch();
    for (const { id, stored } of OLD) {
      posted.length = 0;
      const made = await app.request(`/v1/venues/${id}/reservations`, {
        method: "POST",
        headers: { apikey: `key-${id}`, "content-type": "application/json", "Idempotency-Key": `upgrade-${id}` },
        body: JSON.stringify({ date: "2999-01-02", time: "21:00", partySize: 2, guest: { name: "Ana", contact: "ana@example.invalid" } }),
      });
      expect(made.status).toBe(200);
      if (stored) await vi.waitFor(() => expect([...posted].sort()).toEqual(["ana@example.invalid", "avisos@example.invalid"]));
      else await new Promise((r) => setTimeout(r, 400));
      expect(posted, id).toHaveLength(stored ? 2 : 0);
    }
    vi.unstubAllGlobals();
  });

  it("takes the new audit action and a venue created after the upgrade reads default", async () => {
    await db.execute(sql`insert into venues (id, timezone) values ('born-after', 'Europe/Madrid')`);
    await db.execute(sql`insert into membership_audit (venue_id, seq, action, actor_user_id) values ('born-after', 1, 'email_identity_confirmed', 'u1')`);
    await addKey(db, "key-born", "born", ["born-after"], "admin");
    const config = await (await app.request("/v1/venues/born-after/config", { headers: { apikey: "key-born" } })).json();
    expect(config).toMatchObject({ notificationsChoice: "default", notificationsEnabled: false });
  });
});
