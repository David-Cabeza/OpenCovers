// A route that needs credentials refuses an unknown caller with the body unread, and nothing reads one where no route takes
// it. The answers a client sees are in contract/nul-caller-first.test.ts.
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { auth } from "../src/lib/auth";
import { createVenue } from "../src/lib/venue";
import { answerOf, counted } from "./counted-body";

const KB = 1024;
let cookie: string;

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE idempotency_keys, membership_audit, invitations, account, session, verification, "user", venue_memberships, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
  const signedUp = await auth.api.signUpEmail({
    body: { name: "Staff", email: "staff@example.com", password: "password123" },
    asResponse: true,
  });
  cookie = signedUp.headers.get("set-cookie")!.split(";")[0]!;
  await createVenue(db, (await signedUp.json()).user.id, { id: "v1", name: "v1" });
});

const send = (method: string, path: string, body: BodyInit, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID(), ...headers },
    body,
    duplex: "half",
  } as RequestInit);

/** The answer to a body that says its size and never ends, and how much of it was read. */
async function hanging(method: string, path: string, headers: Record<string, string> = {}) {
  const size = path.startsWith("/v1/public/") ? 16 * KB : 200 * KB;
  const body = counted(16 * KB, { hangs: true });
  const answer = await answerOf(send(method, path, body.stream, { ...headers, "content-length": String(size) }));
  return { answer, read: body.read() };
}

const INVENTED = { apikey: "invented-0123456789abcdefghijklmnop" };
const FALSE_COOKIE = { cookie: "better-auth.session_token=invented.c2lnbmF0dXJl" };

describe("a write outside a venue that needs credentials", () => {
  it.each([
    ["POST", "/v1/venues", "401 unauthorized"],
    ["POST", "/v1/invitations/redeem", "401 unauthorized"],
    // It takes no key at all, so an invented one is refused as a key and not as a stranger (C38).
    ["POST", "/v1/account/transfer-creator", "403 forbidden"],
    ["POST", "/v1/auth/keys", "401 unauthorized"],
    ["DELETE", "/v1/auth/keys", "401 unauthorized"],
  ])("%s %s refuses an unknown caller with the body unread", async (method, path, withInventedKey) => {
    expect(await hanging(method, path)).toEqual({ answer: "401 unauthorized", read: 0 });
    expect(await hanging(method, path, FALSE_COOKIE)).toEqual({ answer: "401 unauthorized", read: 0 });
    expect(await hanging(method, path, INVENTED)).toEqual({ answer: withInventedKey, read: 0 });
  });

  it("does not take a session for a key", async () => {
    expect(await hanging("POST", "/v1/auth/keys", { cookie })).toEqual({ answer: "401 unauthorized", read: 0 });
  });
});

it.each([
  ["POST", "/v1/nothing-here", "404"],
  ["PUT", "/v1/venues", "404"],
  ["POST", "/v1/account", "404"],
  ["POST", "/v1/venues/", "404"],
  ["OPTIONS", "/v1/venues", "404"],
  ["PROPFIND", "/v1/venues", "404"],
  ["POST", "/v1/public/x/nothing/here", "404"],
  ["OPTIONS", "/v1/venues/v1/reservations", "401 unauthorized"],
  ["PROPFIND", "/v1/venues/v1/reservations", "401 unauthorized"],
  ["POST", "/v1/public/pk_AAAAAAAAAAAAAAAAAAAAAA/reservations", "404 venue_not_found"],
  ["POST", "/v1/public/pk_AAAAAAAAAAAAAAAAAAAAAA/waitlist", "404 venue_not_found"],
  ["POST", "/v1/public/pk_AAAAAAAAAAAAAAAAAAAAAA/self-service/resend", "404 venue_not_found"],
  // These two take no body.
  ["POST", "/v1/public/self-service/cancel", "404 self_service_link_invalid"],
  ["POST", "/v1/public/waitlist-entry/leave", "404 self_service_link_invalid"],
])("%s %s answers with the body unread", async (method, path, answer) => {
  expect(await hanging(method, path)).toEqual({ answer, read: 0 });
});
