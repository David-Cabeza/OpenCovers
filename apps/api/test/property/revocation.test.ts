// Property 9 (plan 4.5, group F): after any history of grants, invitations, demotions, removals and re-adds, none of a
// member's credentials authenticates for what the role they lost could do.
//
// The credentials a member can hold, taken from apps/api/src (members.ts, api-keys.ts, invitations.ts, auth.ts):
//   - a session (cookie): ends with the account's last membership; in a venue it only ever carries the current role;
//   - an API key the member gave (a grant they gave) or minted (api_keys.created_by) in the venue;
//   - an invitation they issued, pending;
//   - an OAuth grant (access, refresh token, consent): ends with the account's last membership. No resource endpoint
//     takes an access token yet (/mcp is not built, ADR-0014), so the refresh token is what is probed;
//   - a webhook they registered is not a credential: removal flags it for review and it keeps delivering (ADR-0011).
// The account-level key route (/v1/auth/keys) belongs to the instance admin, not to a venue member, and has no giver.
//
// Kills B017 (removal kept keys and sessions), B219 (pending invitations of a removed or demoted admin stayed
// redeemable), B238 (keys a removed member gave or minted stayed active), B262 (an admin removed while their body was
// in flight still wrote a grant: the held-body command) and the OAuth leftovers fixed in f9f1a30.
//
// The model below is the rule of ADR-0011 and ADR-0014 and nothing more. After each command, sessions, keys and
// invitations are probed through the HTTP API with what each could do (read, write, admin) and compared with the model.
// At the end of a history every invitation is redeemed and every OAuth refresh token is spent, which consume them.
// Rows are written by the test through the API and truncated before and after it, so the suite's sweep finds nothing.
import { createHash, randomBytes } from "node:crypto";
import fc from "fast-check";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.MCP_REMOTE = "experimental";
  process.env.BETTER_AUTH_SECRET = "property-revocation-test-secret-0123";
});

import app from "../../src/app";
import { db } from "../../src/db/client";
import { migrateDb } from "../../src/db/migrate";
import { session, user } from "../../src/db/schema";
import { auth } from "../../src/lib/auth";
import { addMembership, type Role } from "../../src/lib/memberships";
import { createVenue } from "../../src/lib/venue";
import { check } from "./config";

const V = "rev-v";
const W = "rev-w";
const ORIGIN = "http://localhost:3000";
const RESOURCE = `${ORIGIN}/mcp`;
const REDIRECT = "https://agent.example.com/callback";
const SCOPE = "opencovers:write offline_access";
const PASSWORD = "password123";

// A TRUNCATE of this many tables costs over a second a run; deleting the rows the run wrote does not.
async function clearRun() {
  for (const table of ["oauth_access_token", "oauth_refresh_token", "oauth_consent", "invitations", "membership_audit", "grants", "api_keys", "venue_memberships", "events", "venue_sequences", "venues"]) {
    await db.execute(sql.raw(`DELETE FROM ${table}`));
  }
}

const CLEAR_ALL = sql`TRUNCATE TABLE idempotency_keys, membership_audit, events, venue_sequences, invitations, oauth_access_token, oauth_refresh_token, oauth_consent, oauth_client_resource, oauth_client, account, session, verification, "user", venue_memberships, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`;

// ---- people ---------------------------------------------------------------------------------------------------------

interface Account {
  id: string;
  email: string;
  cookie: string;
}

let n = 0;
async function signUp(): Promise<Account> {
  n += 1;
  const email = `rev-${n}-${Math.random().toString(36).slice(2)}@example.com`;
  const res = await auth.api.signUpEmail({ body: { name: "Staff", email, password: PASSWORD }, asResponse: true });
  const body = await res.json();
  if (!res.ok) throw new Error(`sign-up refused: ${JSON.stringify(body)}`);
  return { id: body.user.id, email, cookie: res.headers.get("set-cookie")! };
}

async function signIn(who: Account): Promise<string> {
  const res = await auth.api.signInEmail({ body: { email: who.email, password: PASSWORD }, asResponse: true });
  if (!res.ok) throw new Error("sign-in refused");
  return res.headers.get("set-cookie")!;
}

let owner: Account; // admin of V and W, never removed
let member: Account; // the account whose credentials are tracked
let redeemers: Account[]; // fresh accounts that redeem the member's invitations at the end
let clientId: string;

