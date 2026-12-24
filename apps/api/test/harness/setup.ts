// For the files of test/contract: starts the server they judge and hands them its address (test/contract/kit.ts).
// Runs after test/setup.ts, so its after hooks run first: what the server's guards saw is checked there. A run against
// OPENCOVERS_TEST_URL (vitest.contract.config.ts) does not load this file.
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect } from "vitest";
import { reportLockProblems } from "../lock-observer";
import { UNWATCHED } from "../lock-order";
import { reportBlockedSends } from "../no-resend";
import { startServer, type Server } from "./server";

// Set here, not in beforeAll: a case decides at collection time whether to skip itself for want of a clock.
const clockFile = join(tmpdir(), `opencovers-clock-${randomUUID()}`);
process.env.OPENCOVERS_TEST_CLOCK_FILE = clockFile;
process.env.OPENCOVERS_TEST_ADMIN_KEY = `harness-admin-${randomUUID()}`;
delete process.env.OPENCOVERS_TEST_URL;
delete process.env.OPENCOVERS_TEST_EMAIL;
delete process.env.OPENCOVERS_TEST_PASSWORD;

let server: Server | undefined;

beforeAll(async () => {
  const path = expect.getState().testPath ?? "";
  if (!path.includes("/test/contract/")) return;
  writeFileSync(clockFile, "");
  const { migrateDb } = await import("../../src/db/migrate");
  const { addKey } = await import("../../src/lib/api-keys");
  const { db } = await import("../../src/db/client");
  await migrateDb();
  // The one row written behind the API's back: the instance's first key, which no route can make without another.
  await addKey(db, process.env.OPENCOVERS_TEST_ADMIN_KEY!, "harness", ["*"], "admin");
  const unwatched = Object.keys(UNWATCHED).some((file) => path.endsWith(`/test/${file}`));
  server = await startServer({ ...process.env, SIGNUP: "open", ...(unwatched ? { LOCK_ORDER: "off" } : {}) });
  process.env.OPENCOVERS_TEST_URL = server.url;
});

async function collect() {
  if (!server) return;
  const { locks, sends } = await server.drain();
  reportLockProblems(locks);
  reportBlockedSends(sends);
}

afterEach(collect);

afterAll(async () => {
  try {
    await collect();
  } finally {
    await server?.stop();
    server = undefined;
    delete process.env.OPENCOVERS_TEST_URL;
    rmSync(clockFile, { force: true });
  }
});
