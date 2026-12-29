#!/usr/bin/env node
// Fails when a test file of main is gone, renamed or moved, or the lock-order job of ci.yml no longer runs it
// (docs/lock-order-check.md), and the branch does not say why in scripts/removed-tests.json: {"<path>": "<why>"}. A
// reason counts only in the branch that writes it. New tests ask for nothing.
//
// It compares with main: it speaks on the pull request and on the push that take a test away, and it leans on main
// requiring the `test` check. Were that check no longer required, it would not be enough. It looks at whole files, not at
// the cases inside them.
//
// On a computer main is `origin/main`, where the branch left it, and never the local `main` branch. An `origin/main` that
// was not fetched lately is an older main, so green and red both say which commit they compared with, and its date.
//
// `pnpm test:scripts` runs it, through scripts/test-files.test.mjs, in the `checks` job of ci.yml, and `test` is green
// only if `checks` succeeds. A `checks` that fails, is skipped or is cancelled leaves `test` red.
//
// scripts/test-files.json holds the pattern of the test files, and the names of what else CI calls to test or check the
// code: what a workflow or a `check:` script names, and check-licences.mjs, the check that check-publication.sh ends
// with. Not what those call to do their work, and not what only sets up, wraps, reports or publishes. Each side of the
// comparison is read with its own.
//
// Usage: node scripts/test-files.mjs
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { baseCommit, fetchMain } from "../.claude/skills/verify-opencovers/scripts/kept.mjs";

const WHAT = "scripts/test-files.json";
const REASONS = "scripts/removed-tests.json";
const CI = ".github/workflows/ci.yml";

const git = (root, ...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
const names = (output) => output.split("\0").filter(Boolean);

// The two sides of the comparison. Each lists its files, and reads one or gives null when it has none.
const workingTree = (root) => ({
  files: () => names(git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard")).filter((file) => existsSync(path.join(root, file))),
  read: (file) => (existsSync(path.join(root, file)) ? readFileSync(path.join(root, file), "utf8") : null),
});
const commit = (root, sha) => ({
  files: () => names(git(root, "ls-tree", "-r", "-z", "--name-only", sha)),
  read: (file) => (git(root, "ls-tree", "--name-only", sha, "--", file) ? git(root, "show", `${sha}:${file}`) : null),
});
const json = (text, otherwise) => (text === null ? otherwise : JSON.parse(text));
// CI takes main as control 3 does. A computer does not fall back to the local `main`, which can be far behind.
const mainCommit = (root, env) => (env.CI ? baseCommit(root, env) : git(root, "merge-base", "HEAD", "origin/main").trim());

/** The name fragments the lock-order job gives Vitest, which matches them in the path inside apps/api. Null without them. */
function lockOrderFilters(ci) {
  const line = ci?.match(/--filter @opencovers\/api exec vitest run (\S.*)$/m);
  return line ? line[1].split(/\s+/).filter((word) => !word.startsWith("-")).map((word) => word.toLowerCase()) : null;
}

/** The test files of one side, each with whether the lock-order job runs it. */
function testsOf(side, { pattern, byName }) {
  const test = new RegExp(pattern);
  const filters = lockOrderFilters(side.read(CI)) ?? [];
  const locked = (file) => {
    const inside = file.match(/^apps\/api\/(.+\.(test|spec)\.[cm]?[jt]sx?)$/)?.[1].toLowerCase();
    return Boolean(inside) && filters.some((filter) => inside.includes(filter));
  };
  return new Map(side.files().filter((file) => test.test(file) || byName.includes(file)).map((file) => [file, locked(file)]));
}

/**
 * `problems`: one line for each test of main that is not run as main runs it and has no reason, or why main could not be
 * read. `count`: the test files there are now. `base`: the commit of main it compared with, and its date.
 */
export function compare(root, env = process.env) {
  const now = workingTree(root);
  const what = json(now.read(WHAT), null);
  if (!what) return { problems: [`${WHAT} is gone: it says which files are tests`] };
  if (!lockOrderFilters(now.read(CI))) return { problems: [`${CI} no longer says which files the lock-order job runs: update scripts/test-files.mjs`] };
  let base;
  let before;
  let reasonsBefore;
  try {
    const sha = mainCommit(root, env);
    base = git(root, "log", "-1", "--format=%h of %ci", sha).trim();
    const main = commit(root, sha);
    before = testsOf(main, json(main.read(WHAT), what));
    reasonsBefore = json(main.read(REASONS), {});
  } catch (e) {
    const why = String(e.stderr || e.message).trim().split("\n")[0];
    const fix = env.CI ? "The checkout needs fetch-depth: 2" : `To get it: ${fetchMain(root)}`;
    return { problems: [`cannot read main to compare with, so nothing is known about its tests: ${why}. ${fix}`] };
  }
  const after = testsOf(now, what);
  const reasons = json(now.read(REASONS), {});
  const said = (file) => typeof reasons[file] === "string" && Boolean(reasons[file].trim()) && reasons[file] !== reasonsBefore[file];
  const problems = [];
  for (const [file, locked] of before) {
    if (said(file)) continue;
    const ran = locked ? " (the lock-order job ran it)" : "";
    if (!after.has(file)) {
      const there = existsSync(path.join(root, file));
      problems.push(there ? `no longer counted as a test by ${WHAT}: ${file}${ran}` : `gone, removed, renamed or moved: ${file}${ran}`);
    } else if (locked && !after.get(file)) problems.push(`the lock-order job no longer runs: ${file}`);
  }
  return { problems, count: after.size, base };
}

/** What the command says. Without `base` nothing was compared, and a reason would answer nothing. */
export function report({ problems, count, base }) {
  const compared = `Compared with main at ${base}.`;
  if (!problems.length) return `test-files: ok (${count} test files; nothing is missing without a reason). ${compared}`;
  const hint = `A test of main that is meant to go, or to leave the lock-order job, says why in ${REASONS}: {"<path>": "<why>"}, in this branch.`;
  return [`test-files:\n  ${problems.join("\n  ")}`, ...(base ? [hint, compared] : [])].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = compare(fileURLToPath(new URL("..", import.meta.url)));
  if (result.problems.length) {
    console.error(report(result));
    process.exit(1);
  }
  console.log(report(result));
}
