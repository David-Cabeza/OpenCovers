import { createServer, type AddressInfo, type Socket } from "node:net";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { createReadiness, READINESS_CACHE_MS, READINESS_DEADLINE_MS } from "../src/lib/readiness";

const READY = { status: 200, body: { ok: true } };
const NOT_READY = { status: 503, body: { ok: false } };

async function route() {
  const res = await app.request("/health/ready");
  return { status: res.status, body: await res.json() };
}

const elapsed = performance.now.bind(performance);
let skipped = 0;

/** Past the cache, moving the clock it reads and nothing else: every timer stays real. */
function nextProbe() {
  skipped += READINESS_CACHE_MS + 1;
  vi.spyOn(performance, "now").mockImplementation(() => elapsed() + skipped);
}

const pools: pg.Pool[] = [];
const poolOf = (connectionString: string) => {
  const pool = new pg.Pool({ connectionString, max: 4 });
  pool.on("error", () => {});
  pools.push(pool);
  return pool;
};

beforeAll(async () => {
  await migrateDb();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.end()));
});

describe("GET /health/ready", () => {
  it("answers 200 and nothing but ok when the database holds every migration", async () => {
    nextProbe();
    const res = await app.request("/health/ready");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"ok":true}');
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("answers 503 while the newest migration is not applied, with /health still up", async () => {
    const newest = sql`select id from drizzle.__drizzle_migrations order by created_at desc limit 1`;
    const [row] = (await db.execute(sql`delete from drizzle.__drizzle_migrations where id = (${newest}) returning *`)).rows;
    try {
      nextProbe();
      expect(await route()).toEqual(NOT_READY);
      expect((await app.request("/health")).status).toBe(200);
    } finally {
      await db.execute(
        sql`insert into drizzle.__drizzle_migrations (id, hash, created_at) values (${row.id}, ${row.hash}, ${row.created_at})`,
      );
    }
    nextProbe();
    expect(await route()).toEqual(READY);
  });

  it("answers 503 within the deadline when the database is slow, and 200 once it is back", async () => {
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    try {
      await holder.query("begin");
      await holder.query("lock table drizzle.__drizzle_migrations in access exclusive mode");
      nextProbe();
      const asked = performance.now();
      expect(await route()).toEqual(NOT_READY);
      expect(performance.now() - asked).toBeLessThan(READINESS_DEADLINE_MS + 1_000);
    } finally {
      await holder.end();
    }
    nextProbe();
    expect(await route()).toEqual(READY);
  });

  it("asks the database once however often it is called", async () => {
    nextProbe();
    const connect = vi.spyOn(db.$client, "connect");
    const answers = await Promise.all(Array.from({ length: 200 }, route));
    for (let i = 0; i < 50; i++) answers.push(await route());
    expect(answers.filter((a) => a.status === 200)).toHaveLength(250);
    expect(connect).toHaveBeenCalledTimes(1);
  });
});

describe("the readiness check", () => {
  it("answers false when nothing listens where the database should be", async () => {
    expect(await createReadiness(poolOf("postgres://postgres:postgres@127.0.0.1:1/none"))()).toBe(false);
  });

  it("gives up on a database that never answers, and keeps one connection waiting, not one per call", async () => {
    const sockets: Socket[] = [];
    const silent = createServer((socket) => sockets.push(socket));
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    const ready = createReadiness(poolOf(`postgres://postgres:postgres@127.0.0.1:${(silent.address() as AddressInfo).port}/none`));
    try {
      expect(await Promise.all([ready(), ready(), ready()])).toEqual([false, false, false]);
      nextProbe();
      expect(await ready()).toBe(false);
      expect(sockets).toHaveLength(1);
    } finally {
      for (const socket of sockets) socket.destroy();
      silent.close();
    }
  });

  it("closes a connection that did not answer instead of returning it to the pool", async () => {
    const pool = poolOf(process.env.DATABASE_URL!);
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    try {
      await holder.query("begin");
      await holder.query("lock table drizzle.__drizzle_migrations in access exclusive mode");
      expect(await createReadiness(pool)()).toBe(false);
      // While the lock still holds: the connection is dropped, not waited for.
      await vi.waitFor(() => expect(pool.totalCount).toBe(0), { timeout: READINESS_DEADLINE_MS });
    } finally {
      await holder.end();
    }
  });
});
