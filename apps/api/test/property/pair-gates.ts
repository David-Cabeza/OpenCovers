// Lock-point barriers for the deadlock property (property 7). Test-only.
//
// A row trigger on each gated table calls a gate before the row is written: it takes a session advisory lock the test may
// be holding and lets it go at once, then sleeps a little. While the test holds the gate, every writer that reaches its
// first write to that table stops there, with the row locks it took on the way. A BEFORE row trigger fires after the
// row's own lock is taken, so the stopped writer holds it. Releasing the gates one at a time, in an order the property
// chooses, lines two writers up at their lock points: each holds what it took so far and wants what the other holds.
// event-park.ts holds a writer after its last write; this stops it in the middle.
import pg from "pg";
import { sql } from "drizzle-orm";
import { db } from "../../src/db/client";

/** The gated tables. A gate is the table's index plus GATE_BASE. */
export const GATES = ["venues", "reservations", "table_allocations", "guests", "waitlist", "self_service_links", "events"] as const;
type Gate = (typeof GATES)[number];
const GATE_BASE = 7_700;

export async function installGates() {
  await db.execute(
    sql.raw(`
    create or replace function test_pair_gate() returns trigger language plpgsql as $$
    begin
      perform pg_advisory_lock(${GATE_BASE} + TG_ARGV[0]::int);
      perform pg_advisory_unlock(${GATE_BASE} + TG_ARGV[0]::int);
      perform pg_sleep(random() * 0.002);
      if TG_OP = 'DELETE' then return old; end if;
      return new;
    end $$;`),
  );
  for (const [i, table] of GATES.entries()) {
    await db.execute(
      sql.raw(`
      drop trigger if exists test_pair_gate on ${table};
      create trigger test_pair_gate before insert or update or delete on ${table}
        for each row execute function test_pair_gate('${i}');`),
    );
  }
}

export async function dropGates() {
  for (const table of GATES) await db.execute(sql.raw(`drop trigger if exists test_pair_gate on ${table}`));
  await db.execute(sql.raw(`drop function if exists test_pair_gate()`));
}

/**
 * A lock point the test can hold: a gate (the first write of a writer to a table), or a row lock held from outside, the
 * way guest-chain-lock-order.test.ts and erasure-lock-order.test.ts stop a writer after the locks it took so far. A key
 * share hold stops only a writer that locks the row for update; a for update hold stops every writer that locks it.
 * A row lock stops a writer at a SELECT ... FOR UPDATE, which no trigger sees.
 */
export type Point = { gate: Gate } | { table: "guests" | "reservations" | "waitlist"; id: string; venue: string; mode: "for key share" | "for update" };

/**
 * Holds the points; `release` lets one go, `releaseAll` the rest. Each gate and each row has a session of its own. The two
 * modes of one row share it: two sessions would block each other before any writer started. `for update` is taken last,
 * above a savepoint, so releasing it leaves the key share held.
 */
export async function holdPoints(points: Point[]) {
  const held = new Map<string, { client: pg.Client; modes: Set<string> }>();
  const targetOf = (point: Point) => ("gate" in point ? point.gate : `${point.table}:${point.venue}:${point.id}`);
  const modeOf = (point: Point) => ("gate" in point ? "gate" : point.mode);
  const end = async (target: string) => {
    const session = held.get(target);
    held.delete(target);
    await session?.client.end().catch(() => {}); // ending the session releases its lock or ends its transaction
  };
  const release = async (point: Point) => {
    const session = held.get(targetOf(point));
    if (!session?.modes.delete(modeOf(point))) return;
    if (session.modes.size === 0) await end(targetOf(point));
    else if (modeOf(point) === "for update") await session.client.query("rollback to savepoint stronger");
  };
  const releaseAll = () => Promise.all([...held.keys()].map(end)).then(() => undefined);
  try {
    for (const point of [...points].sort((a, b) => Number(modeOf(a) === "for update") - Number(modeOf(b) === "for update"))) {
      let session = held.get(targetOf(point));
      if (!session) {
        session = { client: new pg.Client({ connectionString: process.env.DATABASE_URL }), modes: new Set() };
        await session.client.connect();
        held.set(targetOf(point), session);
        if (!("gate" in point)) await session.client.query("begin");
      }
      if ("gate" in point) await session.client.query(`select pg_advisory_lock(${GATE_BASE + GATES.indexOf(point.gate)})`);
      else {
        if (point.mode === "for update") await session.client.query("savepoint stronger");
        await session.client.query(`select 1 from ${point.table} where venue_id = $1 and id = $2 ${point.mode}`, [point.venue, point.id]);
      }
      session.modes.add(modeOf(point));
    }
  } catch (err) {
    await releaseAll();
    throw err;
  }
  return { release, releaseAll };
}

/** Sessions of this database waiting on any lock: a gate, a row, an advisory lock. */
async function lockWaiters(): Promise<number> {
  const r = await db.execute(
    sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
  );
  return Number((r.rows[0] as { n: number }).n);
}

/**
 * Resolves once every writer still running is waiting on a lock, three polls in a row: the writers have all stopped, at a
 * gate, on each other, or both. `running` is how many have not settled. A deadlocked pair also looks like this; the
 * database ends it after deadlock_timeout and the caller sees the error.
 */
export async function quiesce(running: () => number, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let stable = 0;
  while (stable < 3) {
    const n = running();
    stable = n === 0 || (await lockWaiters()) >= n ? stable + 1 : 0;
    if (Date.now() > deadline) throw new Error("the writers neither settled nor stopped on a lock");
    await new Promise((resolve) => setTimeout(resolve, 4));
  }
}
