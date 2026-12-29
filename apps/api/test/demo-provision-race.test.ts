// An account is deleted only when it has no sandbox (ADR-0022, decision 9). A build of the same account that has not
// committed yet must count: deleting the account under it would cascade the new `demo_sandbox` row away and leave a
// venue with no marker, which the startup guard refuses and nothing can purge.
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { demoSandboxes, user } from "../src/db/schema";
import { cleanupExpiredSandboxes, deleteSandboxlessAccount } from "../src/demo/cleanup";
import { assertDemoDatabase } from "../src/demo/guard";
import { createSandbox, inSlot, lockAccountSandbox, provisionSandbox } from "../src/demo/provision";
import type { Db } from "../src/lib/venue";

const DAY = 24 * 3_600_000;

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  vi.stubEnv("DEMO_MODE", "1");
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
  await db.execute(
    sql`TRUNCATE TABLE demo_sandbox, account, session, verification, "user", venue_memberships, sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guests, guest_audit, self_service_links, grants, api_keys, services, tables, floor_items, webhook_endpoints, venue_online_booking, venues RESTART IDENTITY CASCADE`,
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

let n = 0;
async function account(createdAt = new Date()): Promise<string> {
  const id = `race-${++n}-${Math.random().toString(36).slice(2, 8)}`;
  await db.insert(user).values({ id, name: id, email: `${id}@example.com`, emailVerified: true, createdAt, updatedAt: createdAt });
  return id;
}

async function waiters(): Promise<number> {
  const { rows } = await db.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid WHERE a.datname = current_database() AND NOT l.granted`,
  );
  return rows[0]!.n;
}

/**
 * Holds the global admission lock on its own connection. A build takes it after the venue and its data are written
 * and before the `demo_sandbox` row, so a build stops there, uncommitted, until `release`.
 */
async function holdBuilds() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query(`select pg_advisory_lock(hashtextextended('demo-admission', 0))`);
  return {
    release: async () => {
      await client.end();
    },
  };
}

/**
 * The build of `provisionSandbox` without its first read, so it is in the queue when this returns. With that read,
 * nothing orders two calls made one after the other: the one whose read ends first takes the queue place.
 */
function queueBuild(userId: string): ReturnType<typeof provisionSandbox> {
  return inSlot(() =>
    db.transaction(async (guard) => {
      const tx = guard as unknown as Db;
      await lockAccountSandbox(tx, userId);
      return createSandbox(tx, userId, {});
    }),
  );
}

async function unmarkedVenues(): Promise<number> {
  const { rows } = await db.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM venues v WHERE NOT EXISTS (SELECT 1 FROM demo_sandbox s WHERE s.venue_id = v.id)`,
  );
  return rows[0]!.n;
}

describe("deleting an account while its sandbox is being built", () => {
  it("a session refused as busy keeps the account whose first build is still running", async () => {
    vi.stubEnv("DEMO_PROVISION_CONCURRENCY", "1");
    vi.stubEnv("DEMO_PROVISION_QUEUE", "1");
    const a = await account();
    const b = await account();
    const gate = await holdBuilds();
    let first!: ReturnType<typeof provisionSandbox>;
    let queued!: ReturnType<typeof provisionSandbox>;
    let deleted!: Promise<boolean>;
    try {
      first = provisionSandbox(db, a);
      await vi.waitFor(async () => expect(await waiters()).toBe(1), { timeout: 15000 });
      // Another visitor takes the only queue place, so a second session of `a` is refused before any lock.
      queued = queueBuild(b);
      await expect(provisionSandbox(db, a)).rejects.toMatchObject({ reason: "busy" });
      // What the session hook does with that refusal (lib/auth.ts onSession).
      deleted = deleteSandboxlessAccount(db, a);
      await vi.waitFor(async () => expect(await waiters()).toBe(2), { timeout: 15000 });
    } finally {
      await gate.release();
    }
    const built = await first;
    expect(built.created).toBe(true);
    expect(await deleted).toBe(false);
    expect((await queued).created).toBe(true);

    const [row] = await db.select().from(demoSandboxes).where(eq(demoSandboxes.userId, a));
    expect(row?.venueId).toBe(built.venueId);
    expect(await unmarkedVenues()).toBe(0);
    await expect(assertDemoDatabase(db, true)).resolves.toBeUndefined();
  });

  it("the orphan sweep keeps an old account whose sandbox is being built", async () => {
    const a = await account(new Date(Date.now() - 15 * DAY));
    const gate = await holdBuilds();
    let build!: ReturnType<typeof provisionSandbox>;
    let cleanup!: ReturnType<typeof cleanupExpiredSandboxes>;
    try {
      build = provisionSandbox(db, a);
      await vi.waitFor(async () => expect(await waiters()).toBe(1), { timeout: 15000 });
      // The sweep lists `a` as an orphan: its sandbox row is not committed yet.
      cleanup = cleanupExpiredSandboxes(db);
      await vi.waitFor(async () => expect(await waiters()).toBe(2), { timeout: 15000 });
    } finally {
      await gate.release();
    }
    expect((await build).created).toBe(true);
    expect(await cleanup).toMatchObject({ orphanAccounts: 0 });
    expect(await db.select().from(demoSandboxes).where(eq(demoSandboxes.userId, a))).toHaveLength(1);
    expect(await unmarkedVenues()).toBe(0);
  });
});
