// What a caller the engine does not know can make it read and hold (ADR-0011, amendment of 2026-12-26). A route that needs
// credentials asks for them before it opens the body, one that does not reads a small body, and nothing else reads any.
import { IncomingMessage } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { setImmediate as turn, setTimeout as sleep } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { serve } from "@hono/node-server";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { addKey } from "../src/lib/api-keys";
import { auth } from "../src/lib/auth";
import { createVenue } from "../src/lib/venue";
import { answerOf, counted } from "./counted-body";

const KB = 1024;
/** Far over every limit, and small enough for a test that reads it all to fail soon. */
const ENDLESS = KB * KB;
const WRITER = "writer-of-v1-0123456789abcdefghijkl";
const FOREIGN = "writer-of-v2-0123456789abcdefghijkl";
let cookie: string;
let bookingKey: string;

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
  const { user } = await signedUp.json();
  await createVenue(db, user.id, { id: "v1", name: "v1" });
  await createVenue(db, user.id, { id: "v2", name: "v2" });
  await addKey(db, WRITER, "writer", ["v1"], "write");
  await addKey(db, FOREIGN, "foreigner", ["v2"], "write");
  const admin = (method: string, path: string, body: unknown) => send(method, `/v1/venues/v1${path}`, JSON.stringify(body), { cookie });
  await admin("PUT", "/config", { enabled: true, noticeAddress: "casa@example.com" });
  await admin("POST", "/services", { name: "dinner", openStart: "19:00", openEnd: "23:00" });
  await admin("POST", "/tables", { id: "1", name: "T1", seats: 4 });
  const online = await admin("PUT", "/online-booking", { enabled: true, privacyNoticeUrl: "https://casa.example/privacy" });
  bookingKey = (await online.json()).bookingKey;
  expect(bookingKey).toMatch(/^pk_/);
});

const send = (method: string, path: string, body: BodyInit, headers: Record<string, string>) =>
  Promise.resolve(
    app.request(path, {
      method,
      headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID(), ...headers },
      body,
      duplex: "half",
    } as RequestInit),
  );

const RESERVATIONS = "/v1/venues/v1/reservations";
const UNKNOWN: [string, () => Record<string, string>][] = [
  ["no credentials", () => ({})],
  ["an invented key", () => ({ apikey: "invented-0123456789abcdefghijklmnop" })],
  ["an empty key", () => ({ apikey: "" })],
  ["a false cookie", () => ({ cookie: "better-auth.session_token=invented.c2lnbmF0dXJl" })],
  ["a real cookie with another signature", () => ({ cookie: `${cookie.split(".").slice(0, -1).join(".")}.c2lnbmF0dXJl` })],
];

describe.each(UNKNOWN)("a write with %s", (_name, credentials) => {
  it("is refused with nothing read of a body that does not say its size", async () => {
    const body = counted(ENDLESS);
    expect({ answer: await answerOf(send("POST", RESERVATIONS, body.stream, credentials())), read: body.read() }).toEqual({
      answer: "401 unauthorized",
      read: 0,
    });
  });

  it("is refused with nothing read of a body that says its size", async () => {
    const body = counted(256 * KB);
    const response = send("POST", RESERVATIONS, body.stream, { ...credentials(), "content-length": String(256 * KB) });
    expect({ answer: await answerOf(response), read: body.read() }).toEqual({ answer: "401 unauthorized", read: 0 });
  });

  it("is refused without waiting for a body that never ends", async () => {
    const body = counted(16 * KB, { hangs: true });
    const response = send("POST", RESERVATIONS, body.stream, { ...credentials(), "content-length": String(256 * KB) });
    expect({ answer: await answerOf(response), read: body.read() }).toEqual({ answer: "401 unauthorized", read: 0 });
  });
});

/** What a stranger's body may take on the routes that need more than 4 KB from anyone. A route added here needs a reason. */
const LARGER = new Map([
  // A guest's booking, change or waitlist entry, with their note.
  ["POST /v1/public/:bookingKey/reservations", 16],
  ["POST /v1/public/:bookingKey/waitlist", 16],
  ["POST /v1/public/:bookingKey/self-service/resend", 16],
  ["POST /v1/public/self-service/modify", 16],
]);
const METHODS = ["POST", "PUT", "PATCH", "DELETE", "OPTIONS", "PROPFIND"];

