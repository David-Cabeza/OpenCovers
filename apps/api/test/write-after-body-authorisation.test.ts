import { eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { reservations, services, tables, venues, webhookEndpoints } from "../src/db/schema";
import { auth } from "../src/lib/auth";
import { addMembership, type Role } from "../src/lib/memberships";
import { createVenue } from "../src/lib/venue";

// A destructive or configuration write is authorised when its body has been read, not when its headers arrived
// (ADR-0011, amendment of 2026-12-14). An admin removed while the body is in flight gets a refusal and no write: 401
// when the removal ended their last membership and so their sessions, 404 when they keep another venue.

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  delete process.env.SIGNUP;
  await db.execute(
    sql`TRUNCATE TABLE idempotency_keys, membership_audit, invitations, account, session, verification, "user", venue_memberships, grants, api_keys, services, tables, webhook_endpoints, venues RESTART IDENTITY CASCADE`,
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

function call(who: Account, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
  return app.request(path, {
    method,
    headers: { Cookie: who.cookie, "content-type": "application/json", ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

// A request whose headers (with Content-Length) arrive now and whose body arrives when `release` is called.
function held(who: Account, method: string, path: string, body: unknown) {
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
        method,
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

// Long enough for the headers to have been handled and the request to be waiting for its body.
const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

// An admin of v1 and a second admin who is removed while their body is in flight.
async function venueWithLeaver(): Promise<{ admin: Account; leaver: Account }> {
  const admin = await signUp();
  await createVenue(db, admin.id, { id: "v1", name: "v1" });
  const leaver = await signUp();
  await addMembership(db, leaver.id, "v1", "admin" as Role);
  return { admin, leaver };
}

async function writeHeldAcrossRemoval(method: string, path: string, body: unknown) {
  const { admin, leaver } = await venueWithLeaver();
  const request = held(leaver, method, `/v1/venues/v1${path}`, body);
  await settle();
  expect((await call(admin, "DELETE", `/v1/venues/v1/members/${leaver.id}`)).status).toBe(200);
  request.release();
  return { admin, response: await request.response };
}

describe("a write whose headers were sent before a removal and whose body arrives after it", () => {
  it("does not erase a guest", async () => {
    const { admin, leaver } = await venueWithLeaver();
    await db.insert(services).values({ venueId: "v1", name: "dinner", openStart: "00:00", openEnd: "23:59" });
    await db.insert(tables).values({ id: "a", venueId: "v1", name: "a", seats: 4 });
    const date = new Date(Date.now() + 5 * 86400e3).toISOString().slice(0, 10);
    const created = await call(
      admin,
      "POST",
      "/v1/venues/v1/reservations",
      { date, time: "20:00", partySize: 2, guest: { name: "Eva Prieto", contact: "eva@example.com" } },
      { "Idempotency-Key": crypto.randomUUID() },
    );
    expect(created.ok).toBe(true);
    const request = held(leaver, "POST", "/v1/venues/v1/erasure", { guestId: "eva@example.com" });
    await settle();
    expect((await call(admin, "DELETE", `/v1/venues/v1/members/${leaver.id}`)).status).toBe(200);
    request.release();
    expect([401, 404]).toContain((await request.response).status);
    const rows = await db.select().from(reservations).where(eq(reservations.venueId, "v1"));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.erased).toBe(false);
    expect(rows[0]?.guestName).toBe("Eva Prieto");
  });

  it("does not delete a table", async () => {
    const { admin, leaver } = await venueWithLeaver();
    await db.insert(tables).values({ id: "a", venueId: "v1", name: "a", seats: 4 });
    const request = held(leaver, "DELETE", "/v1/venues/v1/tables/a", {});
    await settle();
    expect((await call(admin, "DELETE", `/v1/venues/v1/members/${leaver.id}`)).status).toBe(200);
    request.release();
    expect([401, 404]).toContain((await request.response).status);
    expect(await db.select().from(tables).where(eq(tables.venueId, "v1"))).toHaveLength(1);
  });

  it("does not change the configuration", async () => {
    const { response } = await writeHeldAcrossRemoval("PUT", "/config", { overbookingCeiling: 7 });
    expect([401, 404]).toContain(response.status);
    const [venue] = await db.select().from(venues).where(eq(venues.id, "v1"));
    expect(venue?.overbookingCeiling).toBe(0);
  });

  it("does not register a webhook", async () => {
    const { response } = await writeHeldAcrossRemoval("POST", "/webhooks", { url: "https://example.com/h" });
    expect([401, 404]).toContain(response.status);
    expect(await db.select().from(webhookEndpoints).where(eq(webhookEndpoints.venueId, "v1"))).toHaveLength(0);
  });

  it("does not start a venue export", async () => {
    const { response } = await writeHeldAcrossRemoval("POST", "/export", {});
    // Before the fix the export streams; closing it keeps its snapshot from outliving the test.
    await response.body?.cancel();
    expect([401, 404]).toContain(response.status);
  });

  it("still lets a current admin write after a slow body", async () => {
    const { leaver } = await venueWithLeaver();
    const request = held(leaver, "PUT", "/v1/venues/v1/config", { overbookingCeiling: 7 });
    await settle();
    request.release();
    expect((await request.response).status).toBe(200);
    const [venue] = await db.select().from(venues).where(eq(venues.id, "v1"));
    expect(venue?.overbookingCeiling).toBe(7);
  });
});
