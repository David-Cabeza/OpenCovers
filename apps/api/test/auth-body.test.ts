// What the routes under /api/auth read of a body, with the OAuth routes on. The answers a client sees with them off are
// in contract/auth-body-type.test.ts.
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.MCP_REMOTE = "experimental";
  process.env.BETTER_AUTH_SECRET = "auth-body-test-secret-0123456789";
});

import app from "../src/app";
import { migrateDb } from "../src/db/migrate";
import { auth } from "../src/lib/auth";
import { OAUTH_FORM_PATHS } from "../src/lib/auth-body";

const FORM = "application/x-www-form-urlencoded";
const REFUSED = { code: "unsupported_media_type", message: "unsupported_media_type", retryable: false };
const TOO_LARGE = { code: "invalid_request", message: "invalid_request", retryable: false };

beforeAll(async () => {
  await migrateDb();
});

/** Sends a request whose body tells whether anyone read it. */
async function send(path: string, headers: Record<string, string>, body = "a=b", method = "POST") {
  const pull = vi.fn((controller: ReadableStreamDefaultController) => {
    controller.enqueue(new TextEncoder().encode(body));
    controller.close();
  });
  // Without a queue, the stream is pulled only when someone reads it.
  const stream = new ReadableStream({ pull }, { highWaterMark: 0 });
  const request = new Request(`http://localhost:3000${path}`, { method, headers, body: stream, duplex: "half" } as RequestInit);
  const res = await app.fetch(request);
  return { status: res.status, body: await res.json().catch(() => null), read: pull.mock.calls.length > 0 };
}

const declared = (type: string, length = 3) => ({ "content-type": type, "content-length": String(length) });

/** Path and accepted types of every route that Better Auth and its plugins serve. */
const closed = new Set((auth.options as { disabledPaths?: string[] }).disabledPaths);
const routes = Object.values(auth.api as unknown as Record<string, { path?: string; options?: any }>)
  .filter(({ path, options }) => path && options && !options.metadata?.SERVER_ONLY && !closed.has(path))
  .map(({ path, options }) => ({
    path: `/api/auth${path}`,
    writes: [options.method].flat().includes("POST"),
    types: (options.metadata?.allowedMediaTypes ?? ["application/json"]) as string[],
  }));
const writes = routes.filter((route) => route.writes);

describe("the routes that take a form", () => {
  it("are the ones the OAuth plugin serves, and three that take JSON here", () => {
    expect(writes.filter(({ types }) => types.includes(FORM)).map(({ path }) => path).sort()).toEqual(
      [...OAUTH_FORM_PATHS, "/api/auth/callback/:id", "/api/auth/sign-in/email", "/api/auth/sign-up/email"].sort(),
    );
  });

  it.each(OAUTH_FORM_PATHS)("%s reads one of up to 8 KB, and no larger one", async (path) => {
    const small = await send(path, declared(FORM));
    expect(small.read).toBe(true);
    expect(small.status).not.toBe(415);
    expect(await send(path, declared(FORM, 8 * 1024 + 1))).toEqual({ status: 400, body: TOO_LARGE, read: false });
  });

  it.each(["; charset=UTF-8", ' ; charset="utf-8"', ";", ";charset=utf-8;"])("take it with ordinary parameters: %s", async (parameters) => {
    expect((await send("/api/auth/oauth2/token", declared(FORM + parameters))).read).toBe(true);
  });

  it("take JSON too, for the end of a session", async () => {
    expect((await send("/api/auth/oauth2/end-session", declared("application/json"), "{}")).read).toBe(true);
  });

  it("read 8 KB from anyone, where a JSON route reads 4 KB", async () => {
    const answer = async (path: string, type: string, size: number) =>
      (await send(path, declared(type, size), "b".repeat(size))).body?.code ?? "taken";
    for (const path of OAUTH_FORM_PATHS) expect(await answer(path, FORM, 8 * 1024), path).not.toBe("invalid_request");
    expect(await send("/api/auth/oauth2/consent", declared("application/json", 4 * 1024 + 1))).toEqual({ status: 400, body: TOO_LARGE, read: false });
  });

  it("counts a form that does not declare its length", async () => {
    const chunked = { "content-type": FORM, "transfer-encoding": "chunked" };
    const res = await send("/api/auth/oauth2/token", chunked, `a=${"b".repeat(8 * 1024)}`);
    expect({ status: res.status, body: res.body }).toEqual({ status: 400, body: TOO_LARGE });
  });
});

