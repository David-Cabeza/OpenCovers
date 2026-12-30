// A stylesheet of this repository loads no program: Tailwind's `@plugin` and `@config` run the file they name in the build.
// Any text file counts, wherever it is, because a stylesheet can import one with another ending. Only this one is left out:
// it has both names to test the search. Run with `pnpm test:scripts`.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
// Tailwind reads a name with comments between its letters as if they were not there.
const COMMENTS = String.raw`(?:/\*[\s\S]*?\*/)*`;
const LOADS = new RegExp(`(?:${["plugin", "config"].map((name) => ["@", ...name].join(COMMENTS)).join("|")})(?![\\w-])`);

test("no file of the repository loads a program from a stylesheet", () => {
  const files = execFileSync("git", ["ls-files", "-z", "--", ".", ":!scripts/check-styles.test.mjs"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\0").filter(Boolean);
  assert.ok(files.length > 0, "found no file");
  assert.deepEqual(files.filter((file) => LOADS.test(readFileSync(path.join(ROOT, file), "latin1"))), []);
});

test("it sees both names however they are written, and leaves others alone", () => {
  for (const text of ['@plugin "./x.mjs";', "@config\t'./x.mjs';", "<style>@plugin './x.mjs';</style>", '@plu/* a\n */gin "./x.mjs";', '@/**//**/config "./x.mjs";']) assert.match(text, LOADS);
  for (const text of ['@import "./x.css";', "@plugins", "@config-x", "tailwind.config", "vite-plugin"]) assert.doesNotMatch(text, LOADS);
});
