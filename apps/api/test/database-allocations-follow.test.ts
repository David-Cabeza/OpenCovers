// ADR-0049: a table allocation is active exactly while its reservation is booked or seated (N2), and has its venue
// and window (N3). The database refuses the drift, whatever writes it. Each test writes by SQL, skipping the API.
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { CHECKS } from "./invariants";

const V = "afr-v";
const OTHER = "afr-w";
const RULE = "table_allocations_follow_reservation";
const HOLDING = ["booked", "seated"];
const STATUSES = [...HOLDING, "attended", "no_show", "cancelled"];
const HIGHER = ["repeatable read", "serializable"];

let c: Client;
let second: Client;

const connect = async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  // A test that leaves a lock behind fails here instead of hanging.
  await client.query("set lock_timeout = '5s'");
  return client;
};

beforeAll(async () => {
  await migrateDb();
  c = await connect();
  second = await connect();
});

afterAll(async () => {
  await c.end();
  await second.end();
  await db.$client.end();
});

const wipe = () => c.query("truncate idempotency_keys, table_allocations, reservations, venues restart identity cascade");

beforeEach(async () => {
  await wipe();
  await c.query("insert into venues (id, timezone) values ($1, 'UTC'), ($2, 'UTC')", [V, OTHER]);
});

// The tests leave states other rules forbid (a cancellation with no tombstone): none stays for the sweep.
afterEach(async () => {
  await c.query("rollback");
  await second.query("rollback");
  await wipe();
});

const start = (day: number) => `2030-01-${String(day).padStart(2, "0")}T20:00:00Z`;
const end = (day: number) => `2030-01-${String(day).padStart(2, "0")}T22:00:00Z`;

const reservation = (id: string, status = "booked", day = 1) =>
  c.query(
    "insert into reservations (id, venue_id, date, starts_at, ends_at, party_size, status) values ($1, $2, $3, $4, $5, 2, $6)",
    [id, V, start(day).slice(0, 10), start(day), end(day), status],
  );

const allocation = (
  client: Client,
  id: string,
  { active = true, venue = V, day = 1, table = `t-${id}` }: { active?: boolean; venue?: string; day?: number; table?: string } = {},
) =>
  client.query(
    "insert into table_allocations (reservation_id, venue_id, table_id, starts_at, ends_at, active) values ($1, $2, $3, $4, $5, $6)",
    [id, venue, table, start(day), end(day), active],
  );

const refused = (run: Promise<unknown>) => expect(run).rejects.toMatchObject({ code: "23000", constraint: RULE });

/** How many stored allocations break N2 or N3, by the queries the sweep runs after every test. */
async function broken(): Promise<number> {
  let n = 0;
  for (const check of [CHECKS.alloc_active_mismatch!, CHECKS.alloc_window_mismatch!]) n += (await c.query(check)).rowCount!;
  return n;
}

const stored = async (id: string) =>
  (
    await c.query(
      "select r.status, r.starts_at as r_starts, a.active, a.starts_at from reservations r left join table_allocations a on a.reservation_id = r.id where r.id = $1",
      [id],
    )
  ).rows;

