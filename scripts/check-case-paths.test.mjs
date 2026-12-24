// Tests for scripts/check-case-paths.mjs. Run with `pnpm test:scripts`.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./check-case-paths.mjs", import.meta.url));

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "check-case-paths-"));
  t.after(() => rmSync(dir, { recursive: true }));
  return dir;
}

// The files go into the index only: a case-insensitive disk cannot hold both names of a clash.
function repo(t, files) {
  const dir = tempDir(t);
  const git = (args, input) => execFileSync("git", args, { cwd: dir, input, encoding: "utf8" }).trim();
  git(["init", "-q"]);
  const blob = git(["hash-object", "-w", "--stdin"], "x\n");
  for (const file of files) git(["update-index", "--add", "--cacheinfo", `100644,${blob},${file}`]);
  return dir;
}

const run = (cwd, path = script) => spawnSync("node", [path], { cwd, encoding: "utf8" });

function assertClashes(result, expected) {
  assert.equal(result.status, 1, result.stdout);
  const groups = result.stderr.split("\n").filter((line) => line.startsWith("  "));
  assert.deepEqual(groups, expected.map((group) => `  ${group.join("  <->  ")}`));
}

const clashing = {
  "two files that differ only in case": [["docs/Guide.md", "docs/guide.md"], ["docs/Guide.md", "docs/guide.md"]],
  "two folders, reported once and not once per file inside": [
    ["src/Story/a.ts", "src/story/a.ts", "src/story/b.ts"],
    ["src/Story/", "src/story/"],
  ],
  "two modules without the extension": [["src/Roadmap.tsx", "src/roadmap.ts"], ["src/Roadmap.tsx", "src/roadmap.ts"]],
  "a module and a folder an import cannot tell apart": [
    ["src/Story.tsx", "src/story/index.ts"],
    ["src/Story.tsx", "src/story/"],
  ],
  "sigma and final sigma": [["σ.md", "ς.md"], ["ς.md", "σ.md"]],
  "sharp s and ss": [["ss.md", "ß.md"], ["ss.md", "ß.md"]],
  "long s and s": [["s.md", "ſ.md"], ["s.md", "ſ.md"]],
  "the fi ligature and fi": [["fi.md", "ﬁ.md"], ["fi.md", "ﬁ.md"]],
};

for (const [name, [files, group]] of Object.entries(clashing)) {
  test(`fails on ${name}`, (t) => assertClashes(run(repo(t, files)), [group]));
}

test("names that stay apart pass", (t) => {
  const files = ["a/x.ts", "a/x.tsx", "b/x.ts", "a/Roadmap.tsx", "a/roadmap-data.ts", "a/Logo.svg", "a/logo.ts"];
  const result = run(repo(t, files));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /ok \(7 files\)/);
});

test("run from a subfolder it still checks the whole repository", (t) => {
  const dir = repo(t, ["docs/Guide.md", "docs/guide.md", "src/a.ts"]);
  mkdirSync(join(dir, "src"));
  assertClashes(run(join(dir, "src")), [["docs/Guide.md", "docs/guide.md"]]);
});

test("run through a symlink it still checks", (t) => {
  const link = join(tempDir(t), "check.mjs");
  symlinkSync(script, link);
  assertClashes(run(repo(t, ["Guide.md", "guide.md"]), link), [["Guide.md", "guide.md"]]);
});

test("fails when git lists no files", (t) => {
  const result = run(repo(t, []));
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /nothing was checked/);
});
