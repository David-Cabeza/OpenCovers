// Watches the locks of every explicit transaction on a `pg.Pool` connection, which is every transaction the engine
// opens. After a statement that can lock, a second connection asks PostgreSQL what the transaction's backend holds:
// advisory locks from `pg_locks`, row locks from the `pgrowlocks` extension. Nothing is added to the watched connection
// or to src. test/lock-order.ts judges the result, and test/setup.ts fails the test that broke the order.
//
// Seen: transaction-scoped advisory locks, and the row locks of rows that were committed before the transaction
// (FOR UPDATE, FOR NO KEY UPDATE, FOR SHARE, FOR KEY SHARE, and those an UPDATE, a DELETE or a foreign-key check
// takes).
//
// Not seen, so a passing run says nothing about them:
//   - the order among the locks one single statement takes, and among locks of one class;
//   - a wait that leaves no lock behind: on a unique index or an exclusion constraint behind a row another transaction
//     has inserted and not committed;
//   - a row the transaction itself inserted (a venue it created is dropped from what it holds, on purpose);
//   - what a deferred trigger locks at COMMIT (table_allocations_follow_reservation, migration 0069);
//   - a statement outside an explicit transaction;
//   - the rest of a transaction after its own schema change, or after one of another session got in the way;
//   - a lock first taken by one statement text after it has run READS_PER_STATEMENT times, when no later statement of
//     the transaction is read;
//   - any path no test runs. This is a check of observed transactions, not a proof about the code.
import pg from "pg";
import { ACCEPTED, judge, nameOf, type Lock, type LockClass, type LockMode, type Problem } from "./lock-order";

// Schema of the observer's own objects, apart from the engine's.
const SCHEMA = "test_lock_order";

// One function per locked table reads its row locks, so that its plan and its key columns are worked out once: planning
// that query afresh after every statement costs more than running it.
// The key is below 2^32, like a test's gate: two observers of one database must not create the same objects at once.
const SETUP = `
select pg_advisory_xact_lock(9301);
create schema if not exists ${SCHEMA};
create extension if not exists pgrowlocks with schema ${SCHEMA};
create or replace function ${SCHEMA}.reader(rel oid) returns text language plpgsql as $make$
declare
  fn text := 'rows_of_' || rel;
  pk text;
begin
  if to_regprocedure(format('${SCHEMA}.%I(text[])', fn)) is null then
    select string_agg(format('x.%I::text', a.attname), ', ' order by a.attnum) into pk from pg_index i
      join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
      where i.indrelid = rel and i.indisprimary;
    execute format(
      'create or replace function ${SCHEMA}.%I(mine text[]) returns jsonb language plpgsql as $rows$ begin return (
         select coalesce(jsonb_agg(jsonb_build_object(''table'', %L, ''id'', concat_ws(''/'', %s), ''modes'', r.modes, ''xids'', r.xids::text[])), ''[]'')
         from ${SCHEMA}.pgrowlocks(%L) r join %s x on x.ctid = r.locked_row where r.xids::text[] && mine); end $rows$',
      fn, (select relname from pg_class where oid = rel), coalesce(pk, 'x.ctid::text'), rel::regclass, rel::regclass);
  end if;
  return fn;
end $make$;
create or replace function ${SCHEMA}.held(backend int, known text[], keys text[]) returns jsonb language plpgsql as $$
declare
  mine text[];
  relations oid[];
  advisory jsonb;
  rel oid;
  found jsonb;
  held_rows jsonb := '[]';
begin
  -- One read of pg_locks, so that the three answers are of one instant.
  with l as materialized (select * from pg_locks where pid = backend and granted)
  select
    known || coalesce((select array_agg(transactionid::text) from l where locktype = 'transactionid' and mode = 'ExclusiveLock'), '{}'),
    array(select distinct c.oid from l join pg_class c on c.oid = l.relation
      where l.locktype = 'relation' and l.mode in ('RowShareLock', 'RowExclusiveLock') and c.relkind = 'r' and c.relnamespace <> 'pg_catalog'::regnamespace),
    -- A key below 2^32 (classid 0) is a test's own gate. The engine's keys are all hashtextextended.
    (select coalesce(jsonb_agg(jsonb_build_object('key', k, 'hash', (l.classid::bigint << 32) | l.objid::bigint, 'mode', l.mode)), '[]')
      from l left join unnest(keys) k on hashtextextended(k, 0) = (l.classid::bigint << 32) | l.objid::bigint
      where l.locktype = 'advisory' and l.objsubid = 1 and l.classid <> 0)
  into mine, relations, advisory;
  foreach rel in array relations loop
    execute format('select ${SCHEMA}.%I($1)', ${SCHEMA}.reader(rel)) into found using mine;
    held_rows := held_rows || found;
  end loop;
  return jsonb_build_object('xids', mine, 'rows', held_rows, 'advisory', advisory);
end $$;`;

