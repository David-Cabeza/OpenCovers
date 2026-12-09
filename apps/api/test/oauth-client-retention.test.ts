import { eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { oauthAccessToken, oauthClient, oauthConsent, oauthRefreshToken, user } from "../src/db/schema";
import { OAUTH_CLIENT_RETENTION_DAYS, deleteUnusedOAuthClients, oauthClientRetentionDays, runRetention } from "../src/lib/retention";

// ADR-0014: oauth_client rows the metadata-document flow stored are deleted when nothing uses them.

const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE TABLE oauth_access_token, oauth_refresh_token, oauth_consent, oauth_client_resource, oauth_client, account, session, verification, "user" RESTART IDENTITY CASCADE`,
  );
});

async function client(id: string, age: number, discovery: string | null = "cimd") {
  await db.insert(oauthClient).values({
    id,
    clientId: id,
    clientDiscoveryId: discovery,
    redirectUris: ["https://agent.example.com/cb"],
    createdAt: daysAgo(age),
    updatedAt: daysAgo(age),
  });
}

async function clientIds() {
  return (await db.select({ id: oauthClient.clientId }).from(oauthClient)).map((r) => r.id).sort();
}

async function person() {
  await db.insert(user).values({ id: "u1", name: "U", email: "u1@example.com", emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
}

describe("OAuth client retention", () => {
  it("deletes unused discovered clients past the period and keeps the rest", async () => {
    await client("old-unused", OAUTH_CLIENT_RETENTION_DAYS + 5);
    await client("young-unused", 1);
    await client("old-preregistered", OAUTH_CLIENT_RETENTION_DAYS + 5, null);
    await client("old-consented", OAUTH_CLIENT_RETENTION_DAYS + 5);
    await client("old-live-token", OAUTH_CLIENT_RETENTION_DAYS + 5);
    await person();
    await db.insert(oauthConsent).values({ id: "c1", clientId: "old-consented", userId: "u1", scopes: ["opencovers:read"] });
    await db.insert(oauthRefreshToken).values({
      id: "r1",
      token: "t-r1",
      clientId: "old-live-token",
      userId: "u1",
      scopes: ["opencovers:read"],
      expiresAt: new Date(Date.now() + DAY),
    });

    expect(await deleteUnusedOAuthClients(db)).toBe(1);
    expect(await clientIds()).toEqual(["old-consented", "old-live-token", "old-preregistered", "young-unused"]);
  });

  it("clears long-expired tokens so their client can go, and keeps a refresh token that a younger access token uses", async () => {
    await client("expired-only", OAUTH_CLIENT_RETENTION_DAYS + 5);
    await client("still-linked", OAUTH_CLIENT_RETENTION_DAYS + 5);
    await person();
    const stale = daysAgo(OAUTH_CLIENT_RETENTION_DAYS + 2);
    await db.insert(oauthRefreshToken).values([
      { id: "r-old", token: "t-old", clientId: "expired-only", userId: "u1", scopes: ["a"], expiresAt: stale },
      { id: "r-link", token: "t-link", clientId: "still-linked", userId: "u1", scopes: ["a"], expiresAt: stale },
    ]);
    await db.insert(oauthAccessToken).values({
      id: "a-live",
      token: "t-a",
      clientId: "still-linked",
      userId: "u1",
      refreshId: "r-link",
      scopes: ["a"],
      expiresAt: new Date(Date.now() + DAY),
    });

    await deleteUnusedOAuthClients(db);

    expect(await clientIds()).toEqual(["still-linked"]);
    expect(await db.select().from(oauthRefreshToken).where(eq(oauthRefreshToken.id, "r-old"))).toEqual([]);
    expect(await db.select().from(oauthRefreshToken).where(eq(oauthRefreshToken.id, "r-link"))).toHaveLength(1);
  });

  it("runs inside the retention job", async () => {
    await client("old-unused", OAUTH_CLIENT_RETENTION_DAYS + 5);
    const result = await runRetention(db);
    expect(result.failures).toEqual([]);
    expect(await clientIds()).toEqual([]);
  });

  it("reads the period from OAUTH_CLIENT_RETENTION_DAYS and falls back to the default on a bad value", () => {
    expect(oauthClientRetentionDays({ OAUTH_CLIENT_RETENTION_DAYS: "7" })).toBe(7);
    for (const bad of [undefined, "", "0", "-3", "x", "1.5"]) {
      expect(oauthClientRetentionDays({ OAUTH_CLIENT_RETENTION_DAYS: bad })).toBe(OAUTH_CLIENT_RETENTION_DAYS);
    }
  });
});
