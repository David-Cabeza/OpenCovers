// What the API takes of an address, a Host header, the cookies and a body, and what it logs of an error.
import { connect, type AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serve } from "@hono/node-server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { demoSettings } from "../src/demo/settings";
import { auth, createAuth } from "../src/lib/auth";
import { loggable } from "../src/lib/loggable";

const NAME = "Quintanilla";
const EMAIL = "ximena.quintanilla@example.com";
const SEARCH = `/v1/venues/v1/guests?name=Ximena+${NAME}&contact=${EMAIL}`;
const INVALID = { code: "invalid_request", message: "invalid_request", retryable: false };

const logged: unknown[][] = [];
/** Everything logged, with the properties of the errors in it, as `console` prints them. */
const log = async () => (await import("node:util")).inspect(logged, { depth: 10, maxStringLength: null, maxArrayLength: null });

let server: Server;

/** One raw request, so the test chooses the Host header. Returns the status and the body. */
function raw(host: string, target: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    let answer = "";
    const socket = connect((server.address() as AddressInfo).port, "127.0.0.1");
    socket.on("data", (chunk) => (answer += chunk));
    socket.on("error", reject);
    socket.on("end", () => resolve({ status: Number(answer.split(" ")[1]), body: answer.split("\r\n\r\n")[1] ?? "" }));
    socket.write(`GET ${target} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
  });
}

beforeAll(async () => {
  await migrateDb();
  await new Promise<void>((ready) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => ready()) as Server;
  });
});
afterAll(() => new Promise((done) => server.close(done)));

beforeEach(() => {
  logged.length = 0;
  for (const level of ["error", "warn", "log", "info"] as const) {
    vi.spyOn(console, level).mockImplementation((...line) => void logged.push(line));
  }
});
afterEach(() => vi.restoreAllMocks());

describe("percent escapes that are not UTF-8", () => {
  /** An address of `length` characters, `http://localhost` included, that carries them. */
  const address = (path: string, length: number) => `http://localhost${path}`.padEnd(length, "%FF");

  it.each(["/api/auth/error?", "/api/auth/ok?", "/v1/public/pk_AAAAAAAAAAAAAAAAAAAAAA/days?", "/r?", "/health?", "/v1/venues/"])(
    "are refused in an address over 1,024 characters: %s",
    async (path) => {
      const res = await app.request(address(path, 1025));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(INVALID);
    },
  );

  it("are served in an address of 1,024, and a longer one without them is served too", async () => {
    expect((await app.request(address("/health?", 1024))).status).toBe(200);
    expect((await app.request(`/health?utm_campaign=${"promoci%C3%B3n".repeat(100)}`)).status).toBe(200);
  });

  it("leave a cookie unread, and the session beside it is read", async () => {
    const signUp = await app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: `${crypto.randomUUID()}@example.com`, password: "a long password", name: "Eva" }),
    });
    const session = signUp.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const cookie = `theirs=%FF; ${session}; other=50%`;

    const decode = vi.spyOn(globalThis, "decodeURIComponent");
    const res = await app.request("/api/auth/get-session", { headers: { cookie } });
    expect((await res.json()).user.name).toBe("Eva");
    expect((await app.request("/v1/venues", { headers: { cookie } })).status).toBe(200);
    expect(decode).not.toHaveBeenCalledWith("%FF");
    expect(decode).not.toHaveBeenCalledWith("50%");
  });
});

describe("a body with a declared length", () => {
  /** A request that tells whether anyone asked for its body. */
  function watched(path: string, length: number) {
    const request = new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": String(length) },
      body: " ".repeat(length),
    });
    const body = vi.fn(() => null);
    Object.defineProperty(request, "body", { get: body });
    return { request, body };
  }

  it.each([
    ["/v1/nothing-here", 1024, 404],
    ["/v1/public/a/b/c", 1024, 404],
    ["/v1/venues", 257 * 1024, 400],
  ])("is opened only by a route that reads it: %s with %i bytes answers %i", async (path, length, status) => {
    const { request, body } = watched(path, length);
    expect((await app.fetch(request)).status).toBe(status);
    expect(body).not.toHaveBeenCalled();
  });
});

