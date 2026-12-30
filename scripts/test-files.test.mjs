// Proves scripts/test-files.mjs: that the repository passes it, and on throwaway ones that it fails, naming the test,
// when a test of main goes, is renamed, moves or leaves the lock-order job, and when main cannot be read.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { compare, report } from "./test-files.mjs";

const ROOT = path.join(import.meta.dirname, "..");
const CI = ".github/workflows/ci.yml";
const WHAT = "scripts/test-files.json";
const REASONS = "scripts/removed-tests.json";
const job = (filters) => `      - run: pnpm --filter @opencovers/api exec vitest run ${filters}\n`;
// The definition of the repository itself, so that what it names is what is proved.
const definition = JSON.parse(readFileSync(path.join(ROOT, WHAT), "utf8"));

const BOOKING = "apps/api/test/booking.test.ts";
const ERASURE = "apps/api/test/erasure-guest.test.ts";
const EMBED = "apps/widget/e2e/embed.spec.ts";
const VIEW = "apps/web/src/components/view.test.tsx";
const VERIFY = ".claude/skills/verify-opencovers/scripts/verify.sh";
const FILES = [
  BOOKING,
  ERASURE,
  EMBED,
  VIEW,
  VERIFY,
  "apps/api/test/exhaustive/wall-clock.exhaustive.ts",
  "scripts/backup.test.mjs",
  ".claude/skills/verify-opencovers/scripts/lifecycle.mjs",
  "scripts/check-publication.sh",
  "scripts/verify-flow.mjs",
];
const RAN = " (the lock-order job ran it)";
const gone = (file, ran = "") => `gone, removed, renamed or moved: ${file}${ran}`;
const uncounted = (file) => `no longer counted as a test by ${WHAT}: ${file}`;

const made = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const folder = () => {
  made.push(realpathSync(mkdtempSync(path.join(tmpdir(), "oc-tests-"))));
  return made.at(-1);
};

const git = (dir, ...args) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

/** Writes files; `null` removes one. */
function write(dir, files) {
  for (const [file, content] of Object.entries(files)) {
    const at = path.join(dir, file);
    if (content === null) rmSync(at);
    else {
      mkdirSync(path.dirname(at), { recursive: true });
      writeFileSync(at, typeof content === "string" ? content : JSON.stringify(content));
    }
  }
}

function commit(dir, files = {}) {
  write(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "c");
}

/** A repository with its tests on main, then on a branch of it. */
function repo(onMain = {}) {
  const dir = folder();
  git(dir, "init", "-q", "-b", "main");
  const tests = Object.fromEntries(FILES.map((file) => [file, ""]));
  commit(dir, { ...tests, [CI]: job("race erasure lock-order"), [WHAT]: definition, "apps/api/test/setup.ts": "", "apps/api/src/testing.ts": "", ...onMain });
  git(dir, "update-ref", "refs/remotes/origin/main", "main");
  git(dir, "switch", "-q", "-c", "branch");
  return dir;
}

const said = (dir, env = {}) => compare(dir, env).problems;
const described = (dir, ref) => git(dir, "log", "-1", "--format=%h of %ci", ref).trim();
const move = (dir, from, to) => write(dir, { [to]: readFileSync(path.join(dir, from), "utf8"), [from]: null });

test("the repository has every test of main", (t) => {
  const { problems, base } = compare(ROOT);
  t.diagnostic(base ? `compared with main at ${base}` : "main was not read");
  assert.deepEqual(problems, []);
});

test("an untouched branch passes, and helpers are no tests", () => {
  const dir = repo();
  assert.deepEqual(compare(dir, {}), { problems: [], count: FILES.length, base: described(dir, "main") });
});

test("red: each removed test is named, whatever runs it", () => {
  for (const file of FILES) {
    const dir = repo();
    write(dir, { [file]: null });
    assert.deepEqual(said(dir), [gone(file, file === ERASURE ? RAN : "")]);
  }
});

