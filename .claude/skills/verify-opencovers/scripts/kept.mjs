// What a journey checks may not shrink unseen. Two halves, used by verify.mjs: the text of each journey against main
// (`baseCommit` says which of its commits), before anything is started, and the steps each pass really did, after it.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { minimums } from "./map.mjs";

const SKILL = ".claude/skills/verify-opencovers";
const JOURNEYS = `${SKILL}/journeys.json`;
// Why a function that is gone checks nothing any more, by its name: it has no entry left to say it in.
const REMOVED = `${SKILL}/removed.json`;

const git = (root, ...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });

// Vite's parser, from the repository this file is in: a syntax tree, so that a check in a comment or a string is none.
// Loaded only to compare: `down` and `doctor` do not need it.
async function parser() {
  const vite = createRequire(path.join(import.meta.dirname, "../../../../apps/web/package.json")).resolve("vite");
  return (await import(pathToFileURL(vite))).parseSync;
}

/** Calls `visit` on every node of a syntax tree. */
function each(node, visit) {
  if (Array.isArray(node)) return node.forEach((child) => each(child, visit));
  if (!node || typeof node !== "object") return;
  visit(node);
  Object.values(node).forEach((child) => each(child, visit));
}

const called = ({ callee }) => (callee.type === "Identifier" ? callee.name : callee.property?.name);

function isCheck(node, helpers) {
  if (node.type === "ThrowStatement") return true;
  if (node.type !== "CallExpression") return false;
  const name = called(node);
  return name === "need" || name === "expect" || /^waitFor(?!Timeout)/.test(name ?? "") || (node.callee.type === "Identifier" && helpers.has(name));
}

/** The functions of a journey that check something, on their own or through another of them. */
function checkingHelpers(program) {
  const defined = new Map();
  each(program, (node) => {
    if (node.type === "FunctionDeclaration") defined.set(node.id.name, node.body);
    if (node.type === "VariableDeclarator" && /Function/.test(node.init?.type)) defined.set(node.id.name, node.init.body);
  });
  const helpers = new Set();
  for (let before = -1; before < helpers.size; ) {
    before = helpers.size;
    for (const [name, body] of defined) each(body, (node) => isCheck(node, helpers) && helpers.add(name));
  }
  return helpers;
}

/**
 * The `step(` calls of a journey, and its checks: `throw`, `need(`, `expect(`, every `waitFor` but a timeout, and each
 * call to a function of its own that does one of those.
 */
export async function countChecks(code) {
  const parseSync = await parser();
  const { program, errors } = parseSync("journey.mjs", code);
  if (errors.length) throw new Error(errors[0].message);
  const helpers = checkingHelpers(program);
  let steps = 0;
  let checks = 0;
  each(program, (node) => {
    if (node.type === "CallExpression" && called(node) === "step") steps++;
    else if (isCheck(node, helpers)) checks++;
  });
  return { steps, checks };
}

// In CI what is checked out is the union of a pull request with main, or a merge to main: its first parent is main.
// Elsewhere it is where the branch left main, not the tip of main, which may hold what others added since.
export function baseCommit(root, env) {
  if (env.CI) {
    if (env.GITHUB_EVENT_NAME === "pull_request") git(root, "rev-parse", "--verify", "HEAD^2");
    return git(root, "rev-parse", "--verify", "HEAD^1").trim();
  }
  try {
    return git(root, "merge-base", "HEAD", "origin/main").trim();
  } catch {
    return git(root, "merge-base", "HEAD", "main").trim();
  }
}

const passesOf = ({ passes = [""] }) => passes;

/** The passes of a function that CI walks. */
const inCi = (entry) => (entry.local ? [] : (entry.ci_passes ?? passesOf(entry)));

/** How the passes of a function do less than at the base, going by `min`, `passes` and what CI walks. */
function lostPasses(was, is) {
  const lost = [];
  const base = minimums(was);
  const least = minimums(is);
  // A main without minimums leaves only the number of passes to compare.
  const known = Object.keys(base).length > 0;
  const total = (passes, min) => passes.reduce((sum, pass) => sum + (known ? (min[pass] ?? 0) : 1), 0);
  const named = (passes) => passes.map((pass) => pass || "its one pass").join(", ");

  // A pass that is still there does as much as before.
  for (const pass of passesOf(was).filter((pass) => passesOf(is).includes(pass))) {
    if (known && !(least[pass] >= base[pass])) lost.push(`its minimum${pass && ` for ${pass}`} was ${base[pass]} and is ${least[pass] ?? "gone"}`);
    if (inCi(was).includes(pass) && !inCi(is).includes(pass)) lost.push(`CI no longer walks it${pass && ` (${pass})`}`);
  }
  // For one that is gone: all together do as much as before, and the new ones as much as the gone ones did.
  const unit = known ? "steps at least" : "passes";
  for (const [where, before, now] of [["", passesOf(was), passesOf(is)], [" in CI", inCi(was), inCi(is)]]) {
    const gone = before.filter((pass) => !passesOf(is).includes(pass));
    if (!gone.length) continue;
    const added = now.filter((pass) => !passesOf(was).includes(pass));
    if (total(now, least) < total(before, base)) {
      lost.push(`without ${named(gone)} it has ${total(now, least)} ${unit}${where}, main has ${total(before, base)}`);
    } else if (added.length && total(added, least) < total(gone, base)) {
      lost.push(`${named(added)} has ${total(added, least)} ${unit}${where} in place of ${named(gone)}, which had ${total(gone, base)}`);
    }
  }
  return lost;
}

