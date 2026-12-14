import { and, asc, eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { invitations, membershipAudit, venueMemberships } from "../src/db/schema";
import { auth } from "../src/lib/auth";
import { addMembership, type Role } from "../src/lib/memberships";
import { createVenue } from "../src/lib/venue";

// C32 and C37: pending invitations a member issued are revoked when the member is removed or loses admin.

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

async function signIn(account: Account): Promise<Account> {
  const res = await auth.api.signInEmail({
    body: { email: account.email, password: "password123" },
    asResponse: true,
  });
  if (!res.ok) throw new Error("sign-in refused");
  return { ...account, cookie: res.headers.get("set-cookie")! };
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

async function invite(who: Account, venueId: string, role: Role) {
  const res = await call(who, "POST", `/v1/venues/${venueId}/invitations`, { role });
  expect(res.status).toBe(201);
  return (await res.json()).invitation as { id: string; token: string };
}

const redeem = (who: Account, token: string) => call(who, "POST", "/v1/invitations/redeem", { token });

async function stateOf(id: string) {
  const [row] = await db.select().from(invitations).where(eq(invitations.id, id));
  return { redeemed: row.redeemedAt !== null, revoked: row.revokedAt !== null };
}

const roleOf = async (venueId: string, userId: string) =>
  (
    await db
      .select({ role: venueMemberships.role })
      .from(venueMemberships)
      .where(and(eq(venueMemberships.venueId, venueId), eq(venueMemberships.userId, userId)))
  )[0]?.role ?? null;

const revokeRows = (venueId: string) =>
  db
    .select()
    .from(membershipAudit)
    .where(and(eq(membershipAudit.venueId, venueId), eq(membershipAudit.action, "invite_revoked")))
    .orderBy(asc(membershipAudit.id));

describe("removal revokes the invitations the removed member issued", () => {
  it("a kept admin invitation no longer restores the membership", async () => {
    const admin = await adminOf("v1");
    const leaver = await memberOf("v1", "admin");
    const kept = await invite(leaver, "v1", "admin");

    const res = await call(admin, "DELETE", `/v1/venues/v1/members/${leaver.id}`);
    expect(res.status).toBe(200);
    expect((await res.json()).revoked).toEqual({ keys: 0, sessions: 1, webhooksFlagged: 0, invitations: 1 });

    const again = await signIn(leaver);
    const redeemed = await redeem(again, kept.token);
    expect(redeemed.status).toBe(400);
    expect((await redeemed.json()).code).toBe("invalid_invitation");
    expect(await roleOf("v1", leaver.id)).toBeNull();

    const rows = await revokeRows("v1");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorUserId: admin.id, invitationId: kept.id, role: "admin" });
  });

  it("counts only the member's pending invitations in this venue and leaves the rest", async () => {
    const admin = await adminOf("v1");
    const leaver = await memberOf("v1", "admin");
    await createVenue(db, leaver.id, { id: "v2", name: "v2" });
    const mine1 = await invite(leaver, "v1", "admin");
    const mine2 = await invite(leaver, "v1", "read");
    const used = await invite(leaver, "v1", "write");
    const newcomer = await signUp();
    expect((await redeem(newcomer, used.token)).status).toBe(200);
    const fromAdmin = await invite(admin, "v1", "write");
    const otherVenue = await invite(leaver, "v2", "admin");

    const res = await call(admin, "DELETE", `/v1/venues/v1/members/${leaver.id}`);
    expect((await res.json()).revoked.invitations).toBe(2);

    expect(await stateOf(mine1.id)).toEqual({ redeemed: false, revoked: true });
    expect(await stateOf(mine2.id)).toEqual({ redeemed: false, revoked: true });
    expect(await stateOf(used.id)).toEqual({ redeemed: true, revoked: false });
    expect(await stateOf(fromAdmin.id)).toEqual({ redeemed: false, revoked: false });
    expect(await stateOf(otherVenue.id)).toEqual({ redeemed: false, revoked: false });
    expect(await roleOf("v1", newcomer.id)).toBe("write");
    expect(await revokeRows("v1")).toHaveLength(2);
    expect(await revokeRows("v2")).toHaveLength(0);
  });

  it("a refused removal revokes nothing", async () => {
    const admin = await adminOf("v1");
    const pending = await invite(admin, "v1", "admin");
    const res = await call(admin, "DELETE", `/v1/venues/v1/members/${admin.id}`);
    expect((await res.json()).code).toBe("last_admin");
    expect(await stateOf(pending.id)).toEqual({ redeemed: false, revoked: false });
    expect(await revokeRows("v1")).toHaveLength(0);
  });
});

describe("losing admin revokes the invitations the member issued", () => {
  it("a kept admin invitation no longer raises a demoted member", async () => {
    const admin = await adminOf("v1");
    const demoted = await memberOf("v1", "admin");
    const kept = await invite(demoted, "v1", "admin");
    const fromAdmin = await invite(admin, "v1", "read");

    const res = await call(admin, "PATCH", `/v1/venues/v1/members/${demoted.id}`, { role: "read" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ member: { userId: demoted.id, role: "read" } });

    const redeemed = await redeem(demoted, kept.token);
    expect(redeemed.status).toBe(400);
    expect((await redeemed.json()).code).toBe("invalid_invitation");
    expect(await roleOf("v1", demoted.id)).toBe("read");
    expect(await stateOf(fromAdmin.id)).toEqual({ redeemed: false, revoked: false });

    const rows = await revokeRows("v1");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorUserId: admin.id, invitationId: kept.id, role: "admin" });
  });

  it("keeping admin and a change between non-admin roles revoke nothing", async () => {
    const admin = await adminOf("v1");
    const other = await memberOf("v1", "admin");
    const pending = await invite(other, "v1", "write");
    expect((await call(admin, "PATCH", `/v1/venues/v1/members/${other.id}`, { role: "admin" })).status).toBe(200);
    expect(await stateOf(pending.id)).toEqual({ redeemed: false, revoked: false });

    const reader = await memberOf("v1", "read");
    expect((await call(admin, "PATCH", `/v1/venues/v1/members/${reader.id}`, { role: "write" })).status).toBe(200);
    expect(await revokeRows("v1")).toHaveLength(0);
  });
});