test("red: a renamed test is named, also when it leaves the lock-order job by its name", () => {
  const dir = repo();
  move(dir, ERASURE, "apps/api/test/guest-removal.test.ts");
  assert.deepEqual(said(dir), [gone(ERASURE, RAN)]);
});

test("red: a test moved to another folder is named", () => {
  for (const [from, to] of [[BOOKING, "apps/api/test/contract/booking.test.ts"], [EMBED, "apps/web/e2e/embed.spec.ts"]]) {
    const dir = repo();
    move(dir, from, to);
    assert.deepEqual(said(dir), [gone(from)]);
  }
});

test("red: a test renamed to a name that is not a test", () => {
  const dir = repo();
  move(dir, VIEW, "apps/web/src/components/view.tsx");
  assert.deepEqual(said(dir), [gone(VIEW)]);
});

test("red: one test gone and another added, because what counts is which", () => {
  const dir = repo();
  write(dir, { [BOOKING]: null, "apps/api/test/new.test.ts": "" });
  assert.deepEqual(said(dir), [gone(BOOKING)]);
});

test("a new test asks for nothing", () => {
  const dir = repo();
  write(dir, { "apps/mcp/test/new.test.ts": "" });
  assert.deepEqual(compare(dir, {}), { problems: [], count: FILES.length + 1, base: described(dir, "main") });
});

test("red: the lock-order job runs fewer files, until the branch says why", () => {
  const dir = repo();
  write(dir, { [CI]: job("race lock-order") });
  assert.deepEqual(said(dir), [`the lock-order job no longer runs: ${ERASURE}`]);
  write(dir, { [REASONS]: { [ERASURE]: "it no longer takes two locks" } });
  assert.deepEqual(said(dir), []);
  write(dir, { [CI]: "      - run: pnpm test\n" });
  assert.match(said(dir).join(), /no longer says which files the lock-order job runs/);
});

test("red: a name taken out of the definition, with its file or without", () => {
  const without = { ...definition, byName: definition.byName.filter((file) => file !== VERIFY) };
  const both = repo();
  write(both, { [WHAT]: without, [VERIFY]: null });
  assert.deepEqual(said(both), [gone(VERIFY)]);
  const name = repo();
  write(name, { [WHAT]: without });
  assert.deepEqual(said(name), [uncounted(VERIFY)]);
  const pattern = repo();
  write(pattern, { [WHAT]: { ...definition, pattern: "\\.(test|exhaustive)\\.[cm]?[jt]sx?$" } });
  assert.deepEqual(said(pattern), [uncounted(EMBED)]);
  write(pattern, { [WHAT]: null });
  assert.match(said(pattern).join(), /test-files\.json is gone/);
});

test("green: a removal whose reason the branch writes, and no other", () => {
  const dir = repo();
  write(dir, { [BOOKING]: null, [REASONS]: { [BOOKING]: "the screen it proved is gone" } });
  assert.deepEqual(said(dir), []);
  write(dir, { [REASONS]: { [BOOKING]: "  " } });
  assert.deepEqual(said(dir), [gone(BOOKING)]);
  write(dir, { [REASONS]: { [EMBED]: "another file" } });
  assert.deepEqual(said(dir), [gone(BOOKING)]);
});

test("red: a reason that main already had allows no other removal", () => {
  const dir = repo({ [REASONS]: { [BOOKING]: "an older removal" } });
  write(dir, { [BOOKING]: null });
  assert.deepEqual(said(dir), [gone(BOOKING)]);
  write(dir, { [REASONS]: { [BOOKING]: "removed again, for this" } });
  assert.deepEqual(said(dir), []);
});

test("a branch behind main is not red for what main removed or added since", () => {
  const dir = repo();
  git(dir, "switch", "-q", "main");
  commit(dir, { [BOOKING]: null, [REASONS]: { [BOOKING]: "gone on main" }, "apps/api/test/later.test.ts": "" });
  git(dir, "update-ref", "refs/remotes/origin/main", "main");
  git(dir, "switch", "-q", "branch");
  commit(dir, { "README.md": "x" });
  assert.deepEqual(said(dir), []);
});