describe("a type the route does not take is refused unread", () => {
  it.each(writes.map(({ path }) => path.replace(":id", "google")))("%s", async (path) => {
    const takesForm = OAUTH_FORM_PATHS.includes(path);
    const refused = ["multipart/form-data; boundary=x", "text/plain", "application/octet-stream", ...(takesForm ? [] : [FORM])];
    for (const type of refused) {
      expect(await send(path, declared(type)), type).toEqual({ status: 415, body: REFUSED, read: false });
    }
    expect(await send(path, { "content-length": "3" }), "no type").toEqual({ status: 415, body: REFUSED, read: false });
    expect(await send(path, { "transfer-encoding": "chunked" }), "no type or length").toEqual({ status: 415, body: REFUSED, read: false });
  });

  const JSON_TYPE = "application/json";
  const MULTIPART = "multipart/form-data; boundary=x";
  const NOT_ONE_TYPE = [
    ...[FORM, JSON_TYPE].flatMap((taken) =>
      [MULTIPART, "text/plain", taken === FORM ? JSON_TYPE : FORM, taken].flatMap((other) => [
        `${taken}, ${other}`,
        `${taken};q=1, ${other}`,
        `${taken};q=1,${other}`,
        `${taken};charset="utf-8", ${other}`,
        `${other}, ${taken}`,
        `${other};q=1, ${taken}`,
      ]),
    ),
    ...[FORM, JSON_TYPE].flatMap((taken) => [
      `${taken}; x="a, ${MULTIPART}"`,
      `${taken}; x="a`,
      `${taken}; x=${MULTIPART}`,
      `${taken};x`,
      `${taken} ${MULTIPART}`,
      `${taken},`,
      `,${taken}`,
      `${taken}\u00a0`,
    ]),
    ";",
    "",
    "json",
  ];

  it.each([...OAUTH_FORM_PATHS, "/api/auth/sign-in/email", "/api/auth/oauth2/consent"])("%s, when the header is not one type", async (path) => {
    for (const type of NOT_ONE_TYPE) {
      expect(await send(path, declared(type)), type).toEqual({ status: 415, body: REFUSED, read: false });
    }
  });

  it.each(["PUT", "PATCH", "DELETE", "OPTIONS"])("whatever the method: %s", async (method) => {
    expect(await send("/api/auth/sign-in/email", declared(FORM), "a=b", method)).toEqual({ status: 415, body: REFUSED, read: false });
  });

  it.each(["/api/auth/oauth2/token/", "/api/auth//oauth2/token", "/api/auth/oauth2/Token", "/api/auth/oauth2/other"])(
    "%s is no route that takes a form",
    async (path) => {
      expect(await send(path, declared(FORM))).toEqual({ status: 415, body: REFUSED, read: false });
    },
  );
});

describe("a route outside /api/auth", () => {
  it("never parses a form", async () => {
    const formData = vi.spyOn(Request.prototype, "formData");
    for (const path of ["/v1/venues", "/v1/public/a/reservations", "/api/demo/magic-link-challenge"]) {
      for (const type of [FORM, "multipart/form-data; boundary=x"]) expect((await send(path, declared(type))).status, path).toBeGreaterThanOrEqual(400);
    }
    expect(formData).not.toHaveBeenCalled();
    formData.mockRestore();
  });
});
