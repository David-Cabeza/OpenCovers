import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { session } from "../src/db/schema";
import { demoSettings } from "../src/demo/settings";
import { createAuth } from "../src/lib/auth";

beforeAll(async () => {
  await migrateDb();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function storedAddress(trustProxy: string, forwardedFor: string) {
  vi.stubEnv("TRUST_PROXY", trustProxy);
  const res = await createAuth(demoSettings({})).handler(
    new Request("http://localhost:3000/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000", "x-forwarded-for": forwardedFor },
      body: JSON.stringify({ name: "Staff", email: `${crypto.randomUUID()}@example.com`, password: "password123" }),
    }),
  );
  expect(res.status).toBe(200);
  const { user } = await res.json();
  const rows = await db.select({ ipAddress: session.ipAddress }).from(session).where(eq(session.userId, user.id));
  expect(rows).toHaveLength(1);
  return rows[0].ipAddress;
}

describe("the address stored with a session", () => {
  it.each(["false", ""])("is empty with TRUST_PROXY=%j, whatever X-Forwarded-For says", async (trustProxy) => {
    expect(await storedAddress(trustProxy, "203.0.113.77")).toBe("");
  });

  it("is the one the proxy sent with TRUST_PROXY=true", async () => {
    expect(await storedAddress("true", "203.0.113.77")).toBe("203.0.113.77");
  });
});