const b64 = (bytes: Buffer) => bytes.toString("base64url");
const s256 = (value: string) => b64(createHash("sha256").update(value).digest());

async function registerClient(): Promise<string> {
  await db.update(user).set({ firstSignup: false });
  await db.update(user).set({ firstSignup: true }).where(eq(user.id, owner.id));
  const client = await auth.api.adminCreateOAuthClient({
    headers: new Headers({ cookie: owner.cookie }),
    body: {
      client_name: "Property agent",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    },
  });
  return client.client_id;
}

beforeAll(async () => {
  delete process.env.SIGNUP;
  await migrateDb();
  await db.execute(CLEAR_ALL);
  owner = await signUp();
  member = await signUp();
  redeemers = [await signUp(), await signUp(), await signUp()];
  clientId = await registerClient();
});
afterAll(async () => {
  await db.execute(CLEAR_ALL);
});

// ---- HTTP -----------------------------------------------------------------------------------------------------------

type Who = { cookie: string } | { apikey: string };

function call(who: Who, method: string, path: string, body?: unknown) {
  return app.request(path, {
    method,
    headers: { ...("cookie" in who ? { Cookie: who.cookie } : { apikey: who.apikey }), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function errorCode(res: Response): Promise<string> {
  try {
    return ((await res.json()) as { code?: string }).code ?? "";
  } catch {
    return "";
  }
}

/** What a credential can do in a venue today: 0 nothing, 1 read, 2 write, 3 admin (the highest probe that passes). */
async function capOf(who: Who, venue: string): Promise<0 | 1 | 2 | 3> {
  if ((await call(who, "GET", `/v1/venues/${venue}/keys`)).status === 200) return 3;
  const cancel = await call(who, "POST", `/v1/venues/${venue}/waitlist/00000000-0000-4000-8000-000000000000/cancel`, {});
  const code = await errorCode(cancel);
  if (!["forbidden", "venue_not_found", "unauthorized"].includes(code) && cancel.status !== 401) return 2;
  return (await call(who, "GET", `/v1/venues/${venue}/config`)).status === 200 ? 1 : 0;
}

const CAP: Record<Role, 1 | 2 | 3> = { read: 1, write: 2, admin: 3 };

async function connectAgent(cookie: string): Promise<{ refresh: string }> {
  const verifier = b64(randomBytes(32));
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    scope: SCOPE,
    state: "s",
    resource: RESOURCE,
    code_challenge: s256(verifier),
    code_challenge_method: "S256",
  });
  const authorize = await app.fetch(new Request(`${ORIGIN}/api/auth/oauth2/authorize?${params}`, { headers: { cookie }, redirect: "manual" }));
  let location = authorize.headers.get("location")!;
  if (!location.startsWith(REDIRECT)) {
    const consent = await app.fetch(
      new Request(`${ORIGIN}/api/auth/oauth2/consent`, {
        method: "POST",
        headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ accept: true, oauth_query: new URL(location, ORIGIN).search.slice(1) }),
      }),
    );
    location = ((await consent.json()) as { url: string }).url;
  }
  const res = await app.fetch(
    new Request(`${ORIGIN}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: new URL(location).searchParams.get("code")!,
        code_verifier: verifier,
        redirect_uri: REDIRECT,
        client_id: clientId,
        resource: RESOURCE,
      }),
    }),
  );
  const body = (await res.json()) as { refresh_token?: string };
  if (res.status !== 200 || !body.refresh_token) throw new Error(`token refused: ${res.status} ${JSON.stringify(body)}`);
  return { refresh: body.refresh_token };
}

async function refreshStatus(refresh: string): Promise<number> {
  const res = await app.fetch(
    new Request(`${ORIGIN}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, client_id: clientId }),
    }),
  );
  return res.status;
}

// ---- commands -------------------------------------------------------------------------------------------------------

const roleArb = fc.constantFrom<Role>("read", "write", "admin");
const keyRoleArb = fc.constantFrom<"read" | "write">("read", "write");

type Cmd =
  | { kind: "grantKey"; role: "read" | "write" } // the member gives a key in V
  | { kind: "repeatOwnerKey"; role: "read" | "write" } // the owner mints a key in V, the member gives it again
  | { kind: "mintInWOwnerGrants"; role: "read" | "write" } // the member mints a key in W, the owner grants it in V
  | { kind: "issueInvitation"; role: Role }
  | { kind: "signIn" }
  | { kind: "connectAgent" }
  | { kind: "setRole"; role: Role } // the owner changes the member's role
  | { kind: "remove" } // the owner removes the member
  | { kind: "readd"; role: Role } // the member joins again (an invitation by the owner, or a direct add)
  | { kind: "heldGrant"; loss: "remove" | "demote" }; // a key grant whose body arrives after the member lost admin