describe("a Host header that names no host", () => {
  it.each(["a.1", "xn--a", "1.2.3.999"])("%s answers 400 on every route", async (host) => {
    for (const target of ["/health", "/api/auth/get-session", "/v1/public/x", SEARCH]) {
      const { status, body } = await raw(host, target);
      expect(status, target).toBe(400);
      expect(JSON.parse(body), target).toEqual(INVALID);
    }
    expect(logged).toEqual([]);
  });

  it("a good one is served", async () => {
    expect((await raw("app.example.com", "/health")).status).toBe(200);
  });
});

describe("what is logged of an error", () => {
  /** Sends the start of a request and closes the connection once `ready` says so. */
  async function unfinished(start: string, ready: Promise<unknown>) {
    const socket = connect((server.address() as AddressInfo).port, "127.0.0.1");
    socket.write(start);
    await ready;
    await new Promise((closed) => socket.on("close", closed).destroy());
  }

  it("a request that its client does not finish: nothing", async () => {
    const answered = new Promise<number>((resolve) => {
      server.once("request", (_req, res) => res.once("close", () => setTimeout(resolve, 50)));
    });
    const arrived = new Promise((resolve) => server.once("request", resolve));
    await unfinished("POST /v1/x HTTP/1.1\r\nHost: localhost\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n", arrived);
    await answered;
    expect(logged).toEqual([]);
  });

  it("a failure of the API while its client leaves: the failure", async () => {
    let asked = () => {};
    const query = new Promise<void>((resolve) => (asked = resolve));
    vi.spyOn(db.$client, "query").mockImplementation((async () => {
      asked();
      await new Promise((resolve) => setTimeout(resolve, 100));
      throw new Error("the database is gone");
    }) as never);
    await unfinished("GET /v1/public/pk_AAAAAAAAAAAAAAAAAAAAAA HTTP/1.1\r\nHost: localhost\r\n\r\n", query);
    await vi.waitFor(async () => expect(await log()).toContain("the database is gone"));
  });

  it("an address that does not parse: the reason, without its query", async () => {
    const errors = [() => new Request(`http://a.1${SEARCH}`), () => new URL(`http://a.1${SEARCH}`)].map((run) => {
      try {
        return run();
      } catch (error) {
        return error;
      }
    });
    logged.push(errors.map(loggable));
    expect(await log()).toContain("Invalid URL");
    expect(await log()).not.toMatch(/quintanilla/i);
  });

  it("an address or an Origin that Better Auth refuses: the reason, without the value", async () => {
    const strict = createAuth(demoSettings(), { disableOriginCheck: false });
    const link = `http://localhost:3000/api/auth/verify-email?token=x&callbackURL=${encodeURIComponent(`https://other.example/?m=${EMAIL}`)}`;
    expect((await strict.handler(new Request(link))).status).toBe(403);
    const origin = await strict.handler(
      new Request("http://localhost:3000/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: `https://${NAME}.example`, cookie: "a=1" },
        body: JSON.stringify({ email: EMAIL, password: "a long password" }),
      }),
    );
    expect(origin.status).toBe(403);
    expect(await log()).toContain("Invalid callbackURL");
    expect(await log()).toContain("Invalid origin");
    expect(await log()).not.toMatch(/quintanilla/i);
  });

  it("a database that does not answer: the reason, without the values of the query", async () => {
    const token = "session-token-of-the-test";
    const signed = await (await auth.$context).createAuthCookie("session_token");
    const { makeSignature } = await import("better-auth/crypto");
    const cookie = `${signed.name}=${encodeURIComponent(`${token}.${await makeSignature(token, (await auth.$context).secret)}`)}`;
    vi.spyOn(db.$client, "query").mockRejectedValue(new Error("the database is gone") as never);

    const signIn = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: EMAIL, password: "a long password" }),
    });
    expect(signIn.status).toBe(500);
    expect(await signIn.text()).toBe("Internal Server Error");
    expect((await app.request("/api/auth/get-session", { headers: { cookie } })).status).toBe(500);

    expect(await log()).toContain("the database is gone");
    expect(await log()).not.toMatch(/quintanilla/i);
    expect(await log()).not.toContain(token);
  });
});
