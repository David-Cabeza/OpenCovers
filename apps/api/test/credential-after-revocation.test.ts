import { and, eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { apiKeys, grants, invitations, venueMemberships } from "../src/db/schema";
import { auth } from "../src/lib/auth";
import { addMembership, type Role } from "../src/lib/memberships";
import { createVenue } from "../src/lib/venue";

// An admin removed or demoted while their request body is still in flight must not mint a credential the revocation
// did not see (ADR-0011): the role is checked again under the same lock the revocation takes.

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  delete process.env.SIGNUP;
  await db.execute(
    sql`TRUNCATE TABLE idempotency_keys, membership_audit, invitations, account, session, verification, "user", venue_memberships, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
});

interface Account {
  id: string;
  email: string;
  cookie: string;
}

let n = 0;
async function signUp(): Promise<Account> {
  n += 1;
  const email = `staff-${n}-${Math.random().toString(36).slice(2)}@example.com`;
  const res = await auth.api.signUpEmail({
    body: { name: "Staff", email, password: "password123" },
    asResponse: true,
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`sign-up refused: ${JSON.stringify(body)}`);
  return { id: body.user.id, email, cookie: res.headers.get("set-cookie")! };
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

function call(who: Account, method: string, path: string, body?: unknown) {
  return app.request(path, {
    method,
    headers: { Cookie: who.cookie, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

// A request whose headers (with Content-Length) arrive now and whose body arrives when `release` is called.
function heldPost(who: Account, path: string, body: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const response = Promise.resolve(
    app.request(
      new Request(`http://localhost${path}`, {
        method: "POST",
        headers: {
          Cookie: who.cookie,
          "content-type": "application/json",
          "content-length": String(bytes.length),
        },
        body: stream,
        duplex: "half",
      } as RequestInit),
    ),
  );
  const release = () => {
    controller.enqueue(bytes);
    controller.close();
  };
  return { response, release };
}

// Long enough for the role check at header time to have run and the handler to be waiting for the body.
const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

const countInvitations = async (venueId: string) =>
  (await db.select().from(invitations).where(eq(invitations.venueId, venueId))).length;

describe("a credential requested before removal but written after it", () => {
  it("is refused for an invitation when the actor was removed meanwhile", async () => {
    const admin = await adminOf("v1");
    const leaver = await memberOf("v1", "admin");
    const held = heldPost(leaver, "/v1/venues/v1/invitations", { role: "admin" });
    await settle();
    expect((await call(admin, "DELETE", `/v1/venues/v1/members/${leaver.id}`)).status).toBe(200);
    held.release();
    const res = await held.response;
    // 401: the body is read before the check now, and the removal ended the account's only membership and its sessions.
    expect([401, 404]).toContain(res.status);
    expect(await countInvitations("v1")).toBe(0);
  });

  it("is refused for an invitation when the actor was demoted meanwhile", async () => {
    const admin = await adminOf("v1");
    const leaver = await memberOf("v1", "admin");
    const held = heldPost(leaver, "/v1/venues/v1/invitations", { role: "admin" });
    await settle();
    const demote = await call(admin, "PATCH", `/v1/venues/v1/members/${leaver.id}`, { role: "write" });
    expect(demote.status).toBe(200);
    held.release();
    const res = await held.response;
    expect([403, 404]).toContain(res.status);
    expect(await countInvitations("v1")).toBe(0);
  });

  it("is refused for a key grant when the actor was removed meanwhile", async () => {
    const admin = await adminOf("v1");
    const leaver = await memberOf("v1", "admin");
    const held = heldPost(leaver, "/v1/venues/v1/keys", { key: "k".repeat(40), principal: "bot", role: "write" });
    await settle();
    expect((await call(admin, "DELETE", `/v1/venues/v1/members/${leaver.id}`)).status).toBe(200);
    held.release();
    const res = await held.response;
    expect(res.status).toBe(401);
    expect(await db.select().from(grants).where(eq(grants.venueId, "v1"))).toHaveLength(0);
    expect(await db.select().from(apiKeys)).toHaveLength(0);
  });

  it("still lets a current admin create both", async () => {
    const admin = await adminOf("v1");
    const held = heldPost(admin, "/v1/venues/v1/invitations", { role: "read" });
    await settle();
    held.release();
    expect((await held.response).status).toBe(201);
    const key = heldPost(admin, "/v1/venues/v1/keys", { key: "k".repeat(40), principal: "bot", role: "read" });
    await settle();
    key.release();
    expect((await key.response).status).toBe(201);
    expect(
      await db
        .select()
        .from(venueMemberships)
        .where(and(eq(venueMemberships.venueId, "v1"), eq(venueMemberships.userId, admin.id))),
    ).toHaveLength(1);
  });
});
