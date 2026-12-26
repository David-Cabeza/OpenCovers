// C156: a route under /api/auth takes JSON, and refuses a body of another type.
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../src/app";
import { migrateDb } from "../src/db/migrate";

let server: Server;

beforeAll(async () => {
  await migrateDb();
  await new Promise<void>((ready) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => ready()) as Server;
  });
});

afterAll(() => new Promise((closed) => server.close(closed)));

const REFUSED = { code: "unsupported_media_type", message: "unsupported_media_type", retryable: false };

function post(path: string, contentType: string | null, body?: BodyInit, headers: Record<string, string> = {}) {
  return fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth${path}`, {
    method: "POST",
    headers: { origin: "http://localhost:3000", ...(contentType === null ? {} : { "content-type": contentType }), ...headers },
    body,
  });
}

const account = () => ({ name: "Body type", email: `body-${randomUUID()}@example.com`, password: randomUUID() });

describe("a body that is not JSON", () => {
  const PATHS = ["/sign-in/email", "/sign-up/email", "/callback/google", "/sign-out", "/request-password-reset", "/nothing-here"];
  const TYPES = [
    "application/x-www-form-urlencoded",
    "Application/X-WWW-Form-Urlencoded; charset=utf-8",
    "multipart/form-data; boundary=x",
    "text/plain;charset=UTF-8",
    "application/octet-stream",
    "application/jsonx",
    "application/json;q=1, application/x-www-form-urlencoded",
    "application/x-www-form-urlencoded;q=1, application/json",
  ];
  it.each(PATHS.flatMap((path) => TYPES.map((type) => [path, type])))("%s refuses %s", async (path, type) => {
    const res = await post(path, type, "email=a%40example.com&password=password123");
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual(REFUSED);
  });

  it("is refused without a type too", async () => {
    // Bytes, because fetch names a type for a text.
    const res = await post("/sign-in/email", null, new TextEncoder().encode("{}"));
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual(REFUSED);
  });

  it("creates no account", async () => {
    const { name, email, password } = account();
    expect((await post("/sign-up/email", "application/x-www-form-urlencoded", new URLSearchParams({ name, email, password }))).status).toBe(415);
    const signIn = await post("/sign-in/email", "application/json", JSON.stringify({ email, password }));
    expect(signIn.status).toBe(401);
  });
});

describe("JSON, or no body", () => {
  it.each(["application/json", "Application/JSON; charset=utf-8"])("signs up, signs in and out with %s", async (type) => {
    const { name, email, password } = account();
    expect((await post("/sign-up/email", type, JSON.stringify({ name, email, password }))).status).toBe(200);
    const signIn = await post("/sign-in/email", type, JSON.stringify({ email, password }));
    expect(signIn.status).toBe(200);
    const cookie = signIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const signOut = await post("/sign-out", null, undefined, { cookie });
    expect(signOut.status).toBe(200);
    expect(await signOut.json()).toEqual({ success: true });
  });
});
