// lib/auth-password.ts: a password replaced while a request that counted on the previous one is still running wins.
// Each case replaces it at one exact point of the request, from inside the call Better Auth makes there.
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { session } from "../src/db/schema";
import { auth } from "../src/lib/auth";
import { resetPassword } from "../src/lib/password-reset";

const OLD = "la-vieja-123";
const NEW = "la-nueva-456";
const OTHER = "la-tercera-789";

const { password, internalAdapter } = await auth.$context;

interface Person {
  id: string;
  email: string;
  cookie: string;
}

async function signUp(name: string): Promise<Person> {
  const email = `${name}@example.com`;
  const res = await auth.api.signUpEmail({ body: { name, email, password: OLD }, asResponse: true });
  expect(res.status).toBe(200);
  return { id: (await res.json()).user.id, email, cookie: res.headers.get("set-cookie")! };
}

const post = (path: string, body: unknown, cookie = "") =>
  app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", cookie, origin: "http://localhost:5173" },
    body: JSON.stringify(body),
  });

const signIn = (typed: string, { email } = ana) => post("/api/auth/sign-in/email", { email, password: typed });
const change = (newPassword: string, more: { currentPassword?: string; revokeOtherSessions?: boolean } = {}) =>
  post("/api/auth/change-password", { currentPassword: OLD, newPassword, ...more }, ana.cookie);

const answer = async (res: Response) => ({ status: res.status, code: (await res.json()).code });
const isLive = async (cookie: string | null) => (await app.request("/v1/venues", { headers: { cookie: cookie ?? "" } })).status === 200;
const liveSessions = async () => (await db.select({ userId: session.userId }).from(session)).filter((s) => s.userId === ana.id).length;

const reset = async () => {
  expect(await resetPassword(db, ana.id, await password.hash(NEW))).not.toBeNull();
};
const changeElsewhere = async () => {
  expect((await change(NEW, { revokeOtherSessions: true })).status).toBe(200);
};

/** Runs `meanwhile` once: in the next request, when the typed password has been checked and nothing is written yet. */
function onceChecked(meanwhile: () => Promise<void>) {
  const verify = password.verify;
  vi.spyOn(password, "verify").mockImplementationOnce(async (typed) => {
    const matches = await verify(typed);
    await meanwhile();
    return matches;
  });
}

/** Runs `meanwhile` once: in the next request, just before it stores its session. */
function beforeItsSession(meanwhile: () => Promise<void>) {
  const createSession = internalAdapter.createSession;
  vi.spyOn(internalAdapter, "createSession").mockImplementationOnce(async (...args) => {
    await meanwhile();
    return createSession(...args);
  });
}

async function blocked(n: number) {
  for (let i = 0; i < 400; i++) {
    const r = await db.execute(
      sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
    );
    if (Number((r.rows[0] as { n: number }).n) >= n) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`never saw ${n} waiters`);
}

/** Holds the rows that `statement` locks for as long as `during` runs. */
async function holding<T>(statement: string, during: (release: () => Promise<unknown>) => Promise<T>) {
  const outside = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await outside.connect();
  try {
    await outside.query("begin");
    await outside.query(statement, [ana.id]);
    return await during(() => outside.query("rollback"));
  } finally {
    await outside.end();
  }
}

