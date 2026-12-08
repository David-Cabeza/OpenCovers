// C119: a venue writes its logo a limited number of times an hour, accepted or refused, in a bucket of its own.
// Only the venue admin's staff session spends it: a caller refused before that (no session, a junk cookie refused by
// the staff origin guard, another role, a key) does not, and the removal is not counted.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { png } from "./logo-files";

process.env.RATE_LIMIT = "on";
process.env.RATE_LIMIT_LOGO_WRITE = "3/1h";
process.env.TRUST_PROXY = "true";

const { default: app } = await import("../src/app");
const { db } = await import("../src/db/client");
const { migrateDb } = await import("../src/db/migrate");
const { venues } = await import("../src/db/schema");
const { auth } = await import("../src/lib/auth");
const { addMembership } = await import("../src/lib/memberships");

afterAll(() => {
  delete process.env.RATE_LIMIT;
  delete process.env.RATE_LIMIT_LOGO_WRITE;
  delete process.env.TRUST_PROXY;
});

let counter = 0;

beforeAll(async () => {
  await migrateDb();
  await db.execute(sql`TRUNCATE TABLE account, session, verification, "user", venue_memberships, idempotency_keys, venues RESTART IDENTITY CASCADE`);
  for (const id of ["limit-a", "limit-b", "limit-c"]) await db.insert(venues).values({ id, name: id, timezone: "Europe/Madrid" });
});

async function session(venue: string, role: "write" | "admin") {
  const res = await auth.api.signUpEmail({
    body: { name: "Staff", email: `logo-limit-${++counter}@example.com`, password: "password123" },
    asResponse: true,
  });
  const { user } = (await res.clone().json()) as { user: { id: string } };
  await addMembership(db, user.id, venue, role);
  return res.headers.get("set-cookie")!;
}

function write(venue: string, cookie: string, method = "PUT", body: Buffer = png(64, 64)) {
  return app.request(`/v1/venues/${venue}/online-booking/logo`, {
    method,
    headers: { cookie, "content-type": "image/png", "Idempotency-Key": `k-${++counter}`, "x-forwarded-for": `203.0.113.${counter}` },
    body: method === "PUT" ? body : undefined,
  });
}

it("refuses the fourth write of a venue's hour with rate_limited, counting refused uploads, per venue", async () => {
  const admin = await session("limit-a", "admin");
  const writer = await session("limit-a", "write");
  for (let i = 0; i < 5; i++) expect((await write("limit-a", writer)).status).toBe(403);
  expect((await write("limit-a", admin)).status).toBe(200);
  expect((await write("limit-a", admin, "PUT", png(10, 10))).status).toBe(422);
  expect((await write("limit-a", admin, "PUT", Buffer.from("not an image"))).status).toBe(415);
  const refused = await write("limit-a", admin);
  expect(refused.status).toBe(429);
  expect(((await refused.json()) as any).code).toBe("rate_limited");
  expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  // From another address too: the budget is the venue's.
  expect((await write("limit-a", admin)).status).toBe(429);
  expect((await write("limit-a", admin, "DELETE")).status).toBe(200);
  expect((await write("limit-b", await session("limit-b", "admin"))).status).toBe(200);
});

it("does not let callers refused before authorization spend the venue's budget", async () => {
  const path = "/v1/venues/limit-c/online-booking/logo";
  const flood = (headers: Record<string, string>, body: BodyInit = "x") =>
    app.request(path, { method: "PUT", headers: { "x-forwarded-for": `198.51.100.${++counter}`, ...headers }, body });
  // Any cookie header and a body type a page can send cross-site: the staff origin guard answers 400.
  for (let i = 0; i < 5; i++) expect((await flood({ cookie: "junk=1", "content-type": "text/plain" })).status).toBe(400);
  for (let i = 0; i < 5; i++) expect((await flood({ "content-type": "image/png" })).status).toBe(401);
  for (let i = 0; i < 5; i++) {
    expect((await flood({ cookie: "junk=1", "content-type": "image/png", origin: "https://evil.example" })).status).toBe(403);
  }
  expect((await write("limit-c", await session("limit-c", "admin"))).status).toBe(200);
});
