import { createHash, randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.MCP_REMOTE = "experimental";
  process.env.BETTER_AUTH_SECRET = "oauth-member-removal-test-secret-0123";
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { oauthAccessToken, oauthConsent, oauthRefreshToken, user } from "../src/db/schema";
import { auth } from "../src/lib/auth";
import { removeMember } from "../src/lib/members";
import { addMembership } from "../src/lib/memberships";
import { createVenue } from "../src/lib/venue";

// ADR-0014 Revocation: removing a person from their last venue deletes their
// OAuth grants with their sessions, so an agent they connected stops at once.

const ORIGIN = "http://localhost:3000";
const RESOURCE = `${ORIGIN}/mcp`;
const REDIRECT = "https://agent.example.com/callback";
const SCOPE = "opencovers:write offline_access";

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE TABLE idempotency_keys, oauth_access_token, oauth_refresh_token, oauth_consent, oauth_client_resource, oauth_client, account, session, verification, "user", venue_memberships, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
});

const b64 = (bytes: Buffer) => bytes.toString("base64url");
const s256 = (value: string) => b64(createHash("sha256").update(value).digest());

let n = 0;
async function signUp(): Promise<{ id: string; cookie: string }> {
  n += 1;
  const res = await auth.api.signUpEmail({
    body: { name: "Staff", email: `removal-${n}-${Date.now()}@example.com`, password: "password123" },
    asResponse: true,
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`sign-up refused: ${JSON.stringify(body)}`);
  return { id: body.user.id, cookie: res.headers.get("set-cookie")! };
}

/** The account becomes the instance owner and registers one public client. */
async function registerClient(owner: { id: string; cookie: string }): Promise<string> {
  await db.update(user).set({ firstSignup: false });
  await db.update(user).set({ firstSignup: true }).where(eq(user.id, owner.id));
  const client = await auth.api.adminCreateOAuthClient({
    headers: new Headers({ cookie: owner.cookie }),
    body: {
      client_name: "Test agent",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    },
  });
  return client.client_id;
}

async function token(form: Record<string, string>): Promise<{ status: number; body: any }> {
  const res = await app.fetch(
    new Request(`${ORIGIN}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form),
    }),
  );
  return { status: res.status, body: await res.json() };
}

async function grantTokens(cookie: string, clientId: string) {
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
  const authorize = await app.fetch(
    new Request(`${ORIGIN}/api/auth/oauth2/authorize?${params}`, { headers: { cookie }, redirect: "manual" }),
  );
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
  const result = await token({
    grant_type: "authorization_code",
    code: new URL(location).searchParams.get("code")!,
    code_verifier: verifier,
    redirect_uri: REDIRECT,
    client_id: clientId,
    resource: RESOURCE,
  });
  expect(result.status).toBe(200);
  expect(result.body.refresh_token).toEqual(expect.any(String));
  return result.body as { access_token: string; refresh_token: string };
}

async function oauthRows(userId: string) {
  const [access, refresh, consent] = await Promise.all([
    db.select().from(oauthAccessToken).where(eq(oauthAccessToken.userId, userId)),
    db.select().from(oauthRefreshToken).where(eq(oauthRefreshToken.userId, userId)),
    db.select().from(oauthConsent).where(eq(oauthConsent.userId, userId)),
  ]);
  return { access: access.length, refresh: refresh.length, consent: consent.length };
}

describe("member removal and OAuth grants (ADR-0014 Revocation)", () => {
  it("removal from the last venue deletes the person's tokens and consent, and the refresh token is refused", async () => {
    const admin = await signUp();
    await createVenue(db, admin.id, { id: "v1", name: "v1" });
    const clientId = await registerClient(admin);
    const waiter = await signUp();
    await addMembership(db, waiter.id, "v1", "write");
    const tokens = await grantTokens(waiter.cookie, clientId);
    expect(await oauthRows(waiter.id)).toEqual({ access: 1, refresh: 1, consent: 1 });

    const removed = await removeMember(db, "v1", admin.id, waiter.id);
    expect(removed.ok).toBe(true);

    expect(await oauthRows(waiter.id)).toEqual({ access: 0, refresh: 0, consent: 0 });
    const stored = await db
      .select()
      .from(oauthAccessToken)
      .where(eq(oauthAccessToken.token, s256(tokens.access_token)));
    expect(stored).toEqual([]);
    const refresh = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId });
    expect(refresh.status).toBe(400);
    expect(refresh.body.error).toBe("invalid_grant");
  });

  it("keeps the grants of a person who is still a member of another venue", async () => {
    const admin = await signUp();
    await createVenue(db, admin.id, { id: "v1", name: "v1" });
    await createVenue(db, admin.id, { id: "v2", name: "v2" });
    const clientId = await registerClient(admin);
    const waiter = await signUp();
    await addMembership(db, waiter.id, "v1", "write");
    await addMembership(db, waiter.id, "v2", "write");
    const tokens = await grantTokens(waiter.cookie, clientId);

    expect((await removeMember(db, "v1", admin.id, waiter.id)).ok).toBe(true);

    // No per-venue grant table exists yet, so the grant cannot be narrowed to v2.
    expect(await oauthRows(waiter.id)).toEqual({ access: 1, refresh: 1, consent: 1 });
    const refresh = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId });
    expect(refresh.status).toBe(200);
  });

  it("leaves other people's grants alone", async () => {
    const admin = await signUp();
    await createVenue(db, admin.id, { id: "v1", name: "v1" });
    const clientId = await registerClient(admin);
    const waiter = await signUp();
    const other = await signUp();
    await addMembership(db, waiter.id, "v1", "write");
    await addMembership(db, other.id, "v1", "write");
    await grantTokens(waiter.cookie, clientId);
    await grantTokens(other.cookie, clientId);

    expect((await removeMember(db, "v1", admin.id, waiter.id)).ok).toBe(true);

    expect(await oauthRows(other.id)).toEqual({ access: 1, refresh: 1, consent: 1 });
  });

  it("sign out everywhere (revoke-sessions) deletes the person's tokens and consent, offline refresh token included", async () => {
    const admin = await signUp();
    await createVenue(db, admin.id, { id: "v1", name: "v1" });
    const clientId = await registerClient(admin);
    const waiter = await signUp();
    const other = await signUp();
    await addMembership(db, waiter.id, "v1", "write");
    await addMembership(db, other.id, "v1", "write");
    const tokens = await grantTokens(waiter.cookie, clientId);
    await grantTokens(other.cookie, clientId);

    const res = await app.fetch(
      new Request(`${ORIGIN}/api/auth/revoke-sessions`, {
        method: "POST",
        headers: { cookie: waiter.cookie, origin: ORIGIN, "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(res.status).toBe(200);

    expect(await oauthRows(waiter.id)).toEqual({ access: 0, refresh: 0, consent: 0 });
    const refresh = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId });
    expect(refresh.status).toBe(400);
    expect(refresh.body.error).toBe("invalid_grant");
    expect(await oauthRows(other.id)).toEqual({ access: 1, refresh: 1, consent: 1 });
  });

  it.each([
    ["/revoke-other-sessions", {}],
    ["/change-password", { currentPassword: "password123", newPassword: "another-password-456" }],
  ])("%s deletes the person's tokens and consent, and the refresh token is refused", async (path, body) => {
    const admin = await signUp();
    await createVenue(db, admin.id, { id: "v1", name: "v1" });
    const clientId = await registerClient(admin);
    const waiter = await signUp();
    const other = await signUp();
    await addMembership(db, waiter.id, "v1", "write");
    await addMembership(db, other.id, "v1", "write");
    const tokens = await grantTokens(waiter.cookie, clientId);
    await grantTokens(other.cookie, clientId);

    const res = await app.fetch(
      new Request(`${ORIGIN}/api/auth/${path.slice(1)}`, {
        method: "POST",
        headers: { cookie: waiter.cookie, origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    expect(res.status).toBe(200);

    expect(await oauthRows(waiter.id)).toEqual({ access: 0, refresh: 0, consent: 0 });
    const refresh = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId });
    expect(refresh.status).toBe(400);
    expect(refresh.body.error).toBe("invalid_grant");
    expect(await oauthRows(other.id)).toEqual({ access: 1, refresh: 1, consent: 1 });
  });

  it("ends a grant 90 days after the approval, whatever its refresh token's age, and a new approval starts again", async () => {
    const admin = await signUp();
    await createVenue(db, admin.id, { id: "v1", name: "v1" });
    const clientId = await registerClient(admin);
    const waiter = await signUp();
    const other = await signUp();
    await addMembership(db, waiter.id, "v1", "write");
    await addMembership(db, other.id, "v1", "write");
    const tokens = await grantTokens(waiter.cookie, clientId);
    await grantTokens(other.cookie, clientId);
    const approved = (days: number) =>
      db.update(oauthConsent).set({ updatedAt: new Date(Date.now() - days * 86_400_000) }).where(eq(oauthConsent.userId, waiter.id));
    const refresh = (refresh_token: string) => token({ grant_type: "refresh_token", refresh_token, client_id: clientId });

    await approved(89);
    const rotated = await refresh(tokens.refresh_token);
    expect(rotated.status).toBe(200);

    await approved(91);
    const refused = await refresh(rotated.body.refresh_token);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("invalid_grant");
    expect(await oauthRows(waiter.id)).toEqual({ access: 0, refresh: 0, consent: 0 });
    expect(await oauthRows(other.id)).toEqual({ access: 1, refresh: 1, consent: 1 });

    const again = await grantTokens(waiter.cookie, clientId);
    expect((await refresh(again.refresh_token)).status).toBe(200);
  });
});