/** What CI checks out: main has moved on, and the branch is merged into it. */
function merged(onBranch) {
  const dir = repo();
  commit(dir, onBranch);
  git(dir, "switch", "-q", "main");
  commit(dir, { "apps/api/test/other.test.ts": "" });
  git(dir, "merge", "-q", "--no-ff", "-m", "union", "branch");
  return dir;
}

function clone(origin, ...args) {
  const dir = folder();
  execFileSync("git", ["clone", "-q", ...args, pathToFileURL(origin).href, dir], { stdio: "ignore" });
  return dir;
}

for (const event of ["pull_request", "push"]) {
  const env = { CI: "true", GITHUB_EVENT_NAME: event };
  test(`in CI on a ${event}, the first parent is main`, () => {
    assert.deepEqual(said(clone(merged({}), "--depth=2"), env), []);
    assert.deepEqual(said(clone(merged({ [BOOKING]: null }), "--depth=2"), env), [gone(BOOKING)]);
  });

  test(`red: in CI on a ${event}, a checkout of one commit`, () => {
    assert.match(said(clone(merged({}), "--depth=1"), env).join(), /cannot read main .*The checkout needs fetch-depth: 2$/);
  });
}

test("red: on a computer with no main to read, with a command that fixes it, also from a clone of one branch", () => {
  const origin = repo();
  commit(origin, { [BOOKING]: null });
  for (const depth of [[], ["--depth=1"]]) {
    const dir = clone(origin, ...depth, "--single-branch", "--branch", "branch");
    const [line, ...rest] = said(dir);
    assert.deepEqual(rest, []);
    assert.match(line, /^cannot read main to compare with.*To get it: git fetch/);
    execFileSync("sh", ["-c", line.split("To get it: ")[1]], { cwd: dir, stdio: "ignore" });
    assert.deepEqual(said(dir), [gone(BOOKING)]);
  }
});

test("red: a main that is not there", () => {
  const dir = repo();
  git(dir, "branch", "-q", "-D", "main");
  git(dir, "update-ref", "-d", "refs/remotes/origin/main");
  assert.match(said(dir).join(), /cannot read main/);
});

test("red: a local main that is behind does not stand in for origin/main", () => {
  const dir = repo();
  const gained = "apps/api/test/gained.test.ts";
  // What main gained since the local branch `main` was last moved.
  commit(dir, { [gained]: "" });
  const current = git(dir, "rev-parse", "HEAD").trim();
  git(dir, "update-ref", "-d", "refs/remotes/origin/main");
  write(dir, { [gained]: null });
  assert.match(said(dir).join(), /cannot read main to compare with.*To get it: git fetch/);
  git(dir, "update-ref", "refs/remotes/origin/main", current);
  assert.deepEqual(said(dir), [gone(gained)]);
});

test("green and red say which commit of main they compared with, so an origin/main that is old is seen", () => {
  const dir = repo();
  const gained = "apps/api/test/gained.test.ts";
  commit(dir, { [gained]: "" });
  write(dir, { [gained]: null });
  // origin/main is from before main gained the test, so this is green, and says from when it is.
  const old = described(dir, "main");
  assert.equal(report(compare(dir, {})), `test-files: ok (${FILES.length} test files; nothing is missing without a reason). Compared with main at ${old}.`);
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  const red = report(compare(dir, {}));
  assert.ok(red.includes(gone(gained)) && red.endsWith(`Compared with main at ${described(dir, "HEAD")}.`), red);
  git(dir, "update-ref", "-d", "refs/remotes/origin/main");
  assert.doesNotMatch(report(compare(dir, {})), /Compared with|says why/);
});

test("red: git fails while it reads main", () => {
  const dir = repo();
  commit(dir, { "apps/api/test/new.test.ts": "x" });
  // The tree of the commit of main, as a disk that lost it would leave the repository.
  const tree = git(dir, "rev-parse", "main^{tree}").trim();
  rmSync(path.join(dir, ".git/objects", tree.slice(0, 2), tree.slice(2)), { force: true });
  assert.match(said(dir).join(), /cannot read main/);
});