interface Snapshot {
  xids: string[];
  rows: { table: string; id: string; modes: string[]; xids: string[] }[];
  advisory: { key: string | null; hash: string; mode: string }[];
}

const ROW_MODES: [LockMode, RegExp][] = [
  ["update", /^(For )?Update$/],
  ["no key update", /^(For )?No Key Update$/],
  // A multixact names its members' modes without "For".
  ["share", /^(For )?Share$/],
  ["key share", /^(For )?Key Share$/],
];

function locksOf(snapshot: Snapshot): Map<string, Lock> {
  const locks = new Map<string, Lock>();
  const mine = new Set(snapshot.xids);
  for (const row of snapshot.rows) {
    const ours = row.modes.filter((_, i) => mine.has(row.xids[i]!));
    const known = ROW_MODES.find(([, pattern]) => ours.some((m) => pattern.test(m)));
    if (!known) throw new Error(`unknown row lock mode in ${JSON.stringify(row)}`);
    const mode = known[0];
    locks.set(`row:${row.table} ${row.id}`, { cls: `row:${row.table}`, id: row.id, mode });
  }
  for (const { key, hash, mode } of snapshot.advisory) {
    const cls: LockClass = `advisory:${key === null ? "?" : key.split(":")[0]}`;
    const id = key ?? String(hash);
    locks.set(`advisory ${id} ${mode}`, { cls, id, mode: mode === "ShareLock" ? "shared" : "exclusive" });
  }
  return locks;
}

const ROLLBACK_TO = /^\s*rollback\s+to\b/i;
const BEGIN = /^\s*(begin|start transaction)\b/i;
const SAVEPOINT = /^\s*savepoint\b/i;
const SAVEPOINT_END = /^\s*(release\b|rollback\s+to\b)/i;
const END = /^\s*(commit|end|abort|rollback(?!\s+to\b))\b/i;
const SCHEMA_CHANGE = /^\s*(create|alter|drop|truncate|lock)\b/i;
const MAY_LOCK = /^\s*(insert|update|delete|with|rollback\s+to)\b|\bfor\s+(update|share|no\s+key\s+update|key\s+share)\b|advisory/i;
/** These take a lock or go without one: they never wait. */
const NO_WAIT = /\bskip\s+locked\b|\bnowait\b|pg_try_advisory/i;
const NEW_VENUE = /^\s*insert\s+into\s+"?venues"?[\s(]/i;

interface Txn {
  held: Map<string, Lock>;
  xids: string[];
  keys: Set<string>;
  /** Venues this transaction creates. No one else can name one, so its advisory locks can be waited for by no one. */
  created: Set<string>;
  /** A schema change locks whole tables, which the observer would wait on: the rest of the transaction is not watched. */
  blind: boolean;
  /** How many times each statement text has been read. */
  seen: Map<string, number>;
  /**
   * The engine frames of the calls that opened the transaction and each open savepoint, outermost first. A statement's
   * own stack can lack its caller: before Node 24 an await through a thenable (drizzle's query builders) ends the
   * async stack at the microtask, so ACCEPTED is matched against these as well.
   */
  scopes: string[][];
}

/**
 * A loop repeats one statement thousands of times in a bulk erasure, and each read scans the locked tables. Its first
 * rounds already hold every order the loop has, so the rest go unread; their locks show at the next different statement.
 */
const READS_PER_STATEMENT = 4;

type Query = (...args: unknown[]) => unknown;
type PooledClient = { query: Query; processID: number };
/** `@types/pg` leaves these out. */
type ObserverClient = pg.Client & { ref(): void; unref(): void };

class Observer {
  private client: ObserverClient | undefined;
  private last: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: pg.ClientConfig) {}

  private async connect(): Promise<ObserverClient> {
    const client = new pg.Client(this.options) as ObserverClient;
    client.on("error", () => {
      if (this.client === client) this.client = undefined;
    });
    await client.connect();
    await client.query(SETUP);
    await client.query("set lock_timeout = '50ms'");
    // It holds the process only while it reads, so a server a test starts can still exit on SIGTERM.
    client.unref();
    return client;
  }

  /** Null when a table it must read is being truncated or altered. */
  held(backend: number, txn: Txn): Promise<Snapshot | null> {
    const next = this.last.then(async () => {
      const client = (this.client ??= await this.connect());
      client.ref();
      try {
        const result = await client.query(`select ${SCHEMA}.held($1, $2, $3) as held`, [backend, txn.xids, [...txn.keys]]);
        return result.rows[0].held as Snapshot;
      } catch (error) {
        if ((error as { code?: string }).code === "55P03") return null;
        throw error;
      } finally {
        client.unref();
      }
    });
    this.last = next.catch(() => {});
    return next;
  }

  async close() {
    await this.last;
    const client = this.client;
    this.client = undefined;
    client?.ref();
    await client?.end().catch(() => {});
  }
}

