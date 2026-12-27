// What the workflows must cover. Run with `pnpm test:scripts`.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p) => readFileSync(resolve(import.meta.dirname, "..", p), "utf8");

// `test` is the only required check and the one deploy-demo waits for, so a job it does not need gates nothing.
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

// Run together, web and widget oversubscribe the runner's cores and zones-wiring gives up on a query after its 1 s default.
test("ci tests the packages one at a time, like the root test script", () => {
  const step = read(".github/workflows/ci.yml").match(/^      - run: (pnpm --filter '!.* test)$/m)?.[1];
  assert.ok(step, "found no step that tests every package but the API");
  assert.match(step, / --workspace-concurrency=1 /);
});

// ADR-0061: the site is published by one job, which only a run started by hand reaches and which waits for the owner.
test("only the publish job of deploy-site can publish the site, and only by hand and after the gate", () => {
  const dir = resolve(import.meta.dirname, "../.github/workflows");
  const able = readdirSync(dir).filter((f) => /pages: write|deploy-pages@|write-all/.test(readFileSync(resolve(dir, f), "utf8")));
  assert.deepEqual(able, ["deploy-site.yml"]);
  const [before, publish] = read(".github/workflows/deploy-site.yml").split(/^  publish:$/m);
  assert.ok(publish, "no publish job");
  assert.doesNotMatch(before, /pages: write|deploy-pages@/);
  assert.doesNotMatch(publish, /^  [\w-]+:$/m, "publish must be the last job, so this test reads only that one");
  assert.match(publish, /^    if: github\.event_name == 'workflow_dispatch'$/m);
  assert.match(publish, /^    environment:\n      name: github-pages$/m);
  // A job that waits for approval holds its concurrency group, so an unanswered run would block the ones after it.
  assert.doesNotMatch(publish + before, /^ *concurrency:/m);
  assert.match(publish, /release\.sh gate [\s\S]*uses: actions\/deploy-pages@/);
});

// The secrets have names of their own: with the names of repository secrets, GitHub would hand those over when the
// environment has none, and a run would not say whether the environment is complete.
test("only the build job of deploy-site reads the legal details, from site-legal, and never in a pull request", () => {
  const dir = resolve(import.meta.dirname, "../.github/workflows");
  const files = readdirSync(dir).map((f) => [f, readFileSync(resolve(dir, f), "utf8")]);
  assert.deepEqual(files.filter(([, text]) => /LEGAL_|site-legal/.test(text)).map(([f]) => f), ["deploy-site.yml"]);
  const site = read(".github/workflows/deploy-site.yml");
  assert.deepEqual([...site.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]), ["SITE_LEGAL_NAME", "SITE_LEGAL_TAX_ID", "SITE_LEGAL_ADDRESS"]);
  const build = site.match(/^  build:\n([\s\S]*?)^  replace:$/m)?.[1];
  assert.equal(build?.match(/secrets\./g)?.length, 3);
  const name = build.match(/^    environment:\n      name: \$\{\{ (.+) \}\}\n      deployment: false$/m)?.[1];
  assert.ok(name, "the build job must name its environment by event and record no deployment");
  // `!=`, `&&` and `||` between strings mean the same in a workflow expression and in JavaScript.
  const environment = (event) => new Function("github", `return ${name}`)({ event_name: event });
  assert.deepEqual(["pull_request", "push", "workflow_dispatch"].map(environment), ["", "site-legal", "site-legal"]);
  assert.match(build, /if: github\.event_name != 'pull_request'\n        env:\n          REQUIRE_LEGAL: "1"\n/);
  assert.match(build, /release\.sh legal\n          node .*inject-legal\.mjs"/);
});
