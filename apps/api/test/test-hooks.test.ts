// ADR-0054: what lets a test move the server's clock cannot exist or be switched on in the production image, and a
// contract case cannot lean on anything private to this server.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
    const allowed = /^(vitest|node:[a-z/_]+|\.\/[^/]+)$/;
    const imports = sources("test/contract").flatMap(({ file, text }) =>
      [...text.matchAll(/(?:from\s+|import\(\s*|^import\s+)["']([^"']+)["']/gm)].map((m) => ({ file, spec: m[1]! })),
    );
    expect(imports.filter(({ spec }) => !allowed.test(spec))).toEqual([]);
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