/** The caller's stack, formatted only if a problem has to name it: formatting maps every frame to its source. */
function callerStack(): { stack?: string } {
  const limit = Error.stackTraceLimit;
  // The default keeps ten frames, which drizzle's own fill before the engine's caller is reached.
  Error.stackTraceLimit = 60;
  const at = new Error();
  Error.stackTraceLimit = limit;
  return at;
}

/** The engine's frames of a stack, as `function (path:line:col)` relative to apps/api. */
export function framesOf(at: { stack?: string }): string[] {
  return (at.stack ?? "")
    .split("\n")
    .filter((line) => line.includes("/apps/api/") && !line.includes("/lock-observer.ts") && !line.includes("node_modules"))
    .map((line) => line.trim().replace(/^at /, "").replace(/[^\s(]*\/apps\/api\//, ""));
}

/**
 * The engine frames of the call that checked out each connection. A transaction's BEGIN runs after an await, where
 * Node 22 has no caller in the stack at all; `pool.connect()` is called from the engine's own function.
 */
const checkouts = new WeakMap<object, string[]>();

function instrument(client: PooledClient, observer: Observer, report: (line: string) => void) {
  const run = client.query.bind(client);
  let txn: Txn | null = null;
  client.query = (...args: unknown[]) => {
    const [first, second] = args as [string | { text?: string; values?: unknown[] }, unknown];
    const text = typeof first === "string" ? first : first?.text;
    // A callback or a submittable is `pool.query`, one statement in its own transaction: nothing to order.
    if (typeof text !== "string" || typeof args.at(-1) === "function") return run(...args);
    if (BEGIN.test(text)) txn = { held: new Map(), xids: [], keys: new Set(), blind: false, created: new Set(), seen: new Map(), scopes: [[...(checkouts.get(client) ?? []), ...framesOf(callerStack())]] };
    else if (txn && SAVEPOINT.test(text)) txn.scopes.push(framesOf(callerStack()));
    else if (txn && SAVEPOINT_END.test(text)) txn.scopes.length > 1 && txn.scopes.pop();
    else if (END.test(text)) txn = null;
    else if (txn && SCHEMA_CHANGE.test(text)) txn.blind = true;
    const current = txn;
    const values = Array.isArray(second) ? second : typeof first === "object" ? first.values : undefined;
    if (current && NEW_VENUE.test(text)) for (const value of values ?? []) if (typeof value === "string") current.created.add(value);
    if (!current || current.blind || !MAY_LOCK.test(text)) return run(...args);
    const reads = (current.seen.get(text) ?? 0) + 1;
    current.seen.set(text, reads);

    const at = callerStack();
    if (/advisory/i.test(text)) {
      const literal = /hashtextextended\('([^']*)'/.exec(text)?.[1];
      const key = literal ?? values?.[0];
      if (typeof key === "string") current.keys.add(key);
    }
    // Every advisory statement is read: its text is the same for every key.
    else if (reads > READS_PER_STATEMENT && !ROLLBACK_TO.test(text)) return run(...args);
    return (async () => {
      const result = await run(...args);
      try {
        const snapshot = await observer.held(client.processID, current);
        // The observer reads the locked tables, so it queues behind a `truncate` that waits for this very transaction.
        if (!snapshot) {
          current.blind = true;
          return result;
        }
        const now = locksOf(snapshot);
        // A venue row this transaction inserted is held by it alone: nothing can wait on it.
        const shared = (lock: Lock) =>
          !(lock.cls.startsWith("advisory:") && lock.id.split(":").some((part) => current.created.has(part))) &&
          !(lock.cls === "row:venues" && current.created.has(lock.id));
        const held = [...current.held.values()].filter(shared);
        const acquired = [...now].filter(([key, lock]) => current.held.get(key)?.mode !== lock.mode).map(([, lock]) => lock);
        current.xids = [...new Set(snapshot.xids)];
        current.held = now;
        const own = framesOf(at);
        const frames = [...current.scopes.flat(), ...own];
        const accepted = (problem: Problem) =>
          ACCEPTED.some(
            (a) => a.rule === problem.rule && a.acquired === nameOf(problem.acquired) && a.held === (problem.held && nameOf(problem.held)) && frames.some((f) => a.frame.test(f)),
          );
        for (const problem of judge(held, acquired.filter(shared), NO_WAIT.test(text))) if (!accepted(problem)) report(describe(problem, text, own.length > 0 ? own : frames));
      } catch (error) {
        report(`lock observer failed: ${String(error)} | ${text.slice(0, 120)}`);
      }
      return result;
    })();
  };
}

function describe({ rule, acquired, held }: Problem, statement: string, site: string[]): string {
  const lock = (l: Lock) => `${nameOf(l)} [${l.mode}]`;
  const source = site.filter((frame) => frame.includes("src/"));
  const where = (source.length > 0 ? source : site).slice(0, 3).join(" <- ");
  return `${rule}: ${lock(acquired)}${held ? ` while holding ${lock(held)}` : ""} | ${where} | ${statement.slice(0, 120)}`;
}

const observers = new Set<Observer>();

const found = new Set<string>();

/** Adds the problems seen in another process (test/harness/setup.ts). */
export function reportLockProblems(problems: string[]): void {
  for (const problem of problems) found.add(problem);
}

/** The problems seen since the last call, each once. */
export function lockOrderProblems(): string[] {
  const problems = [...found];
  found.clear();
  return problems;
}

/** Watches every connection every `pg.Pool` of this process opens from now on. Returns what closes the observers. */
export function watchLocks(): () => Promise<void> {
  const ofPool = new WeakMap<pg.Pool, Observer>();
  const prototype = pg.Pool.prototype as unknown as { emit: Query; end: Query; connect: Query };
  const { emit, end, connect } = prototype;
  prototype.connect = function (this: pg.Pool, ...args: unknown[]) {
    const frames = framesOf(callerStack());
    const result = connect.apply(this, args) as unknown;
    if (result instanceof Promise) return result.then((client: object) => (checkouts.set(client, frames), client));
    return result;
  };
  prototype.emit = function (this: pg.Pool & { options: pg.ClientConfig }, ...args: unknown[]) {
    if (args[0] === "connect") {
      let observer = ofPool.get(this);
      if (!observer) {
        observer = new Observer({ connectionString: this.options.connectionString });
        ofPool.set(this, observer);
        observers.add(observer);
      }
      instrument(args[1] as PooledClient, observer, (line) => found.add(line));
    }
    return emit.apply(this, args);
  };
  prototype.end = function (this: pg.Pool, ...args: unknown[]) {
    const observer = ofPool.get(this);
    // A test resets its database once its pool has ended, so the observer leaves first.
    const closed = observer ? observer.close() : Promise.resolve();
    ofPool.delete(this);
    if (typeof args.at(-1) === "function") {
      void closed.then(() => end.apply(this, args));
      return undefined;
    }
    return closed.then(() => end.apply(this, args));
  };
  return async () => {
    prototype.emit = emit;
    prototype.end = end;
    prototype.connect = connect;
    await Promise.all([...observers].map((observer) => observer.close()));
    observers.clear();
  };
}
