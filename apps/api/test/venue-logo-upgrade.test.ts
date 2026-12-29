// C117: the upgrade of a database that already holds venues with online booking. It builds one at the schema before
// migration 0060. Every venue reads `logo` null, its settings do not change, and it can upload afterwards.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { auth } from "../src/lib/auth";
import { addMembership } from "../src/lib/memberships";
import { allowingNewColumns, migrateBefore, resetDatabase, runMigrationsBefore } from "./upgrade-helpers";
import { png } from "./logo-files";

beforeAll(async () => {
  await migrateBefore("0060_venue_logos");
}, 60_000);

afterAll(async () => {
  await db.$client.end();
  await resetDatabase();
}, 60_000);

describe("a database with venues from before the logo upload (C117)", () => {
  it("reads logo null, keeps the settings and the theme's logoUrl, and takes an upload afterwards", async () => {
    await db.execute(sql`insert into venues (id, name, timezone, enabled) values ('old', 'Old', 'Europe/Madrid', true)`);
    await db.execute(
      sql`insert into venue_online_booking (venue_id, theme, locale) values ('old', ${JSON.stringify({ logoUrl: "https://old.example/logo.png" })}::jsonb, 'en')`,
    );
    const settings = async () => (await db.execute(sql`select * from venue_online_booking`)).rows;
    const before = await settings();

    await runMigrationsBefore("0061_venue_event_seq");
    expect(await settings()).toEqual(before);
    await migrateDb();

    expect(await settings()).toEqual(allowingNewColumns(before));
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
