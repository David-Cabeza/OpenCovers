// C1: PostgreSQL ends what would hold a venue's writes without limit (ADR-0056). The limits are set short here, before
// the pool is created.
import { setTimeout as sleep } from "node:timers/promises";
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const LIMITS = vi.hoisted(() => {
  const limits = {
    DATABASE_LOCK_TIMEOUT_MS: "500",
    DATABASE_STATEMENT_TIMEOUT_MS: "2500",
    DATABASE_IDLE_TRANSACTION_TIMEOUT_MS: "1500",
  };
  Object.assign(process.env, limits);
  return limits;
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { idempotencyKeys, services, tables, venues, waitlist } from "../src/db/schema";
import { poolSettings } from "../src/demo/settings";
import { addKey } from "../src/lib/api-keys";

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
});
afterAll(() => {
  for (const name of Object.keys(LIMITS)) delete process.env[name];
});
afterEach(() => {
  vi.restoreAllMocks();
});

let venueCount = 0;

async function seedVenue() {
  const venueId = `limits-${++venueCount}`;
  await db.insert(venues).values({ enabled: true, id: venueId, timezone: "Europe/Madrid" });
  await db.insert(services).values({ venueId, name: "all", openStart: "00:00", openEnd: "24:00" });
  await db.insert(tables).values({ id: `${venueId}-t`, venueId, name: "T1", seats: 2 });
  await addKey(db, `key-${venueId}`, `p-${venueId}`, [venueId], "write");
  return venueId;
}

const post = (venueId: string, path: string, key: string, body: unknown) =>
  app.request(`/v1/venues/${venueId}/${path}`, {
    method: "POST",
    headers: { apikey: `key-${venueId}`, "content-type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(body),
  });

const book = (venueId: string) =>
  post(venueId, "reservations", `${venueId}-book`, { date: "2027-03-12", time: "21:00", partySize: 2 });

/** Another session, with no limit of its own, holding what `statement` locks. */
async function hold(statement: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query("begin");
  await client.query(statement, values);
  return client;
}

/** A transaction of the engine's pool that takes the venue's planner lock and then does `rest`. */
function stuckHolding(venueId: string, rest: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<unknown>) {
  let locked!: () => void;
  const holds = new Promise<void>((resolve) => (locked = resolve));
  const outcome = db
    .transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`planner:${venueId}`}, 0))`);
      locked();
      await rest(tx);
    })
    .then(
      () => "committed",
      (error: { code?: string; cause?: { code?: string } }) => error.cause?.code ?? error.code ?? "failed",
    );
  return { holds, outcome };
}

const within = <T>(ms: number, work: Promise<T>) => Promise.race([work, sleep(ms, "still waiting" as const)]);

describe("a transaction that would hold a venue's writes without limit", () => {
  it("is ended when it stays idle, the write it blocked goes through, and the process survives", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const venueId = await seedVenue();
    let wake!: () => void;
    const forgotten = new Promise<void>((resolve) => (wake = resolve));
    const stuck = stuckHolding(venueId, async (tx) => {
      await forgotten;
      await tx.execute(sql`select 1`);
    });
    await stuck.holds;

    try {
      expect((await book(venueId)).status).toBe(200);
    } finally {
      wake();
    }
    expect(await stuck.outcome).not.toBe("committed");
    expect(log.mock.calls.map(([, error]) => (error as { code?: string }).code)).toContain("25P03");
    expect((await db.execute(sql`select 1 as ok`)).rows).toEqual([{ ok: 1 }]);
  });

  it("is cancelled when a statement never ends, and lets go of its locks", async () => {
    const venueId = await seedVenue();
    const stuck = stuckHolding(venueId, (tx) => tx.execute(sql`select pg_sleep(8)`));
    await stuck.holds;

    expect((await book(venueId)).status).toBe(200);
    expect(await stuck.outcome).toBe("57014");
  });

  it("answers venue_busy to a write with no limit of its own, and writes nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const venueId = await seedVenue();
    const key = `${venueId}-wait`;
    const add = async () => post(venueId, "waitlist", key, { partySize: 2 });
    const written = async () => ({
      waiting: (await db.select().from(waitlist).where(eq(waitlist.venueId, venueId))).length,
      keys: (await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.venueId, venueId))).length,
    });

    const holder = await hold("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`idempotency:${venueId}:${key}`]);
    const first = add();
    let answer: Response | "still waiting";
    try {
      answer = await within(4000, first);
    } finally {
      await holder.end();
      await first;
    }

    if (answer === "still waiting") throw new Error("the write waited for the lock without limit");
    expect(answer.status).toBe(503);
    expect(await answer.json()).toEqual({ code: "venue_busy", message: "venue_busy", retryable: true });
    expect(await written()).toEqual({ waiting: 0, keys: 0 });
    expect((await add()).status).toBe(201);
  });
});

describe("the limits of the pool", () => {
  it("do not bind a migration, and are on every connection the pool keeps afterwards", async () => {
    const applied = () => db.execute(sql`select 1 from drizzle.__drizzle_migrations limit 1`);
    const holder = await hold("lock table drizzle.__drizzle_migrations in access exclusive mode");
    try {
      // The control: a request gives up on this lock.
      const request = applied().then(
        () => "read",
        (error: { cause?: { code?: string } }) => error.cause?.code,
      );
      expect(await within(4000, request)).toBe("55P03");

      const migration = migrateDb().then(
        () => "migrated",
        (error: unknown) => error,
      );
      // Past the lock limit and the statement limit.
      await sleep(3000);
      await holder.query("commit");
      expect(await migration).toBe("migrated");
    } finally {
      await holder.end();
    }

    const sessions = await Promise.all(
      Array.from({ length: 10 }, () =>
        db.execute<{ lock: string; statement: string; idle: string }>(sql`
          select current_setting('lock_timeout') as lock, current_setting('statement_timeout') as statement,
            current_setting('idle_in_transaction_session_timeout') as idle, pg_sleep(0.05)`),
      ),
    );
    expect(sessions.map(({ rows: [s] }) => [s!.lock, s!.statement, s!.idle])).toEqual(
      Array.from({ length: 10 }, () => ["500ms", "2500ms", "1500ms"]),
    );
  });

  it("bound a session by default, and cannot be set to no limit", () => {
    expect(poolSettings({})).toMatchObject({
      lock_timeout: 10_000,
      statement_timeout: 30_000,
      idle_in_transaction_session_timeout: 30_000,
    });
    expect(
      poolSettings({
        DATABASE_LOCK_TIMEOUT_MS: "1",
        DATABASE_STATEMENT_TIMEOUT_MS: "120000",
        DATABASE_IDLE_TRANSACTION_TIMEOUT_MS: "45000",
      }),
    ).toMatchObject({ lock_timeout: 1, statement_timeout: 120_000, idle_in_transaction_session_timeout: 45_000 });
    for (const name of Object.keys(LIMITS)) {
      expect(() => poolSettings({ [name]: "0" })).toThrow(name);
      expect(() => poolSettings({ [name]: "-1" })).toThrow(name);
      expect(() => poolSettings({ [name]: "5s" })).toThrow(name);
    }
  });
});
