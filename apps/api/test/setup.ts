import { appendFileSync } from "node:fs";
import { afterAll, afterEach, expect } from "vitest";
import { closeInvariants, violations } from "./invariants";
import { blockResend, drainBlockedSends } from "./no-resend";

blockResend();

const failOnSwallowedSend = () =>
  expect(drainBlockedSends(), "requests to the mail provider; stub fetch in this test").toEqual([]);
afterEach(failOnSwallowedSend);
afterAll(failOnSwallowedSend);

// After every test the database must hold no state the engine's rules forbid (test/invariants.ts).
// INVARIANTS_REPORT=<file> writes the violations as JSON lines instead of failing; use it to list a file's findings.
const reported = new Set<string>();
afterEach(async () => {
  const { testPath } = expect.getState();
  const file = (testPath ?? "").split("/test/").pop() ?? "";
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
