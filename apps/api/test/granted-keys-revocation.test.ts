import { asc, eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { apiKeys, grants, membershipAudit } from "../src/db/schema";
import { auth } from "../src/lib/auth";
import { addMembership, type Role } from "../src/lib/memberships";
import { sha256Hex } from "../src/lib/reservations";
import { createVenue } from "../src/lib/venue";

// C32 and C37 (ADR-0011 and ADR-0016, amendments of 2026-12-08): removing a member, or taking admin from them,
// revokes the venue's key grants they gave, whoever first registered the key.

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  delete process.env.SIGNUP;
  await db.execute(
    sql`TRUNCATE TABLE idempotency_keys, membership_audit, events, venue_sequences, invitations, account, session, verification, "user", venue_memberships, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
});

interface Account {
  id: string;
  cookie: string;
}

let n = 0;
async function signUp(): Promise<Account> {
  n += 1;
  const email = `grants-${n}-${Math.random().toString(36).slice(2)}@example.com`;
  const res = await auth.api.signUpEmail({ body: { name: "Staff", email, password: "password123" }, asResponse: true });
  const body = await res.json();
  if (!res.ok) throw new Error(`sign-up refused: ${JSON.stringify(body)}`);
  return { id: body.user.id, cookie: res.headers.get("set-cookie")! };
}

async function adminOf(venueId: string): Promise<Account> {
  const account = await signUp();
  await createVenue(db, account.id, { id: venueId, name: venueId });
  return account;
}

async function memberOf(venueId: string, role: Role): Promise<Account> {
  const account = await signUp();
  await addMembership(db, account.id, venueId, role);
  return account;
}

function call(who: Account | { apikey: string }, method: string, path: string, body?: unknown) {
  return app.request(path, {
    method,
    headers: {
      ...("cookie" in who ? { Cookie: who.cookie } : { apikey: who.apikey }),
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function addKey(who: Account, venueId: string, key: string, role: "read" | "write" = "write") {
  const res = await call(who, "POST", `/v1/venues/${venueId}/keys`, { key, principal: "pos", role });
  expect(res.status).toBe(201);
}

const readConfig = (key: string, venueId: string) => call({ apikey: key }, "GET", `/v1/venues/${venueId}/config`);

async function grantsOf(key: string) {
  const hash = await sha256Hex(key);
  return db
    .select({ venueId: grants.venueId, grantedBy: grants.grantedBy })
    .from(grants)
    .where(eq(grants.keyHash, hash))
    .orderBy(asc(grants.venueId));
}

const KEY_A = "grant-a-0123456789abcdefghijklmnopqrstuvwxyz";
const KEY_B = "grant-b-0123456789abcdefghijklmnopqrstuvwxyz";
const KEY_C = "grant-c-0123456789abcdefghijklmnopqrstuvwxyz";

describe("removal revokes the grants the member gave", () => {
  it("a key first registered by a second account in another venue loses the victim's grant", async () => {
    const owner = await adminOf("victim");
    const mallory = await memberOf("victim", "admin");
    const alt = await adminOf("altv"); // Mallory's second account, admin of a venue of its own
    await addKey(alt, "altv", KEY_A);
    await addKey(mallory, "victim", KEY_A);
    expect(await grantsOf(KEY_A)).toEqual([
      { venueId: "altv", grantedBy: alt.id },
      { venueId: "victim", grantedBy: mallory.id },
    ]);

    const removed = await call(owner, "DELETE", `/v1/venues/victim/members/${mallory.id}`);
    expect(removed.status).toBe(200);
    expect((await removed.json()).revoked.keys).toBe(1);

    expect((await readConfig(KEY_A, "victim")).status).toBe(404);
    const webhook = await call({ apikey: KEY_A }, "POST", "/v1/venues/victim/webhooks", { url: "https://example.com/h" });
    expect(webhook.status).toBe(404);
    // The other venue's grant was given by the other account and stays.
    expect((await readConfig(KEY_A, "altv")).status).toBe(200);
    expect(await grantsOf(KEY_A)).toEqual([{ venueId: "altv", grantedBy: alt.id }]);
  });

  it("keeps a grant another admin gave to a key another admin minted", async () => {
    const owner = await adminOf("v");
    const leaver = await memberOf("v", "admin");
    await addKey(owner, "v", KEY_A);
    // The leaver repeats the owner's key: the grant exists, so it keeps the owner as its giver.
    await addKey(leaver, "v", KEY_A);
    expect(await grantsOf(KEY_A)).toEqual([{ venueId: "v", grantedBy: owner.id }]);

    const removed = await call(owner, "DELETE", `/v1/venues/v/members/${leaver.id}`);
    expect(removed.status).toBe(200);
    expect((await removed.json()).revoked.keys).toBe(0);
    expect((await readConfig(KEY_A, "v")).status).toBe(200);
  });

  it("still revokes a key the member minted when another admin gave the venue's grant", async () => {
    const owner = await adminOf("v");
    const leaver = await adminOf("w");
    await addMembership(db, leaver.id, "v", "write");
    await addKey(leaver, "w", KEY_A);
    await addKey(owner, "v", KEY_A);

    const removed = await call(owner, "DELETE", `/v1/venues/v/members/${leaver.id}`);
    expect((await removed.json()).revoked.keys).toBe(1);
    expect((await readConfig(KEY_A, "v")).status).toBe(404);
    expect((await readConfig(KEY_A, "w")).status).toBe(200);
  });
});

describe("losing admin revokes the grants the member gave", () => {
  it("a demoted admin's write key stops working in the venue and is deleted with its last grant", async () => {
    const owner = await adminOf("v");
    const ann = await memberOf("v", "admin");
    await addKey(ann, "v", KEY_A);
    expect((await readConfig(KEY_A, "v")).status).toBe(200);

    const demoted = await call(owner, "PATCH", `/v1/venues/v/members/${ann.id}`, { role: "read" });
    expect(demoted.status).toBe(200);
    expect(await demoted.json()).toEqual({ member: { userId: ann.id, role: "read" } });

    expect((await readConfig(KEY_A, "v")).status).toBe(401);
    expect(await grantsOf(KEY_A)).toEqual([]);
    expect(await db.select().from(apiKeys).where(eq(apiKeys.hash, await sha256Hex(KEY_A)))).toEqual([]);
  });

  it("leaves keys granted by other admins and the member's grants in other venues", async () => {
    const owner = await adminOf("v");
    await createVenue(db, owner.id, { id: "w", name: "w" });
    const ann = await memberOf("v", "admin");
    await addMembership(db, ann.id, "w", "admin");
    await addKey(owner, "v", KEY_A); // the owner's
    await addKey(ann, "v", KEY_B); // Ann's, in this venue
    await addKey(ann, "w", KEY_C); // Ann's, in another venue
    await addKey(owner, "w", KEY_A); // the owner's key, granted in w by the owner

    const demoted = await call(owner, "PATCH", `/v1/venues/v/members/${ann.id}`, { role: "write" });
    expect(demoted.status).toBe(200);

    expect((await readConfig(KEY_A, "v")).status).toBe(200);
    expect((await readConfig(KEY_B, "v")).status).toBe(401);
    expect((await readConfig(KEY_C, "w")).status).toBe(200);
  });

  it("writes only the role change to the audit log and revokes nothing on other changes", async () => {
    const owner = await adminOf("v");
    const ann = await memberOf("v", "admin");
    await addKey(ann, "v", KEY_A);
    const bob = await memberOf("v", "write");
    await addKey(owner, "v", KEY_B);

    expect((await call(owner, "PATCH", `/v1/venues/v/members/${bob.id}`, { role: "read" })).status).toBe(200);
    expect((await call(owner, "PATCH", `/v1/venues/v/members/${bob.id}`, { role: "admin" })).status).toBe(200);
    expect((await call(owner, "PATCH", `/v1/venues/v/members/${ann.id}`, { role: "admin" })).status).toBe(200);
    expect((await readConfig(KEY_A, "v")).status).toBe(200);
    expect((await readConfig(KEY_B, "v")).status).toBe(200);

    await db.execute(sql`TRUNCATE TABLE membership_audit`);
    expect((await call(owner, "PATCH", `/v1/venues/v/members/${ann.id}`, { role: "read" })).status).toBe(200);
    const rows = await db.select({ action: membershipAudit.action }).from(membershipAudit);
    expect(rows).toEqual([{ action: "role_changed" }]);
    expect((await readConfig(KEY_A, "v")).status).toBe(401);
    expect((await readConfig(KEY_B, "v")).status).toBe(200);
  });

  it("a key given with an admin key has no giver and is not reached", async () => {
    const owner = await adminOf("v");
    const ann = await memberOf("v", "admin");
    await addKey(owner, "v", KEY_A, "write");
    // An admin-role key is only minted by SQL or the instance route; give one the venue's grant directly.
    const adminHash = await sha256Hex(KEY_C);
    await db.insert(apiKeys).values({ hash: adminHash, principal: "ops", role: "admin" });
    await db.insert(grants).values({ keyHash: adminHash, venueId: "v" });
    const res = await call({ apikey: KEY_C }, "POST", "/v1/venues/v/keys", { key: KEY_B, principal: "pos", role: "write" });
    expect(res.status).toBe(201);
    expect(await grantsOf(KEY_B)).toEqual([{ venueId: "v", grantedBy: null }]);

    expect((await call(owner, "PATCH", `/v1/venues/v/members/${ann.id}`, { role: "read" })).status).toBe(200);
    expect((await readConfig(KEY_B, "v")).status).toBe(200);
  });
});
