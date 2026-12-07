// C119, step 4 of ADR-0042: the reasons an instance takes no logo upload, which one it gives when several hold, and
// LOGO_TAKEDOWN_CONTACT as `reportContact`. The demo refusal over HTTP, for a sandbox owner, is in demo-reset.test.ts.
import { sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { venues } from "../src/db/schema";
import { auth } from "../src/lib/auth";
import { logoUpload } from "../src/lib/logo";
import { addMembership } from "../src/lib/memberships";
import { png } from "./logo-files";

const VENUE = "logo-availability";
const PATH = `/v1/venues/${VENUE}/online-booking/logo`;
const ORIGIN = "https://book.example.com";
let cookie: string;

beforeAll(async () => {
  await migrateDb();
  await db.execute(sql`TRUNCATE TABLE account, session, verification, "user", venue_memberships, idempotency_keys, venues RESTART IDENTITY CASCADE`);
  await db.insert(venues).values({ id: VENUE, name: VENUE, timezone: "Europe/Madrid" });
  const res = await auth.api.signUpEmail({
    body: { name: "Admin", email: "logo-availability@example.com", password: "password123" },
    asResponse: true,
  });
  const { user } = (await res.clone().json()) as { user: { id: string } };
  await addMembership(db, user.id, VENUE, "admin");
  cookie = res.headers.get("set-cookie")!;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the reason, when several hold", () => {
  const reason = (origin: string | null, env: Record<string, string>) => logoUpload(origin, env).unavailableReason;
  const contact = { LOGO_TAKEDOWN_CONTACT: "abuse@example.com" };

  it("takes uploads with a widget host and a contact, outside the demo", () => {
    expect(logoUpload(ORIGIN, contact)).toMatchObject({ uploadAvailable: true, unavailableReason: null, reportContact: "abuse@example.com" });
  });

  it("says demo whatever else is set", () => {
    expect(reason(ORIGIN, { ...contact, DEMO_MODE: "1" })).toBe("demo");
    expect(reason(null, { DEMO_MODE: "1" })).toBe("demo");
    expect(logoUpload(ORIGIN, { ...contact, DEMO_MODE: "1" }).uploadAvailable).toBe(false);
  });

  it("says no_widget_host before no_report_contact", () => {
    expect(reason(null, {})).toBe("no_widget_host");
    expect(reason(null, contact)).toBe("no_widget_host");
    expect(reason(ORIGIN, {})).toBe("no_report_contact");
  });

  it("reads an empty or blank contact as none, and trims a set one", () => {
    expect(logoUpload(ORIGIN, { LOGO_TAKEDOWN_CONTACT: "  " })).toMatchObject({ unavailableReason: "no_report_contact", reportContact: null });
    expect(logoUpload(ORIGIN, { LOGO_TAKEDOWN_CONTACT: " https://example.com/report " }).reportContact).toBe("https://example.com/report");
  });
});

it("without LOGO_TAKEDOWN_CONTACT reads no_report_contact, refuses PUT, stores nothing and still removes", async () => {
  vi.stubEnv("LOGO_TAKEDOWN_CONTACT", "");
  const read = await app.request(`/v1/venues/${VENUE}/online-booking`, { headers: { cookie } });
  expect(((await read.json()) as any).logoUpload).toMatchObject({
    uploadAvailable: false,
    unavailableReason: "no_report_contact",
    reportContact: null,
  });

  const put = await app.request(PATH, {
    method: "PUT",
    headers: { cookie, "content-type": "image/png", "Idempotency-Key": "k1" },
    body: png(64, 64),
  });
  expect(put.status).toBe(409);
  expect(((await put.json()) as any).code).toBe("logo_upload_unavailable");
  expect((await db.execute(sql`select 1 from venue_logos where venue_id = ${VENUE}`)).rows).toEqual([]);

  const removed = await app.request(PATH, { method: "DELETE", headers: { cookie, "Idempotency-Key": "k2" } });
  expect(removed.status).toBe(200);
  expect(await removed.json()).toEqual({ logo: null, version: 0 });
});

it("with LOGO_TAKEDOWN_CONTACT reads it as reportContact and takes the upload", async () => {
  vi.stubEnv("LOGO_TAKEDOWN_CONTACT", "abuse@example.com");
  const put = await app.request(PATH, {
    method: "PUT",
    headers: { cookie, "content-type": "image/png", "Idempotency-Key": "k3" },
    body: png(64, 64),
  });
  expect(put.status).toBe(200);
  const read = (await (await app.request(`/v1/venues/${VENUE}/online-booking`, { headers: { cookie } })).json()) as any;
  expect(read.logoUpload).toMatchObject({ uploadAvailable: true, unavailableReason: null, reportContact: "abuse@example.com" });
  expect(read.logo.version).toBe(1);
});
