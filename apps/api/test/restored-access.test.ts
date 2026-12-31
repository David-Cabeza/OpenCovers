import { readFileSync } from "node:fs";
import { and, eq, isNull, sql } from "drizzle-orm";
import pg from "pg";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { apiKeys, grants, invitations, services, tables } from "../src/db/schema";
import { sha256Hex } from "../src/lib/reservations";
import { createVenue } from "../src/lib/venue";
import { saturdayAhead } from "./dates";

// The closing of scripts/restore.sh (ADR-0070) and the API, together. It runs the SQL of the script itself, on a
// connection of its own, as psql does. scripts/restore-access.test.mjs has the script, the backup and the API as separate
// programs.

const script = readFileSync(new URL("../../../scripts/restore.sh", import.meta.url), "utf8");
const CLOSING = /-v site="[^\n]*<<'SQL'\n([\s\S]*?)\nSQL\n/.exec(script)![1].replace(":'site'", "'http://localhost:3000'");

/** Leaves the search for a deadlock to the other side, so PostgreSQL always picks the same one to undo. */
const NEVER_LOOKS = "set deadlock_timeout = '1h'";

/** What the closing says, or an error that has undone it. */
async function closeAccess(setting?: typeof NEVER_LOOKS): Promise<{ closed: boolean; token: string }> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    if (setting) await client.query(setting);
    const results = (await client.query(CLOSING)) as unknown as pg.QueryResult[];
    const said = results.flatMap(({ rows }) => rows.map((row) => String(Object.values(row)[0])));
    return { closed: said.at(-1) === "closed", token: /invite\?token=(\S+)/.exec(said.join("\n"))![1] };
  } finally {
    await client.end();
  }
}

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  delete process.env.SIGNUP;
  await db.execute(
    sql`TRUNCATE TABLE idempotency_keys, membership_audit, invitations, account, session, verification, "user", venue_memberships, grants, api_keys, services, tables, webhook_endpoints, reservations, venues RESTART IDENTITY CASCADE`,
  );
});

const pool = db.$client as unknown as { connect: (...args: unknown[]) => unknown };
let holding: pg.Client | undefined;
afterEach(async () => {
  delete (pool as Partial<typeof pool>).connect;
  await holding?.end();
  holding = undefined;
});

/** Stops the next transaction of the engine before it starts. A lone statement borrows its connection with a callback. */
function stopNextTransaction() {
  let arrive!: () => void;
  let go!: () => void;
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  const open = new Promise<void>((resolve) => (go = resolve));
  const { connect } = pool;
  let armed = true;
  pool.connect = (...args) => {
    const connection = connect.apply(pool, args);
    if (args.length > 0 || !armed) return connection;
    armed = false;
    arrive();
    return open.then(() => connection);
  };
  return { reached, go };
}

/** Sets something on the connection of the next transaction, until `reset`. */
function nextTransactionRuns(setting: typeof NEVER_LOOKS) {
  const { connect } = pool;
  let used: pg.PoolClient | undefined;
  pool.connect = async (...args) => {
    const connection = connect.apply(pool, args);
    if (args.length > 0 || used) return connection;
    used = (await connection) as pg.PoolClient;
    await used.query(setting);
    return used;
  };
  return { reset: () => used!.query("reset deadlock_timeout") };
}

/** A connection of its own that keeps a lock until it is released. */
async function hold(statement: string): Promise<() => Promise<void>> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  holding = client;
  await client.query(`begin; ${statement}`);
  return async () => {
    await client.query("commit");
  };
}

/** Until this many statements wait for a lock. */
const waiting = (count: number) =>
  expect
    .poll(async () => {
      const found = sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
      return (await db.execute(found)).rows.length;
    })
    .toBe(count);

type Headers = Record<string, string>;
const V = "/v1/venues/v1";

