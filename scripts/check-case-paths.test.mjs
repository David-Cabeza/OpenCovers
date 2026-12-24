// Tests for scripts/check-case-paths.mjs. Run with `pnpm test:scripts`.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { caseClashes } from "./check-case-paths.mjs";

const script = fileURLToPath(new URL("./check-case-paths.mjs", import.meta.url));

test("two files that differ only in case fail", () => {
  assert.deepEqual(caseClashes(["docs/Guide.md", "docs/guide.md"]), [["docs/Guide.md", "docs/guide.md"]]);
});

test("two folders that differ only in case fail once, not once per file inside", () => {
  const files = ["src/Story/a.ts", "src/story/a.ts", "src/story/b.ts"];
  assert.deepEqual(caseClashes(files), [["src/Story/", "src/story/"]]);
});

test("two modules that differ only in case without the extension fail", () => {
  assert.deepEqual(caseClashes(["src/Roadmap.tsx", "src/roadmap.ts"]), [["src/Roadmap.tsx", "src/roadmap.ts"]]);
});

test("a module and a folder an import cannot tell apart fail", () => {
  assert.deepEqual(caseClashes(["src/Story.tsx", "src/story/index.ts"]), [["src/Story.tsx", "src/story/"]]);
});

test("names that stay apart pass", () => {
  const files = ["a/x.ts", "a/x.tsx", "b/x.ts", "a/Roadmap.tsx", "a/roadmap-data.ts", "a/Logo.svg", "a/logo.ts"];
  assert.deepEqual(caseClashes(files), []);
});

test("the command fails on a clash in the index, also on a disk that cannot hold both files", () => {
  const dir = mkdtempSync(join(tmpdir(), "check-case-paths-"));
  const git = (args, input) => execFileSync("git", args, { cwd: dir, input, encoding: "utf8" }).trim();
  git(["init", "-q"]);
  const blob = git(["hash-object", "-w", "--stdin"], "x\n");
  for (const path of ["Menu/a.md", "menu/b.md"]) git(["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`]);
  const run = spawnSync("node", [script], { cwd: dir, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Menu\/ {2}<-> {2}menu\//);
  rmSync(dir, { recursive: true });
});
