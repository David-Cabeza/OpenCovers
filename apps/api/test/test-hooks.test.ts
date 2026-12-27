// ADR-0054: what lets a test move the server's clock cannot exist or be switched on in the production image, and a
// contract case cannot lean on anything private to this server.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { migrateDb } from "../src/db/migrate";
import { startServer } from "./harness/server";

const API = resolve(import.meta.dirname, "..");
const PAST = "2001-02-03T04:05:06.000Z";
const clockFile = join(tmpdir(), `opencovers-clock-${randomUUID()}`);

const sources = (dir: string) =>
  readdirSync(join(API, dir), { recursive: true })
    .map(String)
    .filter((file) => file.endsWith(".ts"))
    .map((file) => ({ file: `${dir}/${file}`, text: readFileSync(join(API, dir, file), "utf8") }));

beforeAll(async () => {
  await migrateDb();
  writeFileSync(clockFile, PAST);
});

afterAll(() => rmSync(clockFile, { force: true }));

/** When the server says an account it just made was created: its own clock, in one request. */
async function createdAt(preload: boolean): Promise<number> {
  const server = await startServer(
    {
      ...process.env,
      NODE_ENV: "production",
      BETTER_AUTH_SECRET: randomUUID(),
      BLOCKLIST_KEY: Buffer.alloc(32, 1).toString("base64"),
      BLOCKING: "off",
      SIGNUP: "open",
      OPENCOVERS_TEST_CLOCK_FILE: clockFile,
    },
    { preload },
  );
  try {
    const res = await fetch(`${server.url}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: `${randomUUID()}@example.com`, password: randomUUID(), name: "Probe" }),
    });
    expect(res.status).toBe(200);
    return Date.parse(((await res.json()) as { user: { createdAt: string } }).user.createdAt);
  } finally {
    await server.stop();
  }
}

describe("test hooks stay out of production", () => {
  it("leaves apps/api/test out of the image's build context", () => {
    const rules = readFileSync(join(API, "../../.dockerignore"), "utf8").split("\n").map((line) => line.trim());
    expect(rules).toContain("apps/api/test");
    expect(rules.filter((rule) => rule.startsWith("!") && rule.includes("test"))).toEqual([]);
  });

  it("has no code in src/ that knows about them", () => {
    const naming = sources("src").filter(({ text }) => /OPENCOVERS_TEST_|from ["'](\.\.\/)+test\//.test(text));
    expect(naming.map(({ file }) => file)).toEqual([]);
  });

  it("starts, as the image does, on the real clock whatever the environment says", async () => {
    const before = Date.now();
    expect(await createdAt(false)).toBeGreaterThanOrEqual(before - 1000);
  });

  it("moves its clock only with the preload, which is in test/", async () => {
    expect(await createdAt(true)).toBe(Date.parse(PAST));
  });

  it("keeps the contract cases to the kit and the public API", () => {
    const allowed = /^(vitest|yaml|node:[a-z/_]+|\.\/[^/]+)$/;
    const imports = sources("test/contract").flatMap(({ file, text }) =>
      [...text.matchAll(/(?:from\s+|import\(\s*|^import\s+)["']([^"']+)["']/gm)].map((m) => ({ file, spec: m[1]! })),
    );
    expect(imports.filter(({ spec }) => !allowed.test(spec))).toEqual([]);
  });
});

describe("the kit and a server on another machine", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const loadKit = (url: string, allow = "") => {
    vi.stubEnv("OPENCOVERS_TEST_URL", url);
    vi.stubEnv("OPENCOVERS_TEST_ALLOW_REMOTE", allow);
    vi.resetModules();
    return import("./contract/kit");
  };

  it("refuses it as it loads, unless asked by name", async () => {
    for (const url of ["http://192.0.2.1:3000", "https://bookings.example.com", "http://127.0.0.1.example.com", "http://localhost.example.com"]) {
      await expect(loadKit(url), url).rejects.toThrow("OPENCOVERS_TEST_ALLOW_REMOTE=1");
    }
    await expect(loadKit("https://bookings.example.com", "1")).resolves.toBeDefined();
  });

  it("takes any address of this machine", async () => {
    const own = Object.values(networkInterfaces())
      .flatMap((addresses) => addresses ?? [])
      .map(({ address, family }) => (family === "IPv4" ? address : address.includes("%") ? "" : `[${address}]`))
      .filter(Boolean);
    for (const host of ["localhost", "127.0.0.1", "[::1]", ...own]) {
      await expect(loadKit(`http://${host}:3000`), host).resolves.toBeDefined();
    }
  });

  it("sends nothing when the address changes after it loaded", async () => {
    const kit = await loadKit("http://localhost:3000");
    const sent = vi.fn();
    vi.stubGlobal("fetch", sent);
    vi.stubEnv("OPENCOVERS_TEST_URL", "http://192.0.2.1:3000");
    await expect(kit.request("/v1/venues", { body: {} })).rejects.toThrow("not this machine");
    await expect(kit.newVenue({ services: [], tables: [] })).rejects.toThrow("not this machine");
    expect(sent).not.toHaveBeenCalled();
  });

  it("follows no redirect, so nothing reaches where it points", async () => {
    const servers: ReturnType<typeof createServer>[] = [];
    const listen = async (handler: RequestListener) => {
      const server = createServer(handler);
      servers.push(server);
      await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    };
    try {
      const reached: string[] = [];
      const elsewhere = await listen((req, res) => {
        reached.push(`${req.method} ${req.url}`);
        res.end("{}");
      });
      const kit = await loadKit(await listen((req, res) => res.writeHead(307, { location: elsewhere + req.url }).end()));
      const outcomes = await Promise.allSettled([
        kit.request("/v1/venues", { key: "a-key", body: {} }),
        kit.newVenue({ services: [], tables: [] }),
      ]);
      expect(reached).toEqual([]);
      expect(outcomes.map((outcome) => outcome.status)).toEqual(["rejected", "rejected"]);
    } finally {
      for (const server of servers) {
        server.closeAllConnections();
        server.close();
      }
    }
  });
});

