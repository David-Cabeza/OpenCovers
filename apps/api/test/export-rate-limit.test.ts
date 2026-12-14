// C140: a venue exports a limited number of times a day (rule `venue_export`). Only the venue admin's staff session
// spends it: a caller refused for its role or credentials does not, and neither does an export refused as busy.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";

process.env.RATE_LIMIT = "on";
process.env.RATE_LIMIT_VENUE_EXPORT = "2/24h";
process.env.TRUST_PROXY = "true";

const { default: app } = await import("../src/app");
const { db } = await import("../src/db/client");
const { migrateDb } = await import("../src/db/migrate");
const { venues } = await import("../src/db/schema");
const { addKey } = await import("../src/lib/api-keys");
const { auth } = await import("../src/lib/auth");
const { addMembership } = await import("../src/lib/memberships");

afterAll(() => {
  delete process.env.RATE_LIMIT;
  delete process.env.RATE_LIMIT_VENUE_EXPORT;
  delete process.env.TRUST_PROXY;
});

let counter = 0;

beforeAll(async () => {
  await migrateDb();
  await db.execute(sql`TRUNCATE TABLE idempotency_keys, account, session, verification, "user", venue_memberships, api_keys, grants, membership_audit, venue_sequences, venues RESTART IDENTITY CASCADE`);
  for (const id of ["rl-a", "rl-b"]) await db.insert(venues).values({ id, name: id, timezone: "Europe/Madrid" });
});

async function session(venue: string, role: "write" | "admin") {
  const res = await auth.api.signUpEmail({
    body: { name: "Staff", email: `export-limit-${++counter}@example.com`, password: "password123" },
    asResponse: true,
  });
  const { user } = (await res.clone().json()) as { user: { id: string } };
  await addMembership(db, user.id, venue, role);
  return res.headers.get("set-cookie")!;
}

const post = (venue: string, headers: Record<string, string>) =>
  app.request(`/v1/venues/${venue}/export`, {
    method: "POST",
    headers: { origin: "http://localhost:5173", "x-forwarded-for": `203.0.113.${++counter}`, ...headers },
  });

it("refuses the third export of a venue's day with rate_limited, per venue, counting only the admin's session", async () => {
  const admin = await session("rl-a", "admin");
  const writer = await session("rl-a", "write");
  await addKey(db, "rl-admin-key", "integration", ["rl-a"], "admin");
  for (let i = 0; i < 4; i++) {
    expect((await post("rl-a", { cookie: writer })).status).toBe(403);
    expect((await post("rl-a", { apikey: "rl-admin-key" })).status).toBe(403);
    expect((await post("rl-a", {})).status).toBe(401);
  }
  const first = await post("rl-a", { cookie: admin });
  expect(first.status).toBe(200);
  // Busy while the first one runs: refused, and not counted.
  expect((await post("rl-a", { cookie: admin })).status).toBe(503);
  await first.text();
  const second = await post("rl-a", { cookie: admin });
  expect(second.status).toBe(200);
  await second.text();
  const refused = await post("rl-a", { cookie: admin });
  expect(refused.status).toBe(429);
  expect(((await refused.json()) as any).code).toBe("rate_limited");
  expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  const other = await post("rl-b", { cookie: await session("rl-b", "admin") });
  expect(other.status).toBe(200);
  await other.text();
});
