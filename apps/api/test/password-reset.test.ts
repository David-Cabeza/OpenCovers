// ADR-0066: the operator command `password:reset` gives a person who forgot their password a new one. Run as the
// operator runs it, in its own process and in a real terminal (a pseudo-terminal made by Python, since Node has none).
import { spawn } from "node:child_process";
import { eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import {
  account,
  membershipAudit,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
  session,
  user,
  venueMemberships,
  venues,
} from "../src/db/schema";
import { auth } from "../src/lib/auth";
import { addMembership } from "../src/lib/memberships";
import { findPasswordAccount, resetPassword } from "../src/lib/password-reset";

const API = new URL("..", import.meta.url).pathname;
const OLD = "la-vieja-123";
const NEW = "la-nueva-ñ-456";
const FIRST = "New password (nothing shows while you type): ";
const AGAIN = "The same password again: ";

// Answers each prompt in turn, once it is on the screen, and prints all that the terminal showed.
const TERMINAL = `
import json, os, pty, sys
steps = json.loads(sys.stdin.read())
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
shown, seen = b"", 0
while True:
    try:
        chunk = os.read(fd, 4096)
    except OSError:
        break
    if not chunk:
        break
    shown += chunk
    while steps and shown.find(steps[0][0].encode(), seen) >= 0:
        prompt, answer = steps.pop(0)
        seen = shown.find(prompt.encode(), seen) + len(prompt.encode())
        os.write(fd, answer.encode())
sys.stdout.buffer.write(shown)
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`;

function run(command: string, args: string[], input: string): Promise<{ code: number | null; output: string }> {
  const child = spawn(command, args, { cwd: API, env: process.env });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
  child.stdin.end(input);
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
  });
}

const COMMAND = ["--import", "tsx", "src/db/password-reset.ts"];
const piped = (args: string[], input = "") => run(process.execPath, [...COMMAND, ...args], input);
const inTerminal = (email: string, steps: [prompt: string, answer: string][]) =>
  run("python3", ["-c", TERMINAL, process.execPath, ...COMMAND, email], JSON.stringify(steps));

const post = (path: string, body: unknown) =>
  app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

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

const signIn = async (email: string, password: string) => (await post("/api/auth/sign-in/email", { email, password })).status;
const venuesWith = (cookie: string) => app.request("/v1/venues", { headers: { cookie } });

/** Everything a reset may touch, to compare before and after. */
const state = async () => ({
  users: await db.select().from(user).orderBy(user.id),
  accounts: await db.select().from(account).orderBy(account.id),
  sessions: await db.select().from(session).orderBy(session.id),
  memberships: await db.select().from(venueMemberships).orderBy(venueMemberships.userId, venueMemberships.venueId),
  audit: await db.select().from(membershipAudit).orderBy(membershipAudit.id),
});