describe("the database refuses an allocation that does not follow its reservation", () => {
  it("accepts every pair the engine writes", async () => {
    for (const [i, status] of STATUSES.entries()) {
      await reservation(status, status);
      if (status !== "cancelled") await allocation(c, status, { active: HOLDING.includes(status), table: `t${i}` });
    }
  });

  it("judges a transaction at its commit, not between its statements", async () => {
    await reservation("a");
    await allocation(c, "a");
    await c.query("begin");
    await c.query("update reservations set status = 'no_show', starts_at = $1, ends_at = $2 where id = 'a'", [start(2), end(2)]);
    await c.query("update table_allocations set active = false, starts_at = $1, ends_at = $2", [start(2), end(2)]);
    await c.query("commit");
    expect(await stored("a")).toMatchObject([{ status: "no_show", active: false }]);
  });

  it.each(["attended", "no_show", "cancelled"])("no allocation of a %s reservation is active", async (status) => {
    await reservation("a");
    await allocation(c, "a");
    await refused(c.query("update reservations set status = $1 where id = 'a'", [status]));
    await reservation("b", status, 2);
    await refused(allocation(c, "b", { day: 2 }));
    expect(await broken()).toBe(0);
  });

  it.each(HOLDING)("no allocation of a %s reservation is inactive", async (status) => {
    await reservation("a", status);
    await refused(allocation(c, "a", { active: false }));
    await allocation(c, "a");
    await refused(c.query("update table_allocations set active = false"));
    expect(await broken()).toBe(0);
  });

  it.each(["starts_at", "ends_at"])("an allocation has the %s of its reservation", async (column) => {
    await reservation("a");
    await allocation(c, "a");
    await refused(c.query(`update reservations set ${column} = ${column} + interval '1 minute'`));
    await refused(c.query(`update table_allocations set ${column} = ${column} + interval '1 minute'`));
    await reservation("b", "booked", 2);
    await refused(allocation(c, "b", { day: 3 }));
    expect(await broken()).toBe(0);
  });

  it("an allocation has the venue of its reservation", async () => {
    await reservation("a");
    await refused(allocation(c, "a", { venue: OTHER }));
    await allocation(c, "a");
    await refused(c.query("update reservations set venue_id = $1", [OTHER]));
    await refused(c.query("update table_allocations set venue_id = $1", [OTHER]));
    expect(await broken()).toBe(0);
  });

  it("an allocation given to another reservation follows that one", async () => {
    await reservation("a");
    await reservation("b", "booked", 2);
    await allocation(c, "a");
    await refused(c.query("update table_allocations set reservation_id = 'b'"));
    expect(await broken()).toBe(0);
  });

  // pg_dump's scripts and pg_restore set search_path to empty before they load rows.
  it("checks a writer whose search_path is empty the same way", async () => {
    await reservation("a");
    const load = async (active: boolean) => {
      await c.query("begin");
      await c.query("set local search_path = ''");
      await c.query(
        "insert into public.table_allocations (reservation_id, venue_id, table_id, starts_at, ends_at, active) values ('a', $1, $2, $3, $4, $5)",
        [V, `t-${active}`, start(1), end(1), active],
      );
      await c.query("commit");
    };
    await load(true);
    await refused(load(false));
  });
});

describe("a write above read committed, where the check cannot see what others committed", () => {
  it.each(HIGHER)("is refused at %s, from either table, even when it keeps the rules", async (level) => {
    const why = { code: "23000", constraint: RULE, message: expect.stringContaining("needs READ COMMITTED") };
    await reservation("a");

    await c.query(`begin isolation level ${level}`);
    await allocation(c, "a");
    await expect(c.query("commit")).rejects.toMatchObject(why);
    expect(await stored("a")).toMatchObject([{ active: null }]);

    await c.query(`begin isolation level ${level}`);
    await c.query("update reservations set status = 'no_show' where id = 'a'");
    await expect(c.query("commit")).rejects.toMatchObject(why);
    expect(await stored("a")).toMatchObject([{ status: "booked" }]);
  });

  it("is accepted at read uncommitted, which PostgreSQL runs as read committed", async () => {
    await reservation("a");
    await c.query("begin isolation level read uncommitted");
    await allocation(c, "a");
    await c.query("commit");
    expect(await stored("a")).toMatchObject([{ active: true }]);
  });

  // The case that needs the refusal: the status writer's snapshot has no allocation to judge.
  it.each(HIGHER)("stops a status change at %s that did not see an allocation committed meanwhile", async (level) => {
    await reservation("a");
    await c.query(`begin isolation level ${level}`);
    await c.query("select 1 from reservations");
    await allocation(second, "a");
    await c.query("update reservations set status = 'no_show' where id = 'a'");
    await refused(c.query("commit"));
    expect(await broken()).toBe(0);
  });
});

describe("two transactions cannot each pass their check and commit a pair that breaks the rule", () => {
  const CHANGES = {
    status: "update reservations set status = 'no_show' where id = 'a'",
    window: "update reservations set starts_at = starts_at + interval '1 day', ends_at = ends_at + interval '1 day' where id = 'a'",
  };
  const kinds = Object.keys(CHANGES) as (keyof typeof CHANGES)[];

  const pid = async (client: Client) => (await client.query("select pg_backend_pid() as pid")).rows[0].pid as number;

  /** Resolves once the backend is stopped on a lock another transaction holds. */
  const blocked = async (backend: number) => {
    const watcher = await connect();
    try {
      await expect
        .poll(async () => (await watcher.query("select wait_event_type from pg_stat_activity where pid = $1", [backend])).rows[0]?.wait_event_type)
        .toBe("Lock");
    } finally {
      await watcher.end();
    }
  };

  it.each(kinds)("a %s change first: the allocation's commit waits for it and is refused", async (kind) => {
    await reservation("a");
    const inserter = await pid(second);
    await c.query("begin");
    await c.query(CHANGES[kind]);
    await second.query("begin");
    await allocation(second, "a");
    const insert = refused(second.query("commit"));
    await blocked(inserter);
    await c.query("commit");
    await insert;
    expect(await broken()).toBe(0);
  });

  it.each(kinds)("an allocation first: the %s change waits for it and its commit is refused", async (kind) => {
    await reservation("a");
    const changer = await pid(c);
    await second.query("begin");
    // Runs the check now, so the test can hold the transaction between its check and its commit.
    await second.query("set constraints all immediate");
    await allocation(second, "a");
    await c.query("begin");
    const change = c.query(CHANGES[kind]);
    await blocked(changer);
    await second.query("commit");
    await change;
    await refused(c.query("commit"));
    expect(await broken()).toBe(0);
  });
});