describe("every path of the program, with every method that can carry a body", () => {
  const served = app.routes.map(({ path }) => path).filter((path) => !path.includes("*"));
  const signIn = Object.values(auth.api).flatMap(({ path }: { path?: string }) => (path ? [`/api/auth${path}`] : []));
  const paths = [...new Set([...served, ...signIn, "/", "/nothing-here", "/v1/nothing-here", "/v1/venues/:id/nothing-here", "/api/auth", "/api/auth/nothing-here"])];

  it("finds the routes", () => {
    expect(served.length).toBeGreaterThan(80);
    expect(signIn).toContain("/api/auth/sign-up/email");
    for (const route of LARGER.keys()) expect(app.routes.map(({ method, path }) => `${method} ${path}`)).toContain(route);
  });

  const forged = { apikey: "invented-0123456789abcdefghijklmnop", cookie: "better-auth.session_token=invented.c2lnbmF0dXJl" };
  it.each(METHODS.flatMap((method) => [[method, "nothing", {}] as const, [method, "a false key and cookie", forged] as const]))(
    "%s with %s reads no more of a stranger's body than the route needs", async (method, _name, credentials) => {
    const over: string[] = [];
    const reads = new Map<string, number>();
    for (const path of paths) {
      const url = path.replace(":bookingKey", bookingKey).replace(/:\w+/g, "x");
      const max = (LARGER.get(`${method} ${path}`) ?? 4) * KB;
      const endless = counted(ENDLESS);
      const answer = await answerOf(send(method, url, endless.stream, credentials));
      // One more chunk of 1 KB tells it that the body is over the limit.
      if (endless.read() > max + KB || answer.startsWith("still")) over.push(`${method} ${path}: ${answer}, ${endless.read()} bytes`);
      const declared = counted(ENDLESS);
      await answerOf(send(method, url, declared.stream, { ...credentials, "content-length": String(max + 1) }));
      reads.set(`${method} ${path}`, endless.read());
      if (declared.read() > 0) over.push(`${method} ${path}, declared: ${declared.read()} bytes`);
    }
    expect(over).toEqual([]);
    for (const [route, max] of LARGER) if (route.startsWith(method)) expect(reads.get(route), route).toBe((max + 1) * KB);
  });
});

it.each([
  ["POST", "/nothing-here"],
  ["POST", "/v1/nothing-here"],
  ["POST", "/health"],
  ["PUT", "/v1/venues"],
  ["OPTIONS", "/v1/venues"],
  ["POST", "/api/auth"],
  ["POST", "/api/auth/nothing-here"],
  ["POST", "/api/auth//sign-in/email"],
  ["POST", "/api/auth/sign-in/email/"],
  ["PUT", "/api/auth/sign-in/email"],
  ["OPTIONS", "/api/auth/sign-in/email"],
])("%s %s has no route, and answers 404 with nothing read", async (method, path) => {
  const undeclared = counted(ENDLESS);
  expect(await answerOf(send(method, path, undeclared.stream, {}))).toBe("404");
  const declared = counted(KB, { hangs: true });
  expect(await answerOf(send(method, path, declared.stream, { "content-length": String(2 * KB) }))).toBe("404");
  expect([undeclared.read(), declared.read()]).toEqual([0, 0]);
});

it("asks for credentials on every write route of a venue, and on a path that names none", async () => {
  const routes = app.routes
    .filter(({ method, path }) => ["POST", "PUT", "PATCH", "DELETE"].includes(method) && path.startsWith("/v1/venues/:venueId/"))
    .map(({ method, path }) => [method, path.replace("/:venueId/", "/v1/").replace(/:\w+/g, "x")] as const);
  expect(routes.length).toBeGreaterThan(30);
  for (const [method, path] of [...routes, ["POST", "/v1/venues/v1/nothing-here"], ["PUT", "/v1/venues/v1"], ["POST", "/v1/venues/%00/tables"]] as const) {
    const body = counted(ENDLESS);
    const answer = await answerOf(send(method, path, body.stream, {}));
    expect({ answer, read: body.read() }, `${method} ${path}`).toEqual({ answer: "401 unauthorized", read: 0 });
  }
});