describe("the days the kit counts from today", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // Each hour is one where 93 times 24 hours ends a day away from 93 days, because the clock changes in between.
  it.each([
    ["Europe/Madrid", "2026-12-25T23:30:00+01:00", "2026-12-25", "2027-03-28"],
    ["Europe/Madrid", "2027-03-27T23:30:00+01:00", "2027-03-27", "2027-06-28"],
    ["Europe/Madrid", "2027-10-31T00:30:00+02:00", "2027-10-31", "2028-02-01"],
    ["Pacific/Auckland", "2027-01-05T00:30:00+13:00", "2027-01-05", "2027-04-08"],
    ["Pacific/Auckland", "2027-09-25T23:30:00+12:00", "2027-09-25", "2027-12-27"],
  ])("are calendar days in %s at %s", async (timezone, now, today, in93Days) => {
    const { daysAhead } = await import("./contract/kit");
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
    expect([daysAhead(0, timezone), daysAhead(93, timezone)]).toEqual([today, in93Days]);
  });
});

describe("a server a test starts", () => {
  it("ends with a parent that is killed, and removes the clock file", async () => {
    const orphanClock = join(tmpdir(), `opencovers-clock-${randomUUID()}`);
    writeFileSync(orphanClock, "");
    const script = `import { startServer } from "./test/harness/server.ts";
      console.log((await startServer(process.env, { preload: false })).url);`;
    const parent = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
      cwd: API,
      env: { ...process.env, OPENCOVERS_TEST_CLOCK_FILE: orphanClock },
      stdio: ["ignore", "pipe", "inherit"],
    });
    try {
      const url = await new Promise<string>((started) => parent.stdout.once("data", (chunk) => started(String(chunk).trim())));
      parent.kill("SIGKILL");
      await expect.poll(() => fetch(url).then(() => "up", () => "gone"), { timeout: 5000 }).toBe("gone");
      expect(existsSync(orphanClock)).toBe(false);
    } finally {
      parent.kill("SIGKILL");
      rmSync(orphanClock, { force: true });
    }
  });
});
