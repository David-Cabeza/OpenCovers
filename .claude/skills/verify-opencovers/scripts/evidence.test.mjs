// What the evidence must never say, and what the map must refuse. `node --test`, run by the root `pnpm test`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { gitState, openRecorrido } from "./evidence.mjs";
import { classify, globRegExp, problems } from "./map.mjs";

const folders = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

function repository() {
  const root = mkdtempSync(path.join(tmpdir(), "evidence-"));
  folders.push(root);
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args]);
  git("init", "-q");
  writeFileSync(path.join(root, ".gitignore"), ".audit/\n");
  git("add", ".");
  git("commit", "-q", "-m", "one");
  return { root, git, dir: path.join(root, ".audit/walk") };
}

const read = (dir) => JSON.parse(readFileSync(path.join(dir, "recorrido.json"), "utf8"));
const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

function walk({ root, dir }, { served = gitState(root), ok = true, ...options } = {}) {
  const evidence = openRecorrido({ dir, root, funcion: "f", served, ...options });
  evidence.step("see it", ok, ok ? "seen\n" : "not seen\n", "txt");
  return evidence.close(ok);
}

test("a walk on a clean commit names it and carries the sha256 of every file", () => {
  const repo = repository();
  const result = walk(repo, { notTested: ["the rest"] });
  const record = read(repo.dir);
  assert.deepEqual(Object.keys(record), ["commit", "limpio", "skill", "funcion", "empezado", "acabado", "resultado", "pasos", "no_probado"]);
  assert.equal(record.commit, gitState(repo.root).commit);
  assert.equal(record.limpio, true);
  assert.equal(record.resultado, "pasa");
  assert.deepEqual(record.no_probado, ["the rest"]);
  assert.equal(record.pasos[0].sha256, sha(path.join(repo.dir, record.pasos[0].captura)));
  assert.equal(result.sha256, sha(path.join(repo.dir, "recorrido.json")));
});

test("uncommitted work is not clean, whether it was there before or appeared during the walk", () => {
  const before = repository();
  writeFileSync(path.join(before.root, "new.txt"), "x");
  walk(before);
  assert.equal(read(before.dir).limpio, false);

  const during = repository();
  const evidence = openRecorrido({ dir: during.dir, root: during.root, funcion: "f", served: gitState(during.root) });
  writeFileSync(path.join(during.root, "new.txt"), "x");
  evidence.close(true);
  assert.equal(read(during.dir).limpio, false);
});

test("servers started from another commit, or from uncommitted work, are not evidence of this one", () => {
  const repo = repository();
  const old = gitState(repo.root);
  repo.git("commit", "-q", "--allow-empty", "-m", "two");
  walk(repo, { served: old });
  assert.equal(read(repo.dir).limpio, false);

  const dirty = repository();
  walk(dirty, { served: { ...gitState(dirty.root), limpio: false } });
  assert.equal(read(dirty.dir).limpio, false);
});

test("a failed step, a walk that was killed and a walk without steps all say falla", () => {
  const failed = repository();
  walk(failed, { ok: false });
  assert.equal(read(failed.dir).resultado, "falla");

  const killed = repository();
  openRecorrido({ dir: killed.dir, root: killed.root, funcion: "f", served: gitState(killed.root) }).step("see it", true, "seen\n", "txt");
  assert.equal(read(killed.dir).resultado, "falla");

  const empty = repository();
  openRecorrido({ dir: empty.dir, root: empty.root, funcion: "f", served: gitState(empty.root) }).close(true);
  assert.equal(read(empty.dir).resultado, "falla");
});

test("the passes of a function share one file, name the ones not run, and a later pass does not hide a failure", () => {
  const repo = repository();
  const passes = ["tablet", "phone", "keyboard"];
  walk(repo, { pass: "tablet", passes, notTested: ["English"], ok: false });
  walk(repo, { pass: "phone", passes, notTested: ["English"] });
  const record = read(repo.dir);
  assert.equal(record.resultado, "falla");
  assert.deepEqual(record.no_probado, ["English", "pass not run: keyboard"]);
  assert.deepEqual(record.pasos.map((step) => step.paso), ["tablet: see it", "phone: see it"]);
  assert.equal(new Set(record.pasos.map((step) => step.captura)).size, 2);
});

test("the globs of the map", () => {
  assert.match("a/x.test.ts", globRegExp("**/*.test.{ts,tsx}"));
  assert.match("x.test.tsx", globRegExp("**/*.test.{ts,tsx}"));
  assert.match("src/a/b.ts", globRegExp("src/**"));
  assert.doesNotMatch("src/a/b.ts", globRegExp("src/*"));
  assert.doesNotMatch("apps/web/package.json", globRegExp("*"));
});

const map = {
  mapa: { funciones: { agenda: ["web/agenda/**"] }, no_se_ve: ["**/*.test.tsx", "docs/**"] },
  journeys: { agenda: { journey: "agenda.mjs" } },
  journeyFiles: ["agenda.mjs"],
};

test("a screen the map does not know fails, and the message says what to add", () => {
  const found = problems(map, ["web/agenda/view.tsx", "web/payments/view.tsx", "docs/a.md"]);
  assert.equal(found.length, 1);
  assert.match(found[0], /^web\/payments\/view\.tsx is not in the map\..*add its path to a function under "funciones".*"no_se_ve"/);
});

test("a test beside a screen is not seen, and a function with no walk needs a reason", () => {
  assert.equal(classify(map.mapa, ["web/agenda/view.test.tsx"])[0].unseen, true);
  const files = ["web/agenda/view.tsx"];
  assert.deepEqual(problems(map, files), []);
  assert.match(problems({ ...map, journeys: { agenda: {} } }, files).join("\n"), /exactly one of "journey" and "without"/);
  assert.match(problems({ ...map, journeyFiles: [] }, files).join("\n"), /agenda\.mjs does not exist/);
});
