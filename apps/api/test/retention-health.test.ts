import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import * as schema from "../src/db/schema";
import { FIRST_OVERDUE_MS, RETENTION_INTERVAL_MS, runScheduledRetention } from "../src/lib/retention-status";
import { drainRetentionFailures } from "./retention-failures";

const HEALTHY = { status: 200, body: { ok: true } };
const UNHEALTHY = { status: 503, body: { ok: false } };

async function health() {
  const res = await app.request("/health/retention");
  return { status: res.status, body: await res.json() };
}

/** Moves the clock and nothing else: the database driver keeps its real timers. */
function advance(ms: number) {
  const to = Date.now() + ms;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(to);
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(sql`TRUNCATE TABLE venues, idempotency_keys RESTART IDENTITY CASCADE`);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// These stay first: they need the process as it started, with no pass yet.
describe("GET /health/retention before the first pass", () => {
  it("answers 200 while the first pass is not yet overdue", async () => {
    expect(await health()).toEqual(HEALTHY);
    advance(FIRST_OVERDUE_MS / 2);
    expect(await health()).toEqual(HEALTHY);
  });

  it("answers 503 when no pass has finished 15 minutes after the start, before a restart every 20 can hide it", async () => {
    expect(FIRST_OVERDUE_MS).toBe(15 * 60 * 1000);
    advance(FIRST_OVERDUE_MS + 1);
    expect(await health()).toEqual(UNHEALTHY);
  });
});

describe("GET /health/retention after a pass", () => {
  it("answers 503 after a failed step and 200 after the next clean pass, with /health up throughout", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await db.execute(sql`create or replace function health_refuse() returns trigger language plpgsql as $$
      begin raise exception 'refused'; end $$`);
    await db.execute(sql`create trigger health_refuse before delete on invitations
      for each statement execute function health_refuse()`);
    try {
      await runScheduledRetention(db);
      expect(drainRetentionFailures()).toEqual([{ venueId: null, step: "invitations" }]);
      expect(await health()).toEqual(UNHEALTHY);
      expect((await app.request("/health")).status).toBe(200);
    } finally {
      await db.execute(sql`drop trigger health_refuse on invitations`);
      await db.execute(sql`drop function health_refuse()`);
    }

    await runScheduledRetention(db);
    expect(await health()).toEqual(HEALTHY);
  });

  it("answers 503 after a pass that threw", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await runScheduledRetention(db);
    expect(await health()).toEqual(HEALTHY);

    const closed = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    await closed.end();
    await runScheduledRetention(drizzle(closed, { schema }));
    expect(await health()).toEqual(UNHEALTHY);
  });

  it("answers 503 once the last clean pass is more than three intervals old", async () => {
    await runScheduledRetention(db);
    advance(2 * RETENTION_INTERVAL_MS);
    expect(await health()).toEqual(HEALTHY);
    advance(RETENTION_INTERVAL_MS + 1);
    expect(await health()).toEqual(UNHEALTHY);
  });
});
