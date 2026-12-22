import { appendFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, expect, vi } from "vitest";
import { clearLeftovers, closeInvariants, violations } from "./invariants";
import { UNWATCHED } from "./lock-order";
import { lockOrderProblems, watchLocks } from "./lock-observer";
import { blockResend, drainBlockedSends } from "./no-resend";
import { drainRetentionFailures } from "./retention-failures";

blockResend();

vi.mock("../src/lib/retention", async (original) =>
  (await import("./retention-failures")).recordingFailures(await original()),
);

// No transaction of the engine may take locks out of the order in test/lock-order.ts (test/lock-observer.ts says what
// is seen). LOCK_ORDER_REPORT=<file> writes the problems as JSON lines instead of failing, and LOCK_ORDER=off stops
// watching. UNWATCHED lists the files that are not watched, each with a reason. The hook that closes the observers is
// registered first, so it runs after the last check. Watching starts in beforeAll, once the file's path is known.
let stopWatching: () => Promise<void> = async () => {};
beforeAll(() => {
  const path = expect.getState().testPath ?? "";
  if (process.env.LOCK_ORDER !== "off" && !Object.keys(UNWATCHED).some((file) => path.endsWith(`/test/${file}`))) stopWatching = watchLocks();
});
afterAll(() => stopWatching());
const failOnLockOrder = () => {
  const found = lockOrderProblems();
  const report = process.env.LOCK_ORDER_REPORT;
  if (!report) return expect(found, "locks taken out of the engine's order (test/lock-order.ts)").toEqual([]);
  const { testPath, currentTestName } = expect.getState();
  for (const problem of found) appendFileSync(report, JSON.stringify({ file: testPath?.split("/test/").pop(), test: currentTestName, problem }) + "\n");
};
afterEach(failOnLockOrder);
afterAll(failOnLockOrder);

const failOnSwallowedSend = () =>
  expect(drainBlockedSends(), "requests to the mail provider; stub fetch in this test").toEqual([]);
afterEach(failOnSwallowedSend);
afterAll(failOnSwallowedSend);

const failOnSwallowedStep = () =>
  expect(
    drainRetentionFailures(),
    "retention steps that failed and were only logged; a test that breaks one on purpose reads them with drainRetentionFailures (test/retention-failures.ts)",
  ).toEqual([]);
afterEach(failOnSwallowedStep);
afterAll(failOnSwallowedStep);

// After every test the database must hold no state the engine's rules forbid (test/invariants.ts).
// INVARIANTS_REPORT=<file> writes the violations as JSON lines instead of failing; use it to list a file's findings.
// Rows an earlier file left in the database are recorded before the first test and not blamed on this file.
const reported = new Set<string>();
const fileOf = () => (expect.getState().testPath ?? "").split("/test/").pop() ?? "";
beforeAll(async () => {
  await clearLeftovers();
  await violations(fileOf(), reported, true);
});
afterEach(async () => {
  const file = fileOf();
  const found = await violations(file, reported);
  const report = process.env.INVARIANTS_REPORT;
  if (report) {
    for (const v of found) appendFileSync(report, JSON.stringify({ file, test: expect.getState().currentTestName, check: v.check, rows: v.rows }) + "\n");
    return;
  }
  expect(
    found,
    "state invariants broken after this test; add the file to EXCEPTIONS in test/invariants.ts only if the test seeds the state on purpose",
  ).toEqual([]);
});
afterAll(closeInvariants);
