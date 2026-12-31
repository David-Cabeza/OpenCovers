// Every line of CODEOWNERS finds a file: one that finds none protects nothing, and GitHub does not say so. And the files
// that the owner asked for by name keep that name and their owner.
// Run with `pnpm test:scripts`.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
// Listed before they exist, so that they have an owner from their first day.
const NOT_YET = [
  "AGENTS*.md", // rules for agents, under the name that other tools read
  "GEMINI*.md", // the same
  "*cookies*", // a legal page about cookies
  "/apps/site/public/**/*rivacy*", // the privacy page in English
  "/apps/web/src/test/*setup*", // what would prepare the tests of the staff app
  "/apps/widget/e2e/*setup*", // what would prepare the browser tests of the widget
  "*-lock.json", // locked versions, of npm
  "npm-shrinkwrap.json", // the same
  "*.lock", // the same, of other package managers
  "bun.lock*", // the same, of Bun
  "node_modules/", // a dependency committed whole
  "*.patch", // a change to a dependency
  "/patches/", // the folder where pnpm keeps them
  "/bin/", // programs without an extension
  "/deploy/", // how an instance is served
  "/infra/", // the same
  "/ops/", // the same
  "Containerfile*", // an image, under the other name of a Dockerfile
  "Makefile", // commands that somebody runs
  "justfile", // the same
];
// The owner asked for these by name, so a number that moves to another decision does not take the owner with it.
const BY_NAME = [
  "docs/adr/0020-monetization-and-premium-floor-plan.md",
  "docs/adr/0060-a-mail-that-fails-is-sent-later.md",
  "docs/adr/0068-one-agent-merges-what-another-tested.md",
];

const lines = readFileSync(path.join(ROOT, ".github/CODEOWNERS"), "utf8")
  .split("\n")
  .filter((line) => line && !line.startsWith("#"))
  .map((line) => line.split(/\s+/));
const patterns = lines.map(([pattern]) => pattern);

/** The tracked files that match. As in CODEOWNERS, a slash before the end ties a pattern to the root, and a folder brings what is in it. */
function found(pattern) {
  const name = pattern.replace(/^\/|\/$/g, "");
  const glob = pattern.replace(/\/$/, "").includes("/") ? name : `**/${name}`;
  const specs = pattern.endsWith("/") ? [`:(glob)${glob}/**`] : [`:(glob)${glob}`, `:(glob)${glob}/**`];
  return execFileSync("git", ["ls-files", "-z", "--", ...specs], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean);
}

test("every line of CODEOWNERS finds a file", () => {
  assert.ok(patterns.length > 0, "found no line");
  assert.deepEqual(patterns.filter((pattern) => found(pattern).length === 0).sort(), [...NOT_YET].sort(), "fix or remove the line, or take the file off NOT_YET if it exists now");
});

test("a file that the owner asked for by name keeps that name and its owner", () => {
  for (const file of BY_NAME) {
    const what = "change its name in both places, BY_NAME and CODEOWNERS, and the owner approves it";
    assert.deepEqual(found(`/${file}`), [file], `${file} is gone: ${what}`);
    // The last line that matches decides, and one that names nobody takes the owner away.
    const last = lines.findLast(([pattern]) => found(pattern).includes(file));
    assert.ok(last?.[1]?.startsWith("@"), `${file} has no owner: ${what}`);
  }
});
