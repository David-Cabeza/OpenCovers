// The `screens` job of verify-screens, run here step by step on throwaway repositories. The steps, their conditions and
// their shell come from the workflow; pnpm, the database and the walks are stand-ins that write down that they ran.
// Run with `pnpm test:scripts`.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { refusal, scope } from "./screens-scope.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const WORKFLOW = readFileSync(path.join(ROOT, ".github/workflows/verify-screens.yml"), "utf8");
const SKILL = ".claude/skills/verify-opencovers/scripts";

const steps = WORKFLOW.split(/^    steps:\n/m)[1]
  .split(/^      - /m)
  .slice(1)
  .map((block) => {
    const text = `        ${block}`;
    const field = (name) => text.match(new RegExp(`^        ${name}: (.*)$`, "m"))?.[1];
    const folded = text.match(/^        run: \|\n((?: {10}.*\n|\n)+)/m)?.[1].replace(/^ {10}/gm, "");
    const env = text.match(/^        env:\n((?: {10}.*\n)+)/m)?.[1] ?? "";
    return { id: field("id"), uses: field("uses"), if: field("if"), run: folded ?? field("run"), env: [...env.matchAll(/^ {10}(\w+): (.*)$/gm)].map((m) => [m[1], m[2]]) };
  });

/** Runs the job as GitHub does: a failed step fails the job and skips the later ones, except those that say `always()`. */
function runJob(repo, { event, break: broken = "", drop = "" }) {
  const temp = mkdtempSync(path.join(tmpdir(), "screens-job-"));
  const log = path.join(temp, "ran");
  const summary = path.join(temp, "summary");
  for (const file of [log, summary]) writeFileSync(file, "");
  const done = {};
  const value = (expression) => {
    const [, id, kind, name] = expression.match(/^steps\.(\w+)\.(outputs|outcome)(?:\.(\w+))?$/) ?? [];
    if (id) return (kind === "outcome" ? done[id]?.outcome : done[id]?.outputs[name]) ?? "";
    const known = { "github.event_name": event };
    assert.ok(expression in known, `this test does not know ${expression}`);
    return known[expression];
  };
  const wanted = (condition) =>
    condition.split(" || ").some((part) => {
      const [, left, right] = part.match(/^(\S+) == '(\w+)'$/) ?? assert.fail(`this test does not know ${part}`);
      return value(left) === right;
    });
  let ok = true;
  for (const step of steps) {
    if (step.uses) continue;
    const runs = step.if === "always()" || (ok && (!step.if || wanted(step.if)));
    if (!runs || (drop && step.id === drop)) {
      if (step.id) done[step.id] = { outcome: "skipped", outputs: {} };
      continue;
    }
    const output = path.join(temp, "output");
    writeFileSync(output, "");
    const env = Object.fromEntries(step.env.map(([name, text]) => [name, text.replace(/\$\{\{ (.*?) \}\}/g, (_, e) => value(e))]));
    const { status, stdout, stderr } = spawnSync("bash", ["-e", "-c", step.run], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, PATH: `${path.join(repo, "bin")}:${process.env.PATH}`, RAN: log, BREAK: broken, RUNNER_TEMP: temp, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, ...env },
    });
    if (status !== 0 && !broken && !drop) assert.ok(step.if === "always()", `${step.run}\n${stdout}${stderr}`);
    const outputs = Object.fromEntries(readFileSync(output, "utf8").split("\n").filter(Boolean).map((line) => line.split("=")));
    if (step.id) done[step.id] = { outcome: status === 0 ? "success" : "failure", outputs };
    if (status !== 0) ok = false;
  }
  const result = { green: ok, ran: readFileSync(log, "utf8").split("\n").filter(Boolean), summary: readFileSync(summary, "utf8") };
  rmSync(temp, { recursive: true, force: true });
  return result;
}

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

function write(repo, files) {
  for (const [file, text] of Object.entries(files)) {
    if (text === null) {
      rmSync(path.join(repo, file));
      continue;
    }
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), text);
  }
}

/** main, a branch that makes `change`, and the merge of both checked out: what GitHub tests of a pull request. */
function repository(t, change) {
  const repo = mkdtempSync(path.join(tmpdir(), "screens-repo-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, "init", "-q", "-b", "main");
  const stub = (name) => `#!/usr/bin/env bash\necho "${name} $*" >> "$RAN"\n[ "$BREAK" != "${name} $*" ]\n`;
  write(repo, {
    "bin/pnpm": stub("pnpm"),
    "scripts/ci-postgres.sh": stub("postgres"),
    [`${SKILL}/verify.sh`]: stub("verify"),
    [`${SKILL}/lifecycle.mjs`]: 'import { appendFileSync } from "node:fs"; appendFileSync(process.env.RAN, "lifecycle\\n");\n',
    "docs/deploy.md": "one\n",
    "apps/web/src/App.tsx": "one\n",
    "apps/site/src/Hero.tsx": "one\n",
  });
  for (const file of ["bin/pnpm", "scripts/ci-postgres.sh", `${SKILL}/verify.sh`]) chmodSync(path.join(repo, file), 0o755);
  cpSync(path.join(ROOT, "scripts/screens-scope.mjs"), path.join(repo, "scripts/screens-scope.mjs"));
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "main");
  git(repo, "checkout", "-q", "-b", "change");
  write(repo, change);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "--allow-empty", "-m", "change");
  git(repo, "checkout", "-q", "main");
  git(repo, "merge", "-q", "--no-ff", "-m", "merge", "change");
  return repo;
}

const APP_WALKS = ["verify run", "lifecycle"];
const walks = (ran) => ran.filter((line) => /^(verify|lifecycle)/.test(line));

