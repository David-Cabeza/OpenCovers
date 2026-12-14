// C28: the staff reads that cost the most are limited per principal and venue.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";

process.env.RATE_LIMIT = "on";
process.env.RATE_LIMIT_STAFF_AVAILABILITY = "2/1h";
process.env.RATE_LIMIT_STAFF_SEARCH = "2/1h";

const { default: app } = await import("../src/app");
const { db } = await import("../src/db/client");
const { migrateDb } = await import("../src/db/migrate");
const { venues } = await import("../src/db/schema");
const { auth } = await import("../src/lib/auth");
const { addMembership } = await import("../src/lib/memberships");

afterAll(() => {
  delete process.env.RATE_LIMIT;
  delete process.env.RATE_LIMIT_STAFF_AVAILABILITY;
  delete process.env.RATE_LIMIT_STAFF_SEARCH;
});

beforeAll(async () => {
  await migrateDb();
  await db.execute(sql`TRUNCATE TABLE idempotency_keys, account, session, verification, "user", venue_memberships, venues RESTART IDENTITY CASCADE`);
  for (const id of ["read-a", "read-b"]) await db.insert(venues).values({ id, name: id, timezone: "Europe/Madrid" });
});

let n = 0;
async function member(...ids: string[]) {
  const res = await auth.api.signUpEmail({
    body: { name: "Staff", email: `read-limit-${++n}@example.com`, password: "password123" },
    asResponse: true,
  });
  const { user } = (await res.clone().json()) as { user: { id: string } };
  for (const id of ids) await addMembership(db, user.id, id, "read");
  return res.headers.get("set-cookie")!;
}

const get = (path: string, cookie?: string) => app.request(`/v1/venues/${path}`, { headers: cookie ? { cookie } : {} });

it("shares one budget between availability and explain, and one between the two reservation reads", async () => {
  const ana = await member("read-a", "read-b");
  const bea = await member("read-a");
  for (const [first, second] of [
    ["availability?date=2030-01-07&partySize=2", "availability/explain?date=2030-01-07&time=20:00&partySize=2"],
    ["reservations", "reservations/search?dateStart=2030-01-01&dateEnd=2030-01-02"],
  ]) {
    expect((await get(`read-a/${first}`, ana)).status).not.toBe(429);
    expect((await get(`read-a/${second}`, ana)).status).not.toBe(429);
    const refused = await get(`read-a/${first}`, ana);
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as any).code).toBe("rate_limited");
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await get(`read-a/${second}`, ana)).status).toBe(429);
    // Another principal, and the same principal in another venue, have their own.
    expect((await get(`read-a/${first}`, bea)).status).not.toBe(429);
    expect((await get(`read-b/${first}`, ana)).status).not.toBe(429);
  }
  // A caller refused before the route spends nothing and is not told about the budget.
  expect((await get("read-a/reservations")).status).toBe(401);
});
