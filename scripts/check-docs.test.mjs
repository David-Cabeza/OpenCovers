// Tests for the conformance-to-test check in scripts/check-docs.mjs. Run with `pnpm test:scripts`.
import test from "node:test";
import assert from "node:assert/strict";
import { checkConformanceTests, duplicates } from "./check-docs.mjs";

const files = new Set(["apps/api/test/a.test.ts"]);
const lookup = { fileExists: (f) => files.has(f), hasBaseName: (n) => n === "a.test.ts" };
const row = (id, status, note) => `| ${id} Name | **${status}** | ${note} |`;

test("a PASS case naming an existing path or bare file name passes", () => {
  const text = [row("C1", "PASS", "Test `apps/api/test/a.test.ts`."), row("C2", "PASS", "Covered by (`a.test.ts`).")].join("\n");
  assert.deepEqual(checkConformanceTests(text, lookup), []);
});

test("a PASS case naming a missing file fails", () => {
  assert.deepEqual(checkConformanceTests(row("C1", "PASS", "`apps/api/test/gone.test.ts`"), lookup), [
    "C1 names apps/api/test/gone.test.ts, which does not exist",
  ]);
  assert.deepEqual(checkConformanceTests(row("C3", "PASS", "`gone.test.ts`"), lookup), ["C3 names gone.test.ts, which does not exist"]);
});

test("a PASS case naming no test fails", () => {
  assert.deepEqual(checkConformanceTests(row("C4", "PASS", "Tests cover."), lookup), ["C4 is PASS but names no test file"]);
});

test("cases that are not PASS are not checked", () => {
  assert.deepEqual(checkConformanceTests(row("C5", "PARTIAL", "nothing") + "\n" + row("C6", "GAP", "nothing"), lookup), []);
});

test("duplicates lists each repeated id once", () => {
  assert.deepEqual(duplicates(["C1", "C2", "C1", "C1", "C3"]), ["C1"]);
  assert.deepEqual(duplicates(["0001", "0002"]), []);
});
