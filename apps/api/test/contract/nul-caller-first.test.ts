// C61: a NUL in the body is looked for once the engine knows who is calling, where a route needs credentials, and not at
// all where a route takes no body.
import { beforeAll, describe, expect, it } from "vitest";
import { asStaff, needsAdminKey, newVenue, request, type Reply, type Venue } from "./kit";

const NUL = "a\u0000b";
const withNul = { name: NUL, token: NUL, userId: NUL, key: NUL };
const INVENTED = "invented-0123456789abcdefghijklmnop";
const answerOf = ({ status, body }: Reply) => (body?.code ? `${status} ${body.code}` : String(status));
let venue: Venue;

beforeAll(async () => {
  venue = await newVenue({ services: [], tables: [] });
});

describe("a write outside a venue that needs credentials", () => {
  const writes = [
    ["POST", "/v1/venues", "401 unauthorized"],
    ["POST", "/v1/invitations/redeem", "401 unauthorized"],
    // It takes no key at all, so an invented one is refused as a key and not as a stranger (C38).
    ["POST", "/v1/account/transfer-creator", "403 forbidden"],
    ["POST", "/v1/auth/keys", "401 unauthorized"],
    ["DELETE", "/v1/auth/keys", "401 unauthorized"],
  ] as const;

  it.each(writes)("%s %s refuses an unknown caller before the NUL", async (method, path, withInventedKey) => {
    const headers = { cookie: "better-auth.session_token=invented.c2lnbmF0dXJl" };
    expect(answerOf(await request(path, { method, body: withNul }))).toBe("401 unauthorized");
    expect(answerOf(await request(path, { method, body: withNul, headers }))).toBe("401 unauthorized");
    expect(answerOf(await request(path, { method, body: withNul, key: INVENTED }))).toBe(withInventedKey);
  });

  it("refuses the NUL of a session", async () => {
    for (const path of ["/v1/venues", "/v1/invitations/redeem", "/v1/account/transfer-creator"]) {
      expect(answerOf(await asStaff(path, { body: withNul })), path).toBe("400 invalid_request");
    }
  });

  it("refuses the NUL of the instance's key", needsAdminKey, async () => {
    for (const method of ["POST", "DELETE"]) {
      const key = process.env.OPENCOVERS_TEST_ADMIN_KEY;
      expect(answerOf(await request("/v1/auth/keys", { method, body: withNul, key })), method).toBe("400 invalid_request");
    }
  });

  it("does not take the session's right away for a key sent beside it, nor a session for a key", async () => {
    const key = INVENTED;
    expect(answerOf(await asStaff("/v1/venues", { body: { name: "Second" }, key }))).toBe("201");
    expect(answerOf(await asStaff("/v1/invitations/redeem", { body: { token: "x" }, key }))).toBe("400 invalid_invitation");
    expect(answerOf(await asStaff("/v1/account/transfer-creator", { body: { userId: "x" }, key }))).toBe("403 forbidden");
    expect(answerOf(await asStaff("/v1/auth/keys", { body: withNul }))).toBe("401 unauthorized");
  });
});

it("asks a caller of a venue for the right to write first", async () => {
  const path = `/v1/venues/${venue.id}/reservations`;
  const send = (key?: string) => request(path, { body: withNul, key });
  expect(answerOf(await send())).toBe("401 unauthorized");
  expect(answerOf(await send(INVENTED))).toBe("401 unauthorized");
  expect(answerOf(await send(venue.read))).toBe("403 forbidden");
  expect(answerOf(await send(venue.write))).toBe("400 invalid_request");
});

it.each([
  ["POST", "/v1/nothing-here", "404"],
  ["PUT", "/v1/venues", "404"],
  ["POST", "/v1/account", "404"],
  ["POST", "/v1/venues/", "404"],
  ["POST", "/v1/public/x/nothing/here", "404"],
  ["POST", "/v1/public/pk_AAAAAAAAAAAAAAAAAAAAAA/reservations", "404 venue_not_found"],
  ["POST", "/v1/public/pk_AAAAAAAAAAAAAAAAAAAAAA/waitlist", "404 venue_not_found"],
  ["POST", "/v1/public/pk_AAAAAAAAAAAAAAAAAAAAAA/self-service/resend", "404 venue_not_found"],
  // These two take no body.
  ["POST", "/v1/public/self-service/cancel", "404 self_service_link_invalid"],
  ["POST", "/v1/public/waitlist-entry/leave", "404 self_service_link_invalid"],
])("%s %s names nothing, with a NUL or without", async (method, path, answer) => {
  expect(answerOf(await request(path, { method, body: withNul }))).toBe(answer);
  expect(answerOf(await request(path, { method, body: {} }))).toBe(answer);
});
