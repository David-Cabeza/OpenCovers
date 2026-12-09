// C106 and C107 (ADR-0033): a key lists the venues it may act on, and reads their tables and floor.
import { addDays } from "../src/lib/time";
import { sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.PUBLIC_CHALLENGE_SECRET = "test-secret-for-the-public-form-challenge";
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { apiKeys, grants, user, venues } from "../src/db/schema";
import { provisionSandbox } from "../src/demo/provision";
import { addKey, addVenueKey, revokeVenueKey } from "../src/lib/api-keys";
import { auth } from "../src/lib/auth";
import { sha256Hex } from "../src/lib/reservations";
import { createVenue } from "../src/lib/venue";

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE TABLE demo_sandbox, account, session, verification, "user", venue_memberships, sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guests, guest_audit, self_service_links, grants, api_keys, services, tables, floor_items, webhook_endpoints, venue_online_booking, venues, invitations, guest_blocklist RESTART IDENTITY CASCADE`,
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
});

let n = 0;
const newKey = () => `key-${++n}-${Math.random().toString(36).slice(2)}-0123456789abcdefghij`;

async function owner(): Promise<{ id: string; cookie: string }> {
  const res = await auth.api.signUpEmail({
    body: { name: "Owner", email: `owner-${++n}-${Math.random().toString(36).slice(2)}@example.com`, password: "password123" },
    asResponse: true,
  });
  const body = await res.json();
  return { id: body.user.id, cookie: res.headers.get("set-cookie")! };
}

async function venue(ownerId: string, id: string, name: string, timezone = "Europe/Madrid") {
  await createVenue(db, ownerId, { id, name, timezone });
  return id;
}

const get = (path: string, headers: Record<string, string>) => app.request(path, { headers });
const listed = async (apikey: string) => {
  const res = await get("/v1/venues", { apikey });
  expect(res.status).toBe(200);
  return (await res.json()).venues as { id: string; name: string; timezone: string; enabled: boolean; role: string }[];
};

describe("GET /v1/venues with a key (C106)", () => {
  it("lists only the granted venue, with its name, time zone, enabled flag and the key's role", async () => {
    const me = await owner();
    const a = await venue(me.id, "venue-a", "La Taberna del Faro");
    await venue(me.id, "venue-b", "Bar Otro", "America/Mexico_City");
    const key = newKey();
    await addKey(db, key, "agent", [a], "write");
    expect(await listed(key)).toEqual([
      { id: a, name: "La Taberna del Faro", timezone: "Europe/Madrid", enabled: false, role: "write" },
    ]);
  });

  it("lists every granted venue by name", async () => {
    const me = await owner();
    const a = await venue(me.id, "venue-a", "Zeta");
    const b = await venue(me.id, "venue-b", "Alfa");
    await venue(me.id, "venue-c", "Medio");
    const key = newKey();
    await addKey(db, key, "agent", [a, b], "read");
    expect((await listed(key)).map((v) => [v.id, v.role])).toEqual([
      [b, "read"],
      [a, "read"],
    ]);
  });

  it("lists every venue of the instance for a key granted all venues, one made after the key included", async () => {
    const me = await owner();
    await venue(me.id, "venue-a", "Uno");
    const key = newKey();
    await addKey(db, key, "ops", ["*"], "admin");
    await venue(me.id, "venue-b", "Dos");
    expect((await listed(key)).map((v) => [v.name, v.role])).toEqual([
      ["Dos", "admin"],
      ["Uno", "admin"],
    ]);
  });

  it("does not list a grant that names no existing venue, and tells it apart from nothing", async () => {
    const me = await owner();
    await venue(me.id, "venue-a", "Real");
    const ghost = newKey();
    await addKey(db, ghost, "agent", ["does-not-exist"], "read");
    expect(await listed(ghost)).toEqual([]);
    const deleted = newKey();
    const gone = await venue(me.id, "venue-gone", "Borrado");
    await addKey(db, deleted, "agent", [gone], "read");
    await db.execute(sql`DELETE FROM venues WHERE id = ${gone}`);
    expect(await listed(deleted)).toEqual([]);
  });

  it("drops a venue revoked from the key, and refuses the key once every grant is revoked", async () => {
    const me = await owner();
    const a = await venue(me.id, "venue-a", "A");
    const b = await venue(me.id, "venue-b", "B");
    const key = newKey();
    await addKey(db, key, "agent", [a, b], "write");
    const hash = await sha256Hex(key);
    await revokeVenueKey(db, a, hash);
    expect((await listed(key)).map((v) => v.id)).toEqual([b]);
    await revokeVenueKey(db, b, hash);
    const res = await get("/v1/venues", { apikey: key });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "unauthorized" });
  });

  it("answers an unknown key as every route does, naming no venue", async () => {
    const me = await owner();
    const a = await venue(me.id, "venue-a", "Secreto");
    const onList = await get("/v1/venues", { apikey: "not-a-key-0123456789abcdefghijklmnop" });
    const onRoute = await get(`/v1/venues/${a}/tables`, { apikey: "not-a-key-0123456789abcdefghijklmnop" });
    expect(onList.status).toBe(401);
    const body = await onList.text();
    expect(body).toBe(await onRoute.text());
    expect(body).not.toContain("Secreto");
    expect(body).not.toContain(a);
  });

  it("lets a read key list and writes nothing", async () => {
    const me = await owner();
    const a = await venue(me.id, "venue-a", "A");
    const key = newKey();
    await addKey(db, key, "reader", [a], "read");
    const before = await db.select().from(grants);
    const keysBefore = await db.select().from(apiKeys);
    expect((await listed(key)).map((v) => v.role)).toEqual(["read"]);
    expect(await db.select().from(grants)).toEqual(before);
    expect(await db.select().from(apiKeys)).toEqual(keysBefore);
  });

  it("answers for the key when a session cookie comes with it, and a session alone is unchanged", async () => {
    const me = await owner();
    const mine = await venue(me.id, "venue-mine", "Mía");
    const other = await venue((await owner()).id, "venue-other", "Ajena");
    const key = newKey();
    await addKey(db, key, "agent", [other], "read");
    const both = await get("/v1/venues", { apikey: key, cookie: me.cookie });
    expect((await both.json()).venues.map((v: { id: string }) => v.id)).toEqual([other]);
    const session = await get("/v1/venues", { cookie: me.cookie });
    expect((await session.json()).venues).toEqual([
      { id: mine, name: "Mía", timezone: "Europe/Madrid", enabled: false, role: "admin" },
    ]);
    expect((await get("/v1/venues", {})).status).toBe(401);
  });

  it("lists only its own sandbox for a key made in a demo sandbox", async () => {
    vi.stubEnv("DEMO_MODE", "1");
    const sandboxes: string[] = [];
    for (const name of ["a", "b"]) {
      const id = crypto.randomUUID();
      await db.insert(user).values({ id, name, email: `sandbox-${name}-${id}@example.com`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
      sandboxes.push((await provisionSandbox(db, id)).venueId);
    }
    const me = await owner();
    await venue(me.id, "venue-real", "Real");
    const key = newKey();
    expect(await addVenueKey(db, sandboxes[0]!, key, "demo-agent", "write")).toEqual({ ok: true });
    const list = await listed(key);
    expect(list.map((v) => v.id)).toEqual([sandboxes[0]]);
    expect(list[0]).toMatchObject({ name: "La Taberna del Faro", timezone: "Europe/Madrid", role: "write" });
    const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(venues);
    expect(count!.n).toBe(3);
  });

  it("reaches the venue routes of every listed id and gets venue_not_found for any other, as for an unknown id", async () => {
    const me = await owner();
    const a = await venue(me.id, "venue-a", "A");
    const b = await venue(me.id, "venue-b", "B");
    const key = newKey();
    await addKey(db, key, "agent", [a], "read");
    for (const v of await listed(key)) {
      expect((await get(`/v1/venues/${v.id}/config`, { apikey: key })).status).toBe(200);
    }
    const other = await get(`/v1/venues/${b}/config`, { apikey: key });
    const unknown = await get(`/v1/venues/no-such-venue/config`, { apikey: key });
    expect(other.status).toBe(404);
    expect(await other.text()).toBe(await unknown.text());
  });
});

describe("tables and floor for a key (C107)", () => {
  it("lets a read key read the tables and the floor of its venue, and refuses another venue's", async () => {
    vi.stubEnv("DEMO_MODE", "1");
    const id = crypto.randomUUID();
    await db.insert(user).values({ id, name: "V", email: `floor-${id}@example.com`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
    const sandbox = (await provisionSandbox(db, id)).venueId;
    const me = await owner();
    const other = await venue(me.id, "venue-other", "Otro");
    const key = newKey();
    await addKey(db, key, "reader", [sandbox], "read");

    const tablesRes = await get(`/v1/venues/${sandbox}/tables`, { apikey: key });
    expect(tablesRes.status).toBe(200);
    const { tables } = await tablesRes.json();
    expect(tables.length).toBeGreaterThan(0);

    // A booking that holds a table makes that table occupied at its start, on its night.
    const search = await get(`/v1/venues/${sandbox}/reservations/search?dateStart=${addDays(new Date().toISOString().slice(0, 10), -2)}&dateEnd=${addDays(new Date().toISOString().slice(0, 10), 60)}&status=booked`, { apikey: key });
    const held = ((await search.json()).reservations as { id: string; serviceDate: string; time: string; tables: string[]; partySize: number }[]).find(
      (r) => r.tables.length > 0,
    )!;
    const floorRes = await get(`/v1/venues/${sandbox}/floor?night=${held.serviceDate}&time=${held.time}`, { apikey: key });
    expect(floorRes.status).toBe(200);
    const floor = (await floorRes.json()).tables as { id: string; occupied: boolean; reservationId?: string; partySize?: number }[];
    expect(floor.map((t) => t.id).sort()).toEqual(tables.map((t: { id: string }) => t.id).sort());
    expect(floor.find((t) => t.id === held.tables[0])).toMatchObject({ occupied: true, reservationId: held.id, partySize: held.partySize });

    for (const path of ["tables", "floor"]) {
      const res = await get(`/v1/venues/${other}/${path}`, { apikey: key });
      expect(res.status, path).toBe(404);
      expect(await res.json(), path).toMatchObject({ code: "venue_not_found" });
    }
  });
});
