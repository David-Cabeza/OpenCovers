// Security review hardening: a staff caller cannot write into the guest channel's `public:` key namespace (C2), the
// config, services and erasure bodies answer `invalid_request` when they are not a JSON object instead of a 500, and
// the event feed's `limit` is the integer from 1 to 1000 that `openapi.yaml` states (C11).
import { sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { idempotencyKeys, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";

const VENUE = "hygiene";
const ADMIN = "hygiene-admin";

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE TABLE grants, api_keys, idempotency_keys, services, tables, venues RESTART IDENTITY CASCADE`);
  await db.insert(venues).values({ id: VENUE, name: VENUE, timezone: "Europe/Madrid" });
  await addKey(db, ADMIN, "admin", [VENUE], "admin");
});

function call(method: string, path: string, body?: string, headers: Record<string, string> = {}) {
  return app.request(`/v1/venues/${VENUE}${path}`, {
    method,
    headers: { apikey: ADMIN, "content-type": "application/json", ...headers },
    body,
  });
}

async function expectInvalid(res: Response, label: string) {
  expect(res.status, label).toBe(400);
  expect(((await res.json()) as { code: string }).code, label).toBe("invalid_request");
}

describe("the public: key prefix", () => {
  const reservation = JSON.stringify({ date: "2030-01-10", time: "21:00", partySize: 2, guest: { name: "Ana" } });

  it("refuses a staff write whose Idempotency-Key starts with public:, in any case, and stores nothing", async () => {
    const uuid = crypto.randomUUID();
    for (const key of [`public:${uuid}`, `PUBLIC:${uuid}`, `Public:x`]) {
      await expectInvalid(await call("POST", "/reservations", reservation, { "Idempotency-Key": key }), key);
      await expectInvalid(await call("POST", "/reservations/walk-in", JSON.stringify({ partySize: 2 }), { "Idempotency-Key": key }), key);
      await expectInvalid(await call("POST", "/waitlist", JSON.stringify({ partySize: 2, guest: { name: "Eva" } }), { "Idempotency-Key": key }), key);
    }
    expect(await db.select().from(idempotencyKeys)).toEqual([]);
  });

  it("still takes a staff key that only contains public: later on", async () => {
    const res = await call("POST", "/reservations", reservation, { "Idempotency-Key": "staff-public:1" });
    expect(res.status).not.toBe(400);
  });
});

describe("bodies that are not a JSON object", () => {
  const bodies = [undefined, "", "{", "not json", "null", "[]", "1", '"x"'];

  it.each(bodies)("PUT /config, POST /services and POST /erasure answer invalid_request for %j", async (body) => {
    await expectInvalid(await call("PUT", "/config", body), "config");
    await expectInvalid(await call("POST", "/services", body), "services");
    await expectInvalid(await call("POST", "/erasure", body), "erasure");
  });

  it("refuses an erasure whose guestId or principal is not a string", async () => {
    for (const body of [{ guestId: 1 }, { guestId: ["a"] }, { principal: {} }, { guestId: "g", principal: 2 }]) {
      await expectInvalid(await call("POST", "/erasure", JSON.stringify(body)), JSON.stringify(body));
    }
    expect((await call("POST", "/erasure", JSON.stringify({ guestId: "nobody@example.com" }))).status).toBe(200);
  });
});

describe("the event feed limit", () => {
  it.each(["0", "-1", "1001", "1.5", "abc", "", "1e3", " 5"])("refuses limit=%j with invalid_request", async (limit) => {
    await expectInvalid(await call("GET", `/events?limit=${encodeURIComponent(limit)}`), limit);
  });

  it.each(["1", "100", "1000"])("takes limit=%s", async (limit) => {
    expect((await call("GET", `/events?limit=${limit}`)).status).toBe(200);
  });

  it("takes no limit", async () => {
    expect((await call("GET", "/events")).status).toBe(200);
  });
});
