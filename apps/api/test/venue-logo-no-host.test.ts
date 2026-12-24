// C119: a production API without WIDGET_ADDRESS has no origin to build a logo's address from, so it takes no upload.
// The removal still works. The other reasons are in venue-logo-availability.test.ts.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { png } from "./logo-files";

const saved = vi.hoisted(() => {
  const before = { NODE_ENV: process.env.NODE_ENV, WIDGET_ADDRESS: process.env.WIDGET_ADDRESS, BLOCKING: process.env.BLOCKING,
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
    BLOCKLIST_KEY: process.env.BLOCKLIST_KEY,
  };
  process.env.NODE_ENV = "production";
  // Production needs a blocking key or the switch off (C136); this test is about the widget.
  process.env.BLOCKING = "off";
  // Production refuses to start on the development secrets.
  process.env.BETTER_AUTH_SECRET = "test-secret-for-the-production-start-check";
  process.env.BLOCKLIST_KEY = Buffer.alloc(32, 3).toString("base64");
  delete process.env.WIDGET_ADDRESS;
  return before;
});

afterAll(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { venues } from "../src/db/schema";
import { auth } from "../src/lib/auth";
import { addMembership } from "../src/lib/memberships";

const VENUE = "logo-no-host";
const PATH = `/v1/venues/${VENUE}/online-booking/logo`;

beforeAll(async () => {
  await migrateDb();
  await db.execute(sql`TRUNCATE TABLE account, session, verification, "user", venue_memberships, idempotency_keys, venues RESTART IDENTITY CASCADE`);
  await db.insert(venues).values({ id: VENUE, name: VENUE, timezone: "Europe/Madrid" });
});

it("reads uploadAvailable false with no_widget_host, refuses PUT with logo_upload_unavailable and still removes", async () => {
  const res = await auth.api.signUpEmail({
    body: { name: "Admin", email: "logo-no-host@example.com", password: "password123" },
    asResponse: true,
  });
  const { user } = (await res.clone().json()) as { user: { id: string } };
  await addMembership(db, user.id, VENUE, "admin");
  const cookie = res.headers.get("set-cookie")!;

  // A logo stored while the instance had a widget host keeps its data, with no address to show it at.
  await db.execute(
    sql`insert into venue_logos (venue_id, public_id, bytes, content_type, sha256, width, height, byte_size, version) values (${VENUE}, ${"A".repeat(22)}, ${Buffer.from("x")}, 'image/png', ${"0".repeat(64)}, 64, 64, 1, 1)`,
  );
  const read = await app.request(`/v1/venues/${VENUE}/online-booking`, { headers: { cookie } });
  const body = (await read.json()) as any;
  expect(body.logoUpload).toMatchObject({ uploadAvailable: false, unavailableReason: "no_widget_host" });
  expect(body.widgetOrigin).toBeNull();
  expect(body.logo).toMatchObject({ url: null, version: 1 });
  // C120: with no widget host the public address is not served on any host.
  const served = await app.request(`https://any.example.com/w/logo/${"A".repeat(22)}/${"0".repeat(64)}.png`);
  expect(served.status).toBe(404);
  expect(served.headers.get("content-type")).not.toMatch(/^image\//);

  const put = await app.request(PATH, {
    method: "PUT",
    headers: { cookie, "content-type": "image/png", "Idempotency-Key": "k1" },
    body: png(64, 64),
  });
  expect(put.status).toBe(409);
  expect(await put.json()).toEqual({ code: "logo_upload_unavailable", message: "logo_upload_unavailable", retryable: false });

  const removed = await app.request(PATH, { method: "DELETE", headers: { cookie, "Idempotency-Key": "k2" } });
  expect(await removed.json()).toEqual({ logo: null, version: 2 });
});
