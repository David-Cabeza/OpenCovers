// What the workflows must cover. Run with `pnpm test:scripts`.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const read = (p) => readFileSync(resolve(import.meta.dirname, "..", p), "utf8");

// `test` is the one check that stands for the whole ci workflow, so a job it does not need gates nothing.
test("the test job needs every other ci job", () => {
  const jobs = read(".github/workflows/ci.yml").split(/^jobs:$/m)[1];
  const names = [...jobs.matchAll(/^  ([\w-]+):$/gm)].map((m) => m[1]);
  const needs = jobs.match(/^  test:\n    needs: \[([^\]]*)\]/m)?.[1].split(",").map((s) => s.trim());
  assert.ok(needs, "no `needs` list on the test job");
  assert.deepEqual([...needs].sort(), names.filter((n) => n !== "test").sort());
});

test("a change to any file the demo images copy redeploys the demo", () => {
  const paths = [...read(".github/workflows/deploy-demo.yml").matchAll(/^      - (\S+)$/gm)].map((m) => m[1]);
  const covered = (file) => paths.some((p) => (p.endsWith("/**") ? `${file}/`.startsWith(p.slice(0, -2)) : file === p));
  const copied = ["apps/api/Dockerfile", "apps/web/Dockerfile"].flatMap((dockerfile) =>
    [...read(dockerfile).matchAll(/^COPY (?!--from)(.+) \S+$/gm)].flatMap((m) => m[1].split(" ")),
  );
  assert.ok(copied.length > 0, "found no COPY line");
  assert.deepEqual([...new Set(copied.filter((file) => !covered(file)))], []);
});

// A required check that does not run never reports, so the pull request waits for ever. deploy-demo would wait too.
test("the checks deploy-demo waits for run on every pull request and every push to main", () => {
  const deploy = read(".github/workflows/deploy-demo.yml");
  const checks = deploy.match(/^          for check in (.+); do$/m)?.[1].split(" ");
  assert.deepEqual(checks, ["test", "screens", "flows"]);
  const files = { test: "ci", screens: "verify-screens", flows: "verify-flow" };
  for (const check of checks) {
    const [head, jobs] = read(`.github/workflows/${files[check]}.yml`).split(/^jobs:$/m);
    assert.match(jobs, new RegExp(`^  ${check}:$`, "m"));
    const on = head.match(/^on:\n((?:  .*\n)+)/m)[1].split("\n").filter(Boolean).sort();
    assert.deepEqual(on, ["    branches: [main]", "  pull_request:", "  push:"], files[check]);
  }
});

test("deploy-demo deploys only when the three checks succeeded", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "deploy-wait-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const step = read(".github/workflows/deploy-demo.yml").match(/- name: Wait for the checks of this commit\n[\s\S]*?run: \|\n([\s\S]*?)\n\n/)[1];
  // `gh` answers with the variable of the check it is asked for. Waiting ends at once, as when the 20 minutes are over.
  writeFileSync(join(folder, "gh"), '#!/usr/bin/env bash\nname=${2#*check_name=}\nname=${name%%&*}\nprintf "%s" "${!name}"\n');
  chmodSync(join(folder, "gh"), 0o755);
  const run = (states) => {
    const env = { ...process.env, PATH: `${folder}:${process.env.PATH}`, REPO: "o/r", SHA: "abc", test: "", screens: "", flows: "", ...states };
    return spawnSync("bash", ["-e", "-c", step.replace("20 * 60))", "0))")], { env, encoding: "utf8" });
  };
  const good = "completed success";
  const passed = run({ test: good, screens: good, flows: good });
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  assert.match(passed.stdout, /Every check passed\. Deploying\./);
  for (const check of ["test", "screens", "flows"]) {
    for (const state of ["completed failure", "completed cancelled", "completed skipped", "in_progress none", ""]) {
      const { status, stdout } = run({ test: good, screens: good, flows: good, [check]: state });
      assert.equal(status, 1, `${check} ${state}`);
      assert.match(stdout, new RegExp(`The ${check} check on abc`));
      assert.doesNotMatch(stdout, /Deploying\.$/m);
    }
  }
});

