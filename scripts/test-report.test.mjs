// Tests for scripts/test-report.mjs. Run with `pnpm test:scripts`.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { summarize } from "./test-report.mjs";

const script = resolve(dirname(fileURLToPath(import.meta.url)), "test-report.mjs");
const report = {
  startTime: 1000,
  numTotalTests: 5,
  testResults: [
    { name: "/r/apps/api/test/a.test.ts", startTime: 1000, endTime: 3000, assertionResults: [{}, {}] },
    { name: "/r/apps/api/test/b.test.ts", startTime: 3000, endTime: 13000, assertionResults: [{}, {}, {}] },
    { name: "/r/apps/api/test/c.test.ts", startTime: 13000, endTime: 13500, assertionResults: [] },
  ],
};

test("sorts files by duration, slowest first, and reports wall time", () => {
  const lines = summarize(report, 2, "/r").split("\n");
  assert.match(lines[0], /3 files, 5 tests, wall time 12\.5s, sum of file times 12\.5s/);
  assert.equal(lines[1], "Slowest 2 test files:");
  assert.match(lines[2], /10\.0s\s+80%\s+apps\/api\/test\/b\.test\.ts \(3 tests\)/);
  assert.match(lines[3], /2\.0s\s+16%\s+apps\/api\/test\/a\.test\.ts/);
  assert.equal(lines.length, 4);
});

test("an empty report does not throw", () => {
  assert.match(summarize({}), /0 files, 0 tests, wall time 0\.0s/);
});

test("the CLI prints and appends to the step summary", () => {
  const dir = mkdtempSync(join(tmpdir(), "test-report-"));
  const json = join(dir, "r.json");
  const summary = join(dir, "summary.md");
  writeFileSync(json, JSON.stringify(report));
  const r = spawnSync("node", [script, json, "1"], { encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: summary } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Slowest 1 test files:/);
  assert.match(readFileSync(summary, "utf8"), /### Slowest test files/);
});

test("the CLI without a path exits 2", () => {
  assert.equal(spawnSync("node", [script], { encoding: "utf8" }).status, 2);
});