/** The command that gets main, also into a clone of one branch or a shallow one. */
export function fetchMain(root) {
  let shallow = "";
  try {
    if (git(root, "rev-parse", "--is-shallow-repository").trim() === "true") shallow = " --unshallow";
  } catch {
    // Not a repository: the command will say so.
  }
  return `git fetch${shallow} origin +main:refs/remotes/origin/main`;
}

/**
 * `problems`: what a journey checks less than at the base, without a `fewer` written since. `changed`: the functions
 * whose journey file is not the one of the base. `notCompared`: why nothing was compared, on a computer that has no
 * main to compare with; in CI that is a problem.
 */
export async function compare(root, env = process.env) {
  let base;
  let before;
  try {
    base = baseCommit(root, env);
    before = JSON.parse(git(root, "show", `${base}:${JOURNEYS}`));
  } catch (e) {
    const why = String(e.stderr || e.message).trim().split("\n")[0];
    const at = base ? ` (at ${base.slice(0, 8)})` : "";
    if (env.CI) {
      return { problems: [`journeys cannot be compared with main${at}. In CI the checkout needs the commit and its parents (fetch-depth: 2): ${why}`], changed: new Set() };
    }
    // With a base that has no journeys.json, the branch left a main that is too old.
    const fix = base ? `${fetchMain(root)} && git merge origin/main` : fetchMain(root);
    const notCompared = `the journeys were NOT compared with main${at}, so only "min" holds them: ${why}. To compare, run: ${fix}`;
    return { problems: [], notCompared, changed: new Set() };
  }
  const after = JSON.parse(readFileSync(path.join(root, JOURNEYS), "utf8"));
  const file = (journey) => `${SKILL}/scripts/journeys/${journey}`;
  const now = (journey) => (journey && existsSync(path.join(root, file(journey))) ? readFileSync(path.join(root, file(journey)), "utf8") : null);
  const changed = new Set();
  for (const [name, { journey }] of Object.entries(after)) {
    const was = before[name]?.journey;
    if (journey && (!was || git(root, "show", `${base}:${file(was)}`) !== now(journey))) changed.add(name);
  }
  const removed = existsSync(path.join(root, REMOVED)) ? JSON.parse(readFileSync(path.join(root, REMOVED), "utf8")) : {};
  const removedBefore = git(root, "ls-tree", "--name-only", base, "--", REMOVED) ? JSON.parse(git(root, "show", `${base}:${REMOVED}`)) : {};
  const problems = [];
  for (const [name, was] of Object.entries(before)) {
    if (!was.journey) continue;
    // A function under a new name is the one that walks the same journey.
    const key = after[name] ? name : (Object.keys(after).find((other) => !before[other] && after[other].journey === was.journey) ?? name);
    const is = after[key] ?? {};
    const code = now(is.journey);
    const lost = [];
    if (!is.journey) lost.push(`main walks it with ${was.journey}, and this branch does not walk it`);
    else if (code === null) lost.push(`its journey ${is.journey} is gone`);
    else {
      try {
        const old = await countChecks(git(root, "show", `${base}:${file(was.journey)}`));
        const counted = await countChecks(code);
        for (const what of ["steps", "checks"]) if (counted[what] < old[what]) lost.push(`${is.journey} has ${counted[what]} ${what}, main has ${old[what]}`);
      } catch (e) {
        lost.push(`${is.journey} cannot be read: ${e.message}`);
      }
      lost.push(...lostPasses(was, is));
    }
    const [why, whyBefore] = after[key] ? [is.fewer, was.fewer] : [removed[name], removedBefore[name]];
    const allowed = typeof why === "string" && why.trim() && why !== whyBefore;
    if (lost.length && !allowed) {
      const how = after[key] ? `say why in "fewer" of "${key}" in ${JOURNEYS}` : `write "${name}": "<why>" in ${REMOVED}`;
      const renamed = key === name ? "" : ` (${name} on main)`;
      problems.push(`${key}${renamed} checks less than main: ${lost.join("; ")}. If that is right, ${how}, in this branch`);
    }
  }
  return { problems, changed };
}

/** The `recorrido.json` of a function, or null. */
export function recorrido(folder) {
  try {
    return JSON.parse(readFileSync(path.join(folder, "recorrido.json"), "utf8"));
  } catch {
    return null;
  }
}

const passed = (record) => record?.pasos.filter((step) => step.resultado === "pasa").length ?? 0;

/**
 * For a pass that ended with exit 0, given the `recorrido.json` from before and after it: `failed` says why it did not
 * do its walk, `note` that its minimum has fallen behind.
 */
export function walked(before, after, minimum) {
  if (!after) return { failed: "it left no recorrido.json" };
  if (after.resultado !== "pasa" && (before?.resultado ?? "pasa") === "pasa") return { failed: "its recorrido.json does not say pasa" };
  const done = passed(after) - passed(before);
  if (!(done >= minimum)) return { failed: `it did ${done} steps and its minimum in journeys.json is ${minimum ?? "missing"}` };
  return done > minimum ? { note: `it did ${done} steps and its minimum is ${minimum}: raise it in journeys.json` } : {};
}