test("the steps of the workflow are read whole", () => {
  assert.equal(steps.length, (WORKFLOW.match(/^      - /gm) ?? []).length);
  assert.ok(steps.every((step) => step.uses || step.run));
  assert.deepEqual(steps.filter((step) => step.id).map((step) => step.id), ["scope", "walks", "lifecycle", "site"]);
});

test("a change with nothing to look at ends green, says so and walks nothing", (t) => {
  const repo = repository(t, { "docs/deploy.md": "two\n", "apps/web/src/App.test.tsx": "test\n", "changes/a.md": "- a\n" });
  const { green, ran, summary } = runJob(repo, { event: "pull_request" });
  assert.equal(green, true);
  assert.deepEqual(ran, []);
  assert.match(summary, /^Nothing to look at: none of the 3 changed files is seen on a screen\.$/m);
  assert.match(summary, /^Green with nothing walked/m);
});

test("a change to the app walks it, and a walk that fails is red", (t) => {
  const repo = repository(t, { "docs/deploy.md": "two\n", "apps/web/src/App.tsx": "two\n" });
  const { green, ran, summary } = runJob(repo, { event: "pull_request" });
  assert.equal(green, true);
  assert.deepEqual(walks(ran), APP_WALKS);
  assert.match(summary, /^Green: walked the app\./m);

  const failed = runJob(repo, { event: "pull_request", break: "verify run" });
  assert.equal(failed.green, false);
  assert.match(failed.summary, /^Not green: the app had to be walked and "walks" ended as "failure"\.$/m);
});

test("a change to the site alone walks the site", (t) => {
  const repo = repository(t, { "apps/site/src/Hero.tsx": "two\n" });
  const { green, ran } = runJob(repo, { event: "pull_request" });
  assert.equal(green, true);
  assert.deepEqual(walks(ran), ["verify run site"]);
});

test("a walk that should have run and did not is red", (t) => {
  const repo = repository(t, { "apps/web/src/App.tsx": "two\n", "apps/site/src/Hero.tsx": "two\n" });
  for (const id of ["walks", "lifecycle", "site"]) {
    const { green, summary } = runJob(repo, { event: "pull_request", drop: id });
    assert.equal(green, false, id);
    assert.match(summary, /^Not green/m);
  }
  assert.equal(runJob(repo, { event: "pull_request", drop: "scope" }).green, false);
});

test("a file moved out of the app is a change to the app", (t) => {
  const repo = repository(t, { "apps/web/src/App.tsx": null, "docs/App.tsx": "one\n" });
  assert.deepEqual(walks(runJob(repo, { event: "pull_request" }).ran), APP_WALKS);
});

const EVERYTHING = [...APP_WALKS, "verify run site"];

test("main runs every walk that CI runs, also when a push changes only tests", (t) => {
  const repo = repository(t, { "apps/web/src/App.test.tsx": "test\n", "docs/deploy.md": "two\n" });
  const { green, ran } = runJob(repo, { event: "push" });
  assert.equal(green, true);
  assert.deepEqual(walks(ran), EVERYTHING);
  // A walk that fails is red, whatever the push changed.
  assert.equal(runJob(repo, { event: "push", break: "verify run" }).green, false);
});

test("when the changed files of a pull request cannot be known, every walk that CI runs is run", (t) => {
  const repo = repository(t, { "docs/deploy.md": "two\n" });
  // One whose merge is not checked out, and one that changes nothing.
  git(repo, "checkout", "-q", "change");
  assert.deepEqual(walks(runJob(repo, { event: "pull_request" }).ran), EVERYTHING);
  assert.deepEqual(walks(runJob(repository(t, {}), { event: "pull_request" }).ran), EVERYTHING);
});

test("a path nobody listed is walked", () => {
  const both = { app: true, site: true };
  const app = { app: true, site: false };
  const site = { app: false, site: true };
  const none = { app: false, site: false };
  const cases = {
    "apps/new/src/index.ts": app,
    "packages/new/index.ts": app,
    "compose.prod.yaml": app,
    "package.json": app,
    "apps/web/README.md": app,
    ".claude/skills/verify-opencovers/mapa.json": app,
    ".github/workflows/verify-screens.yml": app,
    "scripts/ci-postgres.sh": app,
    "scripts/screens-scope.mjs": app,
    "pnpm-lock.yaml": both,
    "apps/site/package.json": both,
    "apps/site/public/llms.txt": site,
    ".github/workflows/ci.yml": none,
    ".claude/settings.json": none,
    "scripts/restore.sh": none,
    "apps/api/test/setup.ts": none,
    "README.md": none,
  };
  for (const [file, expected] of Object.entries(cases)) {
    const { app: a, site: s } = scope([file]);
    assert.deepEqual({ app: a, site: s }, expected, file);
  }
});

test("the last step refuses any answer that is not a plain yes or no", () => {
  const ended = { app: { walks: "success", lifecycle: "success" }, site: { walk: "success" } };
  assert.equal(refusal({ app: "true", site: "true" }, ended), null);
  for (const app of ["", undefined, "TRUE", "no"]) assert.ok(refusal({ app, site: "false" }, ended));
  for (const outcome of ["skipped", "cancelled", "failure", "", undefined]) assert.ok(refusal({ app: "false", site: "true" }, { ...ended, site: { walk: outcome } }));
});

test("every path the job names exists", () => {
  for (const file of ["scripts/ci-postgres.sh", `${SKILL}/verify.sh`, `${SKILL}/lifecycle.mjs`, `${SKILL}/journeys/site.mjs`]) assert.ok(existsSync(path.join(ROOT, file)), file);
});
