// The entries waiting in `changes/`, and the program that moves them to CHANGELOG.md. Run with `pnpm test:scripts`.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { problems } from "./changelog.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const INTRO = "# Changelog\n\n## Unreleased\n\nWhere entries wait.\n";
const RELEASED = "\n## 0.1.0\n\n- Released.\n";

test("the entries in changes/ are well written", () => {
  assert.deepEqual(problems(ROOT), []);
});

function repo(t, changelog) {
  const dir = mkdtempSync(join(tmpdir(), "oc-changelog-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "pipe" });
  const write = (file, text) => writeFileSync(join(dir, file), text);
  const commit = (message) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
  };
  mkdirSync(join(dir, "scripts"));
  mkdirSync(join(dir, "changes"));
  mkdirSync(join(dir, "docs"));
  copyFileSync(join(ROOT, "scripts/changelog.mjs"), join(dir, "scripts/changelog.mjs"));
  write("changes/README.md", "How.\n");
  write("docs/adr.md", "Why.\n");
  write("CHANGELOG.md", changelog);
  git("init", "-q", "-b", "main");
  commit("start");
  return {
    git,
    write,
    commit,
    changelog: () => readFileSync(join(dir, "CHANGELOG.md"), "utf8"),
    notes: () => readdirSync(join(dir, "changes")).sort(),
    run: () => spawnSync(process.execPath, [join(dir, "scripts/changelog.mjs")], { encoding: "utf8" }),
    problems: () => problems(dir),
    has: (file) => existsSync(join(dir, file)),
  };
}

function branch(r, name, file, text) {
  r.git("switch", "-q", "-c", name, "main");
  r.write(file, text);
  r.commit(name);
}

test("two branches with an entry each merge cleanly, and the changelog reads as if each had written it there", (t) => {
  const old = "\n- Old entry.\n";
  const r = repo(t, `${INTRO}${old}${RELEASED}`);
  // Named against the order of arrival, so only the history can put them right.
  branch(r, "first", "changes/a-first.md", "- **First** ([why](docs/adr.md)).\n  - A detail.\n");
  branch(r, "second", "changes/b-second.md", "- Second.\n- Second again.\n");
  r.git("switch", "-q", "main");
  r.git("merge", "-q", "--no-ff", "-m", "merge first", "first");
  r.git("merge", "-q", "--no-ff", "-m", "merge second", "second");

  const run = r.run();

  assert.equal(run.status, 0, run.stderr);
  const byHand = "\n- Second.\n- Second again.\n- **First** ([why](docs/adr.md)).\n  - A detail.\n- Old entry.\n";
  assert.equal(r.changelog(), `${INTRO}${byHand}${RELEASED}`);
  assert.deepEqual(r.notes(), ["README.md"]);
});

test("after a version, Unreleased holds no entry and the next ones start its list", (t) => {
  const r = repo(t, `${INTRO}${RELEASED}`);
  r.write("changes/next.md", "- Next.\n");

  assert.equal(r.run().status, 0);

  assert.equal(r.changelog(), `${INTRO}\n- Next.\n${RELEASED}`);
});

test("a badly written entry is named, and nothing is changed or deleted", (t) => {
  const bad = {
    "empty.md": "",
    "prose.md": "Fixed a thing.\n",
    "heading.md": "### Fixed\n\n- A thing.\n",
    "gap.md": "- A thing.\n\n- Another.\n",
    "star.md": "* A thing.\n",
    "indented.md": "  - A thing.\n",
    "link.md": "- See [why](../docs/adr.md).\n",
    "note.txt": "- A thing.\n",
  };
  const r = repo(t, `${INTRO}${RELEASED}`);
  r.write("changes/good.md", "- Good, with `handlers[name](event)`, [a site](https://example.com) and [a part](#upgrading).\n");
  for (const [name, text] of Object.entries(bad)) r.write(`changes/${name}`, text);

  const run = r.run();

  assert.equal(run.status, 1);
  assert.deepEqual([...new Set(r.problems().map((p) => p.match(/^changes\/([\w.-]+)/)[1]))].sort(), Object.keys(bad).sort());
  assert.equal(r.changelog(), `${INTRO}${RELEASED}`);
  assert.ok(r.has("changes/good.md"));
});