function send(headers: Headers, method: string, path: string, body?: unknown) {
  return Promise.resolve(
    app.request(path, {
      method,
      headers: { "content-type": "application/json", origin: "http://localhost:3000", "Idempotency-Key": crypto.randomUUID(), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

const signUp = (name: string, token?: string) =>
  send(token ? { "x-invitation-token": token } : {}, "POST", "/api/auth/sign-up/email", {
    name,
    email: `${name}@example.com`,
    password: "password123",
  });

async function person(name: string, token?: string): Promise<{ id: string; headers: Headers }> {
  const res = await signUp(name, token);
  expect(res.status).toBe(200);
  return { id: (await res.json()).user.id, headers: { cookie: res.headers.get("set-cookie")! } };
}

async function key(principal: string, venueId: string): Promise<Headers> {
  const secret = principal.padEnd(40, "k");
  const hash = await sha256Hex(secret);
  await db.insert(apiKeys).values({ hash, principal, role: "admin" });
  await db.insert(grants).values({ keyHash: hash, venueId });
  return { apikey: secret };
}

async function invite(headers: Headers, role: string): Promise<{ id: string; token: string }> {
  const res = await send(headers, "POST", `${V}/invitations`, { role });
  expect(res.status).toBe(201);
  return (await res.json()).invitation;
}

/** A venue at work, with an admin, a key of its own, an instance key and one booking. */
async function scene() {
  const admin = await person("olga");
  await createVenue(db, admin.id, { id: "v1", name: "v1" });
  await db.insert(services).values({ venueId: "v1", name: "dinner", openStart: "00:00", openEnd: "23:59" });
  await db.insert(tables).values({ id: "a", venueId: "v1", name: "a", seats: 4 });
  const guest = { name: "Eva", contact: "eva@example.com" };
  const booked = await send(admin.headers, "POST", `${V}/reservations`, { date: saturdayAhead(), time: "20:00", partySize: 2, guest });
  return { person: admin.headers, venueKey: await key("venue", "v1"), master: await key("master", "*"), booking: (await booked.json()).id as string };
}
type Scene = Awaited<ReturnType<typeof scene>>;

const ACCESS = [
  "api_keys",
  "grants",
  "invitations",
  "venue_memberships",
  "session",
  "account",
  '"user"',
  "webhook_endpoints",
  "venues",
  "self_service_links",
  "reservations",
  "membership_audit",
];

async function access(): Promise<string[]> {
  const rows = await Promise.all(
    ACCESS.map((name) => db.execute<{ row: string }>(sql.raw(`select '${name} ' || to_jsonb(t)::text as row from ${name} t order by 1`))),
  );
  return rows.flatMap((r) => r.rows.map(({ row }) => row));
}

const NEW_KEY = { key: "n".repeat(40), principal: "bot", role: "write" };
const WRITES: [name: string, path: string, body: unknown][] = [
  ["an invitation", `${V}/invitations`, { role: "admin" }],
  ["a key", `${V}/keys`, NEW_KEY],
];

describe("a request that was being served when the access was closed", () => {
  it.each(WRITES)("is refused before its transaction, and writes nothing: %s", async (_name, path, body) => {
    const s = await scene();
    const write = stopNextTransaction();
    const answer = send(s.person, "POST", path, body);
    await write.reached;
    expect((await closeAccess()).closed).toBe(true);
    const before = await access();
    write.go();
    expect((await answer).status).toBe(404);
    expect(await access()).toEqual(before);
  });

  it.each(WRITES)("waits for a closing under way, and is refused: %s", async (_name, path, body) => {
    const s = await scene();
    // The closing stops at the accounts, once it has deleted every session, member and key.
    const release = await hold('select 1 from "user" for update');
    const closing = closeAccess();
    await waiting(1);
    const answer = send(s.person, "POST", path, body);
    await waiting(2);
    await release();
    expect((await closing).closed).toBe(true);
    const before = await access();
    expect((await answer).status).toBe(404);
    expect(await access()).toEqual(before);
  });
});

// An invitation takes its inviter's membership and then the counter of the log. The closing takes the counter and then
// the memberships. One case for each order they can meet in, and for each side PostgreSQL can undo when they cross.
describe("an invitation and the closing, both under way", () => {
  /** Nobody of before is in, and nothing they made lets anybody in. */
  async function nobodyIsIn(s: Scene, token?: string) {
    for (const headers of [s.person, s.venueKey, s.master]) {
      expect((await send(headers, "GET", `${V}/reservations/${s.booking}`)).status).toBe(401);
    }
    if (token) expect((await signUp("late", token)).status).toBe(403);
    const left = await db.select({ by: invitations.invitedBy }).from(invitations).where(and(isNull(invitations.revokedAt), isNull(invitations.redeemedAt)));
    expect(left).toEqual([{ by: null }]);
  }

  /** The closing changed nothing, and said so. */
  async function nothingWasClosed(s: Scene) {
    for (const headers of [s.person, s.venueKey, s.master]) {
      expect((await send(headers, "GET", `${V}/reservations/${s.booking}`)).status).toBe(200);
    }
  }

  const failure = (closing: Promise<unknown>) => closing.then(() => "closed", (error: Error) => error.message);
  const invited = async (answer: Promise<Response>) => (await (await answer).json()).invitation.token as string;

  it("the invitation is first: it is made, and the closing counts it, undoes itself and closes when it is repeated", async () => {
    const s = await scene();
    // It stops with the counter taken.
    const release = await hold("lock table membership_audit in share mode");
    const answer = send(s.person, "POST", `${V}/invitations`, { role: "admin" });
    await waiting(1);
    const closing = failure(closeAccess());
    await waiting(2);
    await release();
    expect((await answer).status).toBe(201);
    expect(await closing).toMatch(/access is still open: 1 in invitations/);
    await nothingWasClosed(s);

    expect((await closeAccess()).closed).toBe(true);
    await nobodyIsIn(s, await invited(answer));
  });

  it("the closing is first and the invitation is undone: it is refused, and the access is closed", async () => {
    const s = await scene();
    // The invitation stops at its inviter's account, with the membership taken.
    const release = await hold('select 1 from "user" for update');
    const answer = send(s.person, "POST", `${V}/invitations`, { role: "admin" });
    await waiting(1);
    const closing = closeAccess(NEVER_LOOKS);
    await waiting(2);
    await release();
    expect((await answer).status).toBe(503);
    expect((await closing).closed).toBe(true);
    await nobodyIsIn(s);
  });

  it("the closing is first and is undone: the invitation is made, and the closing closes when it is repeated", async () => {
    const s = await scene();
    const settings = nextTransactionRuns(NEVER_LOOKS);
    // The closing stops with the counter taken and the memberships still there.
    const release = await hold("lock table membership_audit in share mode");
    const closing = failure(closeAccess());
    await waiting(1);
    const answer = send(s.person, "POST", `${V}/invitations`, { role: "admin" });
    await waiting(2);
    await release();
    expect(await closing).toMatch(/deadlock detected/);
    expect((await answer).status).toBe(201);
    await settings.reset();
    await nothingWasClosed(s);

    expect((await closeAccess()).closed).toBe(true);
    await nobodyIsIn(s, await invited(answer));
  });
});

describe("a sign-up and the closing", () => {
  it("does not take an invitation that the copy holds as spent with nobody in yet", async () => {
    const s = await scene();
    const invitation = await invite(s.person, "admin");
    await db.update(invitations).set({ redeemedAt: sql`now()` }).where(eq(invitations.id, invitation.id));
    expect((await closeAccess()).closed).toBe(true);
    expect((await signUp("newcomer", invitation.token)).status).toBe(403);
  });
});