let ana: Person;
let bo: Person;

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE TABLE idempotency_keys, oauth_client, account, session, verification, "user", venues RESTART IDENTITY CASCADE`,
  );
  ana = await signUp("ana");
  bo = await signUp("bo");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a password replaced while a request that used the previous one is running", () => {
  it.each([
    ["the operator's command", reset],
    ["a change that closes the other sessions", changeElsewhere],
  ])("refuses the sign-in, after %s", async (_, replace) => {
    let left = 0;
    onceChecked(async () => {
      await replace();
      left = await liveSessions();
    });
    const res = await signIn(OLD);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(await answer(res)).toEqual({ status: 401, code: "INVALID_EMAIL_OR_PASSWORD" });
    expect(await liveSessions()).toBe(left);
    expect((await signIn(NEW)).status).toBe(200);
  });

  it.each([true, false])("refuses the change and keeps the new password (closing the other sessions: %s)", async (revokeOtherSessions) => {
    onceChecked(reset);
    expect(await answer(await change(OTHER, { revokeOtherSessions }))).toEqual({ status: 400, code: "INVALID_PASSWORD" });
    expect(await liveSessions()).toBe(0);
    expect((await signIn(OTHER)).status).toBe(401);
    expect((await signIn(NEW)).status).toBe(200);
  });

  it("gives no session to a change that was stored just before", async () => {
    beforeItsSession(reset);
    const res = await change(OTHER, { revokeOtherSessions: true });
    expect(res.headers.get("set-cookie") ?? "").not.toMatch(/session_token=[^;]/);
    expect(res.status).toBe(401);
    expect(await liveSessions()).toBe(0);
    expect((await signIn(NEW)).status).toBe(200);
  });

  it("closes the session of a sign-in that finishes between the two writes of a change", async () => {
    let signedIn: Response | undefined;
    const updatePassword = internalAdapter.updatePassword;
    const updateAccount = internalAdapter.updateAccount;
    const first = async () => {
      signedIn ??= await signIn(OLD);
    };
    vi.spyOn(internalAdapter, "updatePassword").mockImplementation(async (...args) => {
      await first();
      return updatePassword(...args);
    });
    vi.spyOn(internalAdapter, "updateAccount").mockImplementation(async (...args) => {
      await first();
      return updateAccount(...args);
    });
    const res = await change(NEW, { revokeOtherSessions: true });
    expect(res.status).toBe(200);
    expect(signedIn!.status).toBe(200);
    expect(await isLive(signedIn!.headers.get("set-cookie"))).toBe(false);
    expect(await isLive(res.headers.get("set-cookie"))).toBe(true);
  });

  it("makes a sign-in wait for a replacement that is not finished, and refuses it", async () => {
    // The command has written the password and stops at the sessions; the sign-in still finds the previous password.
    const [res] = await holding("select 1 from session where user_id = $1 for update", async (release) => {
      const replacing = reset();
      await blocked(1);
      const signing = signIn(OLD);
      await blocked(2);
      await release();
      return Promise.all([signing, replacing]);
    });
    expect((await answer(res)).status).toBe(401);
    expect(await liveSessions()).toBe(0);
  });
});

describe("signing in and changing the password with nobody else in between", () => {
  it("lets one person in from several devices at once, and several people at once", async () => {
    const everybody = [ana, bo, ana, bo, ana, bo, ana, bo, ana, bo, ana, bo];
    const answers = await Promise.all(everybody.map((who) => signIn(OLD, who)));
    expect(answers.map((res) => res.status)).toEqual(everybody.map(() => 200));
    expect(await Promise.all(answers.map((res) => isLive(res.headers.get("set-cookie"))))).toEqual(everybody.map(() => true));
  });

  it("makes no sign-in wait for another", async () => {
    // The same lock a sign-in takes on the account.
    const res = await holding("select 1 from account where user_id = $1 for share", () => signIn(OLD));
    expect(res.status).toBe(200);
  });

  it("lets a sign-in through when the replacement it waited for is not saved", async () => {
    const res = await holding("update account set password = 'x' where user_id = $1", async (release) => {
      const signing = signIn(OLD);
      await blocked(1);
      await release();
      return signing;
    });
    expect(res.status).toBe(200);
    expect(await isLive(res.headers.get("set-cookie"))).toBe(true);
  });

  it("takes the email in any case, and refuses a wrong password", async () => {
    expect((await signIn(OLD, { ...ana, email: "Ana@Example.COM" })).status).toBe(200);
    expect(await answer(await signIn(NEW))).toEqual({ status: 401, code: "INVALID_EMAIL_OR_PASSWORD" });
    expect(await answer(await signIn(OLD, { ...ana, email: "nobody@example.com" }))).toEqual({
      status: 401,
      code: "INVALID_EMAIL_OR_PASSWORD",
    });
    expect((await signIn(OLD, { ...ana, email: "ana\u0000@example.com" })).status).toBe(400);
  });

  it("changes the password and keeps the other sessions, or closes them when asked", async () => {
    const other = (await signIn(OLD)).headers.get("set-cookie");
    expect(await answer(await change(NEW, { currentPassword: OTHER }))).toEqual({ status: 400, code: "INVALID_PASSWORD" });
    expect((await change(NEW)).status).toBe(200);
    expect(await isLive(ana.cookie)).toBe(true);
    expect(await isLive(other)).toBe(true);
    expect((await signIn(OLD)).status).toBe(401);

    const res = await change(OTHER, { currentPassword: NEW, revokeOtherSessions: true });
    expect(res.status).toBe(200);
    expect(await isLive(res.headers.get("set-cookie"))).toBe(true);
    expect(await isLive(ana.cookie)).toBe(false);
    expect(await isLive(other)).toBe(false);
    expect(await isLive(bo.cookie)).toBe(true);
    expect((await signIn(OTHER)).status).toBe(200);
  });
});