describe("the routes that read a stranger's body", () => {
  // The longest address and password an account takes, in letters of 3 bytes, and a long name.
  const longest = {
    email: `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(57)}.es`,
    password: "\u6f22".repeat(128),
    name: "\u6f22".repeat(100),
  };
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    send("POST", path, JSON.stringify(body), { origin: "http://localhost:3000", ...headers });

  it("take the longest sign-up and sign-in, with room for three more", async () => {
    expect(new Blob([JSON.stringify(longest)]).size * 3).toBeLessThan(4 * KB);
    const up = await post("/api/auth/sign-up/email", longest, { "x-invitation-token": "none" });
    expect((await up.json()).code).not.toBe("invalid_request");
    const { email, password } = longest;
    expect((await (await post("/api/auth/sign-in/email", { email, password, callbackURL: "/".repeat(500) })).json()).code).not.toBe("invalid_request");
  });

  it("do not reach Better Auth until the body has arrived", async () => {
    const handler = vi.spyOn(auth, "handler");
    const hanging = counted(KB, { hangs: true });
    expect(await answerOf(send("POST", "/api/auth/sign-in/email", hanging.stream, { "content-length": String(2 * KB) }))).toBe("still waiting for the body");
    expect(hanging.read()).toBe(KB);
    expect(handler).not.toHaveBeenCalled();
    handler.mockRestore();
  });

  it("take an invitation token, and no more than 1 KB", async () => {
    const token = `${crypto.randomUUID()}.${"x".repeat(43)}`;
    expect(await (await post("/v1/invitations/check", { token })).json()).toEqual({ valid: false });
    const over = counted(ENDLESS);
    expect(await answerOf(send("POST", "/v1/invitations/check", over.stream, {}))).toBe("400 invalid_request");
    expect(over.read()).toBeLessThanOrEqual(2 * KB);
  });

  it("take as much as before from someone signed in to Better Auth", async () => {
    const image = `https://example.com/${"p".repeat(100 * KB)}`;
    expect((await post("/api/auth/update-user", { image }, { cookie })).status).toBe(200);
    const streamed = new Blob([JSON.stringify({ image: null }), " ".repeat(100 * KB)]).stream();
    expect((await send("POST", "/api/auth/update-user", streamed, { cookie, origin: "http://localhost:3000" })).status).toBe(200);
    expect(await answerOf(post("/api/auth/update-user", { image }))).toBe("400 invalid_request");
  });
});

// Over a socket, a body the API has begun to read and then drops cuts the connection, and the sender may lose the answer.
const HEADS = { "says its size": "Content-Length: 262144\r\n\r\n", "does not say its size": "Transfer-Encoding: chunked\r\n\r\n40000\r\n" };
it.each(
  Object.entries(HEADS).flatMap(([name, head]) => [
    [`POST ${RESERVATIONS}`, name, "401", head] as const,
    ["POST /nothing-here", name, "404", head] as const,
    ["OPTIONS /v1/venues", name, "404", head] as const,
    ["PUT /v1/venues", name, "404", head] as const,
    ["POST /api/auth/nothing-here", name, "404", head] as const,
    ["PUT /api/auth/sign-in/email", name, "404", head] as const,
  ]),
)("%s, with a body that %s and stops one byte short, answers %s and closes cleanly", async (request, _name, status, head) => {
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1", overrideGlobalObjects: false });
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  const ends = await Promise.all(
    Array.from({ length: 10 }, () =>
      new Promise<string>((resolve) => {
        let answered = "no answer";
        const socket = connect(port, "127.0.0.1", () => {
          socket.write(`${request} HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n${head}`);
          socket.write(new Uint8Array(256 * KB - 1).fill(32));
        });
        socket.on("data", (data) => (answered = data.toString().slice(9, 12)));
        socket.on("error", (error: NodeJS.ErrnoException) => resolve(`${answered}, ${error.code}`));
        socket.on("close", () => resolve(`${answered}, closed`));
        setTimeout(() => socket.destroy(), 5_000).unref();
      }),
    ),
  );
  server.close();
  expect(ends).toEqual(Array(10).fill(`${status}, closed`));
});

setFlagsFromString("--expose-gc");
const collect = runInNewContext("gc") as () => void;
async function memory() {
  await sleep(100);
  for (let i = 0; i < 4; i += 1) collect();
  const { heapUsed, external } = process.memoryUsage();
  return heapUsed + external;
}