let ana: Person;
let bo: Person;

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE TABLE idempotency_keys, oauth_client, account, session, verification, "user", venues RESTART IDENTITY CASCADE`,
  );
  await db.insert(venues).values(["v1", "v2", "v3"].map((id) => ({ id, name: id, timezone: "Europe/Madrid" })));
  ana = await signUp("ana");
  bo = await signUp("bo");
  await addMembership(db, ana.id, "v1", "admin");
  await addMembership(db, ana.id, "v2", "read");
  await addMembership(db, bo.id, "v1", "admin");
  await addMembership(db, bo.id, "v3", "admin");
});

describe("password:reset", () => {
  it("lets the person in with the new password only, ends their sessions, and leaves everybody else alone", async () => {
    expect(await signIn(ana.email, OLD)).toBe(200);
    const before = await state();
    expect(before.sessions.filter((s) => s.userId === ana.id)).toHaveLength(2);

    const { code, output } = await inTerminal("Ana@Example.com", [[FIRST, `${NEW}\r`], [AGAIN, `${NEW}\r`]]);
    expect(code, output).toBe(0);
    expect(output).toContain("2 open sessions closed. Recorded in the audit log of 2 venues.");
    expect(output).not.toContain(NEW);

    expect((await venuesWith(ana.cookie)).status).toBe(401);
    expect(await signIn(ana.email, OLD)).toBe(401);
    expect(await signIn(ana.email, NEW)).toBe(200);
    expect((await venuesWith(bo.cookie)).status).toBe(200);
    expect(await signIn(bo.email, OLD)).toBe(200);
    expect(await signIn(bo.email, NEW)).toBe(401);

    const after = await state();
    expect(after.users).toEqual(before.users);
    expect(after.memberships).toEqual(before.memberships);
    expect(after.accounts.map((a) => a.id)).toEqual(before.accounts.map((a) => a.id));
  });

  it("records the day in each venue of the person, where its admins read it, and in no other", async () => {
    const start = Date.now();
    await inTerminal(ana.email, [[FIRST, `${NEW}\r`], [AGAIN, `${NEW}\r`]]);
    const rows = await db.select().from(membershipAudit).orderBy(membershipAudit.venueId);
    expect(rows.map((r) => r.venueId)).toEqual(["v1", "v2"]);
    const read = await app.request("/v1/venues/v1/audit", { headers: { cookie: bo.cookie } });
    const { entries } = await read.json();
    expect(entries).toEqual([
      expect.objectContaining({ action: "password_reset", actorUserId: null, targetUserId: ana.id, role: null }),
    ]);
    const at = Date.parse(entries[0].occurredAt);
    expect(at).toBeGreaterThanOrEqual(start - 1000);
    expect(at).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it("asks again after a short password or two that differ, and shows none of them", async () => {
    const { code, output } = await inTerminal(ana.email, [
      [FIRST, "corta\r"],
      [FIRST, "distinta-1234\r"],
      [AGAIN, "distinta-4321\r"],
      [FIRST, `${NEW}\r`],
      [AGAIN, `${NEW}\r`],
    ]);
    expect(code, output).toBe(0);
    expect(output).toContain("It must have 8 to 128 characters");
    expect(output).toContain("The two are different");
    for (const typed of ["corta", "distinta", NEW]) expect(output).not.toContain(typed);
    expect(await signIn(ana.email, NEW)).toBe(200);
  });

  it("changes nothing when it is cancelled, has no terminal, or is given anything but one email", async () => {
    const before = await state();
    const cancelled = await inTerminal(ana.email, [[FIRST, `${NEW}\r`], [AGAIN, "\x03"]]);
    expect(cancelled.code, cancelled.output).toBe(1);
    expect(cancelled.output).toContain("cancelled, nothing changed");

    const noTerminal = await piped([ana.email], `${NEW}\n${NEW}\n`);
    expect(noTerminal.code, noTerminal.output).toBe(2);
    expect((await piped([])).code).toBe(2);
    expect((await piped([ana.email, NEW])).code).toBe(2);
    expect(await state()).toEqual(before);
  });

  it("creates no account and no password: an unknown email and an account without one are refused by name", async () => {
    await db.delete(account).where(eq(account.userId, bo.id));
    const before = await state();
    const unknown = await piped(["nadie@example.com"]);
    expect(unknown.code).toBe(1);
    expect(unknown.output).toContain("no account has the email nadie@example.com, nothing changed");
    const passwordless = await piped([bo.email]);
    expect(passwordless.code).toBe(1);
    expect(passwordless.output).toContain(`${bo.email} does not sign in with a password, nothing changed`);
    expect(await state()).toEqual(before);
  });
});

describe("resetPassword", () => {
  const userIds = async (table: typeof oauthAccessToken | typeof oauthRefreshToken | typeof oauthConsent) =>
    (await db.select({ userId: table.userId }).from(table)).map((r) => r.userId);

  it("ends the agents the person connected, and not those of another person", async () => {
    await db.insert(oauthClient).values({ id: "c", clientId: "c", redirectUris: [] });
    for (const { id } of [ana, bo]) {
      await db.insert(oauthRefreshToken).values({ id, token: `r-${id}`, clientId: "c", userId: id, scopes: [] });
      await db.insert(oauthAccessToken).values({ id, token: `a-${id}`, clientId: "c", userId: id, refreshId: id, scopes: [] });
      await db.insert(oauthConsent).values({ id, clientId: "c", userId: id, scopes: [] });
    }
    expect(await resetPassword(db, ana.id, "hash")).toEqual({ sessions: 1, venues: 2 });
    for (const table of [oauthAccessToken, oauthRefreshToken, oauthConsent]) expect(await userIds(table)).toEqual([bo.id]);
  });

  it("changes nothing when a step fails, or when the password went away after it was found", async () => {
    const before = await state();
    await db.execute(sql`create function fail_audit() returns trigger language plpgsql as $$ begin raise 'no audit'; end $$`);
    await db.execute(sql`create trigger fail_audit before insert on membership_audit for each row execute function fail_audit()`);
    try {
      await expect(resetPassword(db, ana.id, "hash")).rejects.toThrow();
    } finally {
      await db.execute(sql`drop function fail_audit() cascade`);
    }
    expect(await state()).toEqual(before);

    const found = await findPasswordAccount(db, bo.email);
    expect(found).toEqual({ ok: true, userId: bo.id });
    await db.delete(account).where(eq(account.userId, bo.id));
    expect(await resetPassword(db, bo.id, "hash")).toBeNull();
    expect((await state()).sessions).toEqual(before.sessions);
  });
});