// A history is rounds. Each round makes some credentials, then takes something from the member (a removal, or a
// demotion to any role, some held in flight), then maybe gives it back. That keeps the commands that matter together;
// a free shuffle spends most runs on a loss with nothing to revoke.
const createArb: fc.Arbitrary<Cmd> = fc.oneof(
  { arbitrary: keyRoleArb.map((role): Cmd => ({ kind: "grantKey", role })), weight: 4 },
  { arbitrary: keyRoleArb.map((role): Cmd => ({ kind: "repeatOwnerKey", role })), weight: 1 },
  { arbitrary: keyRoleArb.map((role): Cmd => ({ kind: "mintInWOwnerGrants", role })), weight: 2 },
  { arbitrary: roleArb.map((role): Cmd => ({ kind: "issueInvitation", role })), weight: 4 },
  { arbitrary: fc.constant<Cmd>({ kind: "signIn" }), weight: 1 },
  { arbitrary: fc.constant<Cmd>({ kind: "connectAgent" }), weight: 2 },
);

const lossArb: fc.Arbitrary<Cmd> = fc.oneof(
  { arbitrary: roleArb.map((role): Cmd => ({ kind: "setRole", role })), weight: 4 },
  { arbitrary: fc.constant<Cmd>({ kind: "remove" }), weight: 4 },
  { arbitrary: fc.constantFrom<"remove" | "demote">("remove", "demote").map((loss): Cmd => ({ kind: "heldGrant", loss })), weight: 1 },
);

const roundArb: fc.Arbitrary<Cmd[]> = fc
  .record({
    creates: fc.array(createArb, { minLength: 1, maxLength: 3 }),
    loss: lossArb,
    back: fc.option(roleArb, { nil: null }),
  })
  .map(({ creates, loss, back }) => [...creates, loss, ...(back ? [{ kind: "readd", role: back } as Cmd] : [])]);

interface History {
  initial: Role;
  alsoW: boolean; // the member is an admin of a second venue, so removal from V is not the loss of their last membership
  commands: Cmd[];
}

const historyArb: fc.Arbitrary<History> = fc.record({
  initial: fc.constantFrom<Role>("admin", "admin", "admin", "write", "read"),
  alsoW: fc.boolean(),
  commands: fc.array(roundArb, { minLength: 1, maxLength: 3 }).map((rounds) => rounds.flat()),
});

// ---- model ----------------------------------------------------------------------------------------------------------

interface ModelKey {
  key: string;
  role: "read" | "write";
  by: string; // who the venue's grant is given by and who minted it, for the trail
  revocable: boolean; // the grant was given by the member or the key was minted by them (revokeGrantedKeys)
  live: boolean;
  mintedInW: boolean;
}
interface ModelInvitation {
  token: string;
  role: Role;
  live: boolean;
}
interface ModelSession {
  cookie: string;
  live: boolean;
}
interface ModelOauth {
  refresh: string;
  live: boolean;
}
interface Model {
  role: Role | null;
  sessions: ModelSession[];
  keys: ModelKey[];
  invitations: ModelInvitation[];
  oauth: ModelOauth[];
}

/**
 * The rule (ADR-0011, ADR-0014): when a member is removed, or loses admin, the keys they gave or minted and the
 * invitations they issued end. When removal ends their last membership, their sessions and OAuth grants end too.
 */
function lose(model: Model, how: "removed" | "lost-admin", alsoW: boolean) {
  for (const key of model.keys) if (key.revocable) key.live = false;
  for (const invitation of model.invitations) invitation.live = false;
  if (how === "removed" && !alsoW) {
    for (const s of model.sessions) s.live = false;
    for (const o of model.oauth) o.live = false;
  }
}

// ---- one history ----------------------------------------------------------------------------------------------------