// Run together, web and widget oversubscribe the runner's cores and zones-wiring gives up on a query after its 1 s default.
test("ci tests the packages one at a time, like the root test script", () => {
  const step = read(".github/workflows/ci.yml").match(/^      - run: (pnpm --filter '!.* test)$/m)?.[1];
  assert.ok(step, "found no step that tests every package but the API");
  assert.match(step, / --workspace-concurrency=1 /);
});

// ADR-0061: the site is published by one job, which only a run started by hand reaches and which waits for the owner.
test("only the publish job of publish-site can publish the site, and only by hand and after the gate", () => {
  const dir = resolve(import.meta.dirname, "../.github/workflows");
  const able = readdirSync(dir).filter((f) => /pages: write|deploy-pages@|write-all/.test(readFileSync(resolve(dir, f), "utf8")));
  // The name is part of the rule: this workflow does not go back to an earlier one.
  assert.deepEqual(able, ["publish-site.yml"]);
  const [before, publish] = read(".github/workflows/publish-site.yml").split(/^  publish:$/m);
  assert.match(publish, /^    needs: \[commits, list\]$/m);
  assert.ok(publish, "no publish job");
  assert.doesNotMatch(before, /pages: write|deploy-pages@/);
  assert.doesNotMatch(publish, /^  [\w-]+:$/m, "publish must be the last job, so this test reads only that one");
  assert.match(publish, /^    if: github\.event_name == 'workflow_dispatch'$/m);
  assert.match(publish, /^    environment:\n      name: github-pages$/m);
  // A job that waits for approval holds its concurrency group, so an unanswered run would block the ones after it.
  assert.doesNotMatch(publish + before, /^ *concurrency:/m);
  assert.match(publish, /release\.sh gate [\s\S]*uses: actions\/deploy-pages@/);
  assert.match(before, /if: github\.event_name == 'workflow_dispatch'\n(?: .*\n)*?          bash apps\/site\/scripts\/release\.sh starter\n/);
});

test("release.sh cancels the waiting runs of the workflow that publishes, and that workflow lists its own changes", () => {
  assert.match(read("apps/site/scripts/release.sh"), /actions\/workflows\/publish-site\.yml\/runs\?status=waiting/);
  assert.match(read(".github/workflows/publish-site.yml"), /^      - \.github\/workflows\/publish-site\.yml$/m);
});

/** The jobs of publish-site by name, without their comments. */
function siteJobs() {
  const [, ...parts] = read(".github/workflows/publish-site.yml").split(/^jobs:$/m)[1].replace(/^ *#.*\n/gm, "").trimEnd().split(/^  ([\w-]+):\n/m);
  return Object.fromEntries(parts.flatMap((name, i) => (i % 2 ? [] : [[name, parts[i + 1].trimEnd()]])));
}

test("the legal details come from the site-legal environment, never from the repository secrets", () => {
  const dir = resolve(import.meta.dirname, "../.github/workflows");
  const files = readdirSync(dir).filter((f) => /LEGAL_/.test(readFileSync(resolve(dir, f), "utf8")));
  assert.deepEqual(files, ["publish-site.yml"]);
  const { list, ...others } = siteJobs();
  assert.match(list, /^    environment:\n      name: \$\{\{ github\.event_name != 'pull_request' && 'site-legal' \|\| '' \}\}\n      deployment: false$/m);
  assert.deepEqual([...list.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]), ["SITE_LEGAL_NAME", "SITE_LEGAL_TAX_ID", "SITE_LEGAL_ADDRESS"]);
  assert.doesNotMatch(Object.values(others).join(""), /secrets\.|site-legal/);
});

// Each version builds on a machine of its own, and the job that lists and hands over the site builds nothing.
test("publish-site builds each version apart, and lists and uploads the site from a job that builds nothing", () => {
  const jobs = siteJobs();
  const building = Object.keys(jobs).filter((name) => /pnpm .*\bbuild\b|release\.sh prepare/.test(jobs[name]));
  assert.deepEqual(building, ["build-published", "build-candidate"]);
  assert.equal(jobs["build-published"].replaceAll("published", "candidate"), jobs["build-candidate"]);
  for (const name of building) assert.doesNotMatch(jobs[name], /^ *(environment|permissions|env):|github\.token/m);
  assert.doesNotMatch(Object.values(jobs).join(""), /cache/, "a cache is shared with jobs that build");

  const checkout = jobs.list.match(/sparse-checkout: \|\n((?: {12}.+\n)+) {10}sparse-checkout-cone-mode: false\n/)?.[1];
  assert.ok(checkout, "list has to check out only the files it names");
  assert.deepEqual(checkout.trim().split(/\s+/), ["/package.json", "/pnpm-lock.yaml", "/pnpm-workspace.yaml", "/.pnpmfile.cjs", "/apps/site/package.json", "/apps/site/scripts/"]);
  assert.match(jobs.list, /pnpm install --frozen-lockfile --ignore-scripts /);
  const downloads = [...jobs.list.matchAll(/download-artifact@v\d+\n        with:\n          (.+)\n          (.+)\n/g)].map(([, from, to]) => [from, to]);
  assert.deepEqual(downloads, ["published", "candidate"].map((v) => [`artifact-ids: \${{ needs.build-${v}.outputs.artifact }}`, `path: \${{ runner.temp }}/site/${v}`]));
  assert.deepEqual(Object.keys(jobs).filter((name) => /upload-pages-artifact@/.test(jobs[name])), ["list"]);
  assert.deepEqual(Object.keys(jobs).filter((name) => /GITHUB_STEP_SUMMARY/.test(jobs[name])), ["list"]);
});