describe("a fuzz of random SQL writes", () => {
  const TRANSACTIONS = 1500;
  const RESERVATIONS = 12;
  const SEED = 42;

  it("never commits a pair that breaks N2 or N3", { timeout: 120_000 }, async () => {
    let state = SEED;
    const random = (n: number) => {
      // mulberry32: the same writes on every run.
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (((t ^ (t >>> 14)) >>> 0) % n);
    };
    const pick = <T>(of: readonly T[]) => of[random(of.length)]!;
    const id = () => `r${random(RESERVATIONS)}`;
    const day = () => 1 + random(8);
    const table = () => `t${random(20)}`;
    const venue = () => (random(4) === 0 ? OTHER : V);

    const writes: (() => [string, unknown[]])[] = [
      () => ["update reservations set status = $2 where id = $1", [id(), pick(STATUSES)]],
      () => {
        const d = day();
        return ["update reservations set starts_at = $2, ends_at = $3 where id = $1", [id(), start(d), end(d)]];
      },
      () => ["update reservations set venue_id = $2 where id = $1", [id(), venue()]],
      () => ["update table_allocations set active = $2 where reservation_id = $1", [id(), random(2) === 0]],
      () => {
        const d = day();
        return ["update table_allocations set starts_at = $2, ends_at = $3 where reservation_id = $1", [id(), start(d), end(d)]];
      },
      () => ["update table_allocations set venue_id = $2 where reservation_id = $1", [id(), venue()]],
      () => ["update table_allocations set reservation_id = $2 where reservation_id = $1", [id(), id()]],
      () => {
        const d = day();
        return [
          "insert into table_allocations (reservation_id, venue_id, table_id, starts_at, ends_at, active) values ($1, $2, $3, $4, $5, $6)",
          [id(), venue(), table(), start(d), end(d), random(2) === 0],
        ];
      },
      // The next four keep the rules, so the state the raw writes start from keeps changing.
      () => [
        "insert into table_allocations select id, venue_id, $2, starts_at, ends_at, status in ('booked', 'seated') from reservations where id = $1",
        [id(), table()],
      ],
      () => ["delete from table_allocations where reservation_id = $1", [id()]],
      () => [
        "with r as (update reservations set status = $2 where id = $1 returning id, status) update table_allocations a set active = r.status in ('booked', 'seated') from r where a.reservation_id = r.id",
        [id(), pick(STATUSES)],
      ],
      () => {
        const d = day();
        return [
          "with r as (update reservations set starts_at = $2, ends_at = $3 where id = $1 returning id) update table_allocations a set starts_at = $2, ends_at = $3 from r where a.reservation_id = r.id",
          [id(), start(d), end(d)],
        ];
      },
    ];

    for (let i = 0; i < RESERVATIONS; i++) {
      await reservation(`r${i}`, "booked", 1 + (i % 8));
      await allocation(c, `r${i}`, { day: 1 + (i % 8), table: `t${i}` });
    }

    let committed = 0;
    let refusals = 0;
    for (let i = 0; i < TRANSACTIONS; i++) {
      await c.query("begin");
      try {
        for (let n = 1 + random(3); n > 0; n--) await c.query(...pick(writes)());
        await c.query("commit");
        committed++;
      } catch (error) {
        const { code, constraint } = error as { code?: string; constraint?: string };
        await c.query("rollback");
        if (constraint === RULE) refusals++;
        // The other two refusals these writes can meet: the table is taken, or the reservation already has it.
        else if (code !== "23P01" && code !== "23505") throw error;
        continue;
      }
      expect(await broken(), `after transaction ${i}, seed ${SEED}`).toBe(0);
    }
    // Both outcomes happen often, so the loop above judged real writes and real refusals.
    expect(committed).toBeGreaterThan(TRANSACTIONS / 10);
    expect(refusals).toBeGreaterThan(TRANSACTIONS / 10);
  });
});