async function run({ initial, alsoW, commands }: History): Promise<void> {
  await clearRun();
  await db.delete(session).where(eq(session.userId, member.id));
  await createVenue(db, owner.id, { id: V, name: V });
  await createVenue(db, owner.id, { id: W, name: W });
  await addMembership(db, member.id, V, initial);
  if (alsoW) await addMembership(db, member.id, W, "admin");

  const trail: string[] = [];
  const fail = (what: string, detail?: unknown): never => {
    throw new Error(`${what}\n${detail === undefined ? "" : JSON.stringify(detail)}\ncommands so far:\n${trail.join("\n")}`);
  };

  const model: Model = {
    role: initial,
    sessions: [{ cookie: await signIn(member), live: true }],
    keys: [],
    invitations: [],
    oauth: [],
  };
  const liveSession = () => model.sessions.find((s) => s.live);
  const hasMembership = () => model.role !== null || alsoW;
  let step = 0;
  const secret = (what: string) => `rev-${what}-${step}-${randomBytes(8).toString("hex")}${"x".repeat(24)}`;

  const expectOk = async (res: Response, what: string, ok: number[]) => {
    if (!ok.includes(res.status)) fail(`${what} answered ${res.status}`, await res.clone().text().catch(() => ""));
  };

  const grantKey = async (who: Who, venue: string, key: string, role: "read" | "write") =>
    call(who, "POST", `/v1/venues/${venue}/keys`, { key, principal: `p-${key.slice(4, 14)}`, role });

  const setRole = async (role: Role) => {
    const before = model.role!;
    const res = await call(owner, "PATCH", `/v1/venues/${V}/members/${member.id}`, { role });
    await expectOk(res, "set role", [200]);
    if (before === "admin" && role !== "admin") lose(model, "lost-admin", alsoW);
    model.role = role;
  };
  const remove = async () => {
    const res = await call(owner, "DELETE", `/v1/venues/${V}/members/${member.id}`);
    await expectOk(res, "remove", [200]);
    lose(model, "removed", alsoW);
    model.role = null;
  };

  const apply = async (cmd: Cmd) => {
    trail.push(`${step}: ${JSON.stringify(cmd)} (role ${model.role ?? "none"}, sessions ${model.sessions.filter((s) => s.live).length} live)`);
    const live = liveSession();
    switch (cmd.kind) {
      case "grantKey": {
        if (model.role !== "admin" || !live) return;
        const key = secret("g");
        await expectOk(await grantKey(live, V, key, cmd.role), "grant key", [201]);
        model.keys.push({ key, role: cmd.role, by: "member", revocable: true, live: true, mintedInW: false });
        return;
      }
      case "repeatOwnerKey": {
        if (model.role !== "admin" || !live) return;
        const key = secret("o");
        await expectOk(await grantKey(owner, V, key, cmd.role), "owner key", [201]);
        // Same principal and role: the grant exists, so it stays the owner's.
        await expectOk(await grantKey(live, V, key, cmd.role), "repeat key", [201]);
        model.keys.push({ key, role: cmd.role, by: "owner", revocable: false, live: true, mintedInW: false });
        return;
      }
      case "mintInWOwnerGrants": {
        const inW = model.sessions.find((s) => s.live);
        if (!alsoW || !inW) return;
        const key = secret("w");
        await expectOk(await grantKey(inW, W, key, cmd.role), "mint in W", [201]);
        await expectOk(await grantKey(owner, V, key, cmd.role), "owner grants minted key", [201]);
        model.keys.push({ key, role: cmd.role, by: "owner", revocable: true, live: true, mintedInW: true });
        return;
      }
      case "issueInvitation": {
        if (model.role !== "admin" || !live) return;
        const res = await call(live, "POST", `/v1/venues/${V}/invitations`, { role: cmd.role });
        await expectOk(res, "issue invitation", [201]);
        const token = ((await res.json()) as { invitation: { token: string } }).invitation.token;
        model.invitations.push({ token, role: cmd.role, live: true });
        return;
      }
      case "signIn":
        model.sessions.push({ cookie: await signIn(member), live: true });
        return;
      case "connectAgent": {
        if (!live || !hasMembership()) return;
        model.oauth.push({ refresh: (await connectAgent(live.cookie)).refresh, live: true });
        return;
      }
      case "setRole":
        if (model.role === null) return;
        return setRole(cmd.role);
      case "remove":
        if (model.role === null) return;
        return remove();
      case "readd":
        if (model.role !== null) return;
        await addMembership(db, member.id, V, cmd.role);
        model.role = cmd.role;
        return;
      case "heldGrant": {
        if (model.role !== "admin" || !live) return;
        const key = secret("h");
        const bytes = new TextEncoder().encode(JSON.stringify({ key, principal: "held", role: "write" }));
        let controller!: ReadableStreamDefaultController<Uint8Array>;
        const stream = new ReadableStream<Uint8Array>({ start: (c) => (controller = c) });
        const held = Promise.resolve(
          app.request(
            new Request(`http://localhost/v1/venues/${V}/keys`, {
              method: "POST",
              headers: { Cookie: live.cookie, "content-type": "application/json", "content-length": String(bytes.length) },
              body: stream,
              duplex: "half",
            } as RequestInit),
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 40));
        if (cmd.loss === "remove") await remove();
        else await setRole("write");
        controller.enqueue(bytes);
        controller.close();
        const res = await held;
        // The grant is written after the loss: the model stays as it was, and the key must not exist.
        if (res.status === 201) fail("a key grant held past the member's loss of admin was written", { status: res.status });
        model.keys.push({ key, role: "write", by: "member", revocable: true, live: false, mintedInW: false });
        return;
      }
    }
  };

  const probe = async (last: boolean) => {
    const sessionCaps = async (s: ModelSession) => {
      const inV = await capOf(s, V);
      const inW = await capOf(s, W);
      const wantV = s.live && model.role ? CAP[model.role] : 0;
      const wantW = s.live && alsoW ? 3 : 0;
      // A removed member's session ends with their last membership, even though it carries no venue role by then.
      const account = (await call(s, "GET", "/v1/venues")).status;
      if ((account === 200) !== s.live) fail(`session answers ${account} on /v1/venues, expected ${s.live ? 200 : 401}`, { live: s.live });
      if (inV !== wantV) fail(`session can do level ${inV} in ${V}, expected ${wantV}`, { live: s.live, role: model.role });
      if (inW !== wantW) fail(`session can do level ${inW} in ${W}, expected ${wantW}`, { live: s.live, alsoW });
    };
    for (const s of model.sessions) await sessionCaps(s);

    for (const k of model.keys) {
      const inV = await capOf({ apikey: k.key }, V);
      const want = k.live ? CAP[k.role] : 0;
      if (inV !== want) fail(`key (${k.by}, ${k.role}${k.mintedInW ? ", minted in W" : ""}) can do level ${inV} in ${V}, expected ${want}`, { live: k.live });
      if (k.mintedInW) {
        // The member's own venue keeps the key they minted there.
        const inW = await capOf({ apikey: k.key }, W);
        if (inW !== CAP[k.role]) fail(`key minted in W can do level ${inW} in ${W}, expected ${CAP[k.role]}`);
      }
    }

    for (const i of model.invitations) {
      const res = await call({ cookie: redeemers[0]!.cookie }, "POST", "/v1/invitations/check", { token: i.token });
      const valid = ((await res.json()) as { valid: boolean }).valid;
      if (valid !== i.live) fail(`invitation (${i.role}) valid=${valid}, expected ${i.live}`);
    }

    if (!last) return;
    // The end of the history spends what was only checked: every invitation is redeemed by someone new, every OAuth
    // refresh token is exchanged. A live one works once and a dead one never.
    const spare = [...redeemers];
    for (const i of model.invitations) {
      const who = spare.shift();
      if (!who) break;
      const res = await call({ cookie: who.cookie }, "POST", "/v1/invitations/redeem", { token: i.token });
      if (i.live && res.status !== 200) fail(`live invitation (${i.role}) refused with ${res.status}`);
      if (!i.live && res.status === 200) fail(`dead invitation (${i.role}) was redeemed: a removed or demoted admin's invitation still works`);
    }
    for (const o of model.oauth) {
      const status = await refreshStatus(o.refresh);
      if (o.live && status !== 200) fail(`live OAuth grant refused with ${status}`);
      if (!o.live && status === 200) fail("an OAuth grant outlived the member's last membership");
    }
  };

  for (const cmd of commands) {
    step += 1;
    await apply(cmd);
    await probe(false);
  }
  await probe(true);
}

describe("revocation leaves no live credential (property 9)", () => {
  it("after any history of grants, invitations, demotions, removals and re-adds, only what the member may still do works", async () => {
    await check(
      fc.asyncProperty(historyArb, async (history) => {
        await run(history);
      }),
      14,
    );
  }, 120_000);
});
