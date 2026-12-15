// C8: a `venue.setConfig` with a field of the wrong type fails with `invalid_request` and saves none of the fields.
// `enabled` went to PostgreSQL unchecked and answered 500 (property 5 found it).
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";

const VENUE = "enabled-type";
const KEY = "enabled-type-admin";

beforeAll(async () => {
  await migrateDb();
  await db.execute(sql`TRUNCATE TABLE idempotency_keys, api_keys, venues RESTART IDENTITY CASCADE`);
  await db.insert(venues).values({ id: VENUE, name: "Enabled type", timezone: "Europe/Madrid", enabled: false });
  await addKey(db, KEY, KEY, [VENUE], "admin");
});

const put = (body: unknown) =>
  app.request(`/v1/venues/${VENUE}/config`, {
    method: "PUT",
    headers: { apikey: KEY, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("venue.setConfig enabled type", () => {
  it.each([[[]], [{}], ["true"], [1], [0], [null]])("rejects %j and saves nothing", async (enabled) => {
    const res = await put({ enabled, noticeAddress: "avisos@example.invalid", slotIntervalMinutes: 30 });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid_request");
    const [row] = await db.select().from(venues).where(eq(venues.id, VENUE));
    expect(row!.enabled).toBe(false);
    expect(row!.noticeAddress).toBe("");
  });

  it("accepts a boolean", async () => {
    const res = await put({ enabled: true, noticeAddress: "avisos@example.invalid" });
    expect(res.status).toBe(200);
    expect((await res.json()).enabled).toBe(true);
  });
});