it.each([
  ["a sign-in", "/api/auth/sign-in/email", 4 * KB, () => ({})],
  ["a guest's change", "/v1/public/self-service/modify", 16 * KB, () => ({})],
  ["a guest's booking", () => `/v1/public/${bookingKey}/reservations`, 16 * KB, () => ({ "Idempotency-Key": crypto.randomUUID() })],
  ["a booking by a known key", RESERVATIONS, 16 * KB, () => ({ apikey: WRITER })],
])("the body of %s that arrives byte by byte is not kept piece by piece", async (_name, path, size, headers) => {
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1", overrideGlobalObjects: false });
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  let pieces = 0;
  const { push } = IncomingMessage.prototype;
  IncomingMessage.prototype.push = function (...args) {
    pieces += 1;
    return push.apply(this, args);
  };
  const target = typeof path === "string" ? path : path();
  await (await send("POST", target, "{}", headers())).text(); // So that what the first request loads is not counted.
  const sockets = await Promise.all(
    Array.from({ length: 5 }, async () => {
      const socket = connect(port, "127.0.0.1").setNoDelay(true);
      await new Promise((resolve) => socket.once("connect", resolve));
      const lines = Object.entries({ Host: "x", "Content-Type": "application/json", "Content-Length": size, ...headers() });
      socket.write(`POST ${target} HTTP/1.1\r\n${lines.map(([name, value]) => `${name}: ${value}\r\n`).join("")}\r\n`);
      return socket;
    }),
  );
  const answers = vi.fn();
  for (const socket of sockets) socket.on("data", answers);
  await sleep(300);
  const before = await memory();
  for (let sent = 0; sent < size - 1; sent += 1) {
    for (const socket of sockets) socket.write(" ");
    await turn();
  }
  IncomingMessage.prototype.push = push;
  const held = ((await memory()) - before) / sockets.length;
  for (const socket of sockets) socket.destroy();
  server.close();
  expect(answers).not.toHaveBeenCalled();
  expect(pieces / sockets.length).toBeGreaterThan(size / 2);
  // About 35 to 90 KB, most of it the connection's. Kept piece by piece, it is far over this limit.
  expect(held).toBeLessThan(200 * KB);
});

describe("what stays as it was", () => {
  const booking = JSON.stringify({ partySize: 0 });

  it("300 refused writes from an address do not hold back the staff behind the same address", async () => {
    for (let i = 0; i < 300; i += 1) {
      const res = await send("POST", RESERVATIONS, "{}", { "x-forwarded-for": "203.0.113.7" });
      expect(res.status).toBe(401);
    }
    const res = await send("PUT", "/v1/venues/v1/config", JSON.stringify({ overbookingCeiling: 3 }), {
      cookie,
      "x-forwarded-for": "203.0.113.7",
    });
    expect({ status: res.status, ceiling: (await res.json()).overbookingCeiling }).toEqual({ status: 200, ceiling: 3 });
  });

  it("a good key of another venue finds no venue", async () => {
    expect(await answerOf(send("POST", RESERVATIONS, booking, { apikey: FOREIGN }))).toBe("404 venue_not_found");
  });

  it("an unknown query parameter is refused before the caller is", async () => {
    const body = counted(ENDLESS);
    const res = await send("POST", `${RESERVATIONS}?other=1`, body.stream, {});
    expect({ status: res.status, fields: (await res.json()).details.fields, read: body.read() }).toEqual({
      status: 400,
      fields: [{ path: "other", problem: "unknown" }],
      read: 0,
    });
  });

  it("a body that says it is over 256 KB is refused unread, whoever sends it", async () => {
    for (const headers of [{}, { apikey: WRITER }]) {
      const body = counted(ENDLESS);
      const answer = await answerOf(send("POST", RESERVATIONS, body.stream, { ...headers, "content-length": String(256 * KB + 1) }));
      expect({ answer, read: body.read() }).toEqual({ answer: "400 invalid_request", read: 0 });
    }
  });

  it("a known caller's body with no size is read up to 256 KB and no further", async () => {
    const over = counted(ENDLESS);
    expect(await answerOf(send("POST", RESERVATIONS, over.stream, { apikey: WRITER }))).toBe("400 invalid_request");
    expect(over.read()).toBe(257 * KB);

    const json = new Blob([JSON.stringify({ overbookingCeiling: 5 }), " ".repeat(200 * KB)]).stream();
    const res = await send("PUT", "/v1/venues/v1/config", json, { cookie });
    expect({ status: res.status, ceiling: (await res.json()).overbookingCeiling }).toEqual({ status: 200, ceiling: 5 });
  });
});
