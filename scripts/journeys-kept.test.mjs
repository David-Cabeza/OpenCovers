// Proves kept.mjs of the verify-opencovers skill, and that verify.sh run uses it, on throwaway repositories. It is here, and not beside the skill,
// because CI runs the tests of scripts/.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { compare, countChecks, walked } from "../.claude/skills/verify-opencovers/scripts/kept.mjs";
import { problems } from "../.claude/skills/verify-opencovers/scripts/map.mjs";

const SKILL = ".claude/skills/verify-opencovers";
const WALK = `await run("a", async ({ page, step }) => {
  await step("open", async () => page.getByRole("heading").waitFor());
  await step("read", async () => need(await page.title(), "no title"));
});
`;
const ENTRIES = {
  service: { journey: "a.mjs", min: { tablet: 3, phone: 3 }, passes: ["tablet", "phone"] },
  agenda: { journey: "b.mjs", min: 4, local: true },
};

const made = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const folder = () => {
  made.push(realpathSync(mkdtempSync(path.join(tmpdir(), "oc-kept-"))));
  return made.at(-1);
};

const git = (dir, ...args) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

/** Writes files of the skill; `null` removes one. */
function write(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, SKILL, name);
    mkdirSync(path.dirname(file), { recursive: true });
    if (content === null) rmSync(file);
    else writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
}

function commit(dir, files) {
  write(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "c");
}

/** A repository on main, then on a branch of it. */
function repo(entries = ENTRIES, files = {}) {
  const dir = folder();
  git(dir, "init", "-q", "-b", "main");
  commit(dir, { "journeys.json": entries, "scripts/journeys/a.mjs": WALK, "scripts/journeys/b.mjs": WALK, ...files });
  git(dir, "switch", "-q", "-c", "branch");
  return dir;
}

const entries = (service, agenda = {}) => ({ service: { ...ENTRIES.service, ...service }, agenda: { ...ENTRIES.agenda, ...agenda } });
const onComputer = async (dir) => (await compare(dir, {})).problems.join("\n");
const oneStep = WALK.replace(/^ {2}await step\("read".*\n/m, "");

test("counts steps and checks, but none in a comment, a string or a timeout", async () => {
  const code = `${WALK}// await step("x", () => need(a));\nconst s = "throw waitFor(";\nawait page.waitForTimeout(1);\n`;
  assert.deepEqual(await countChecks(code), { steps: 2, checks: 2 });
});

test("counts each call to a function of the journey that checks, however deep", async () => {
  const helpers = `const saved = async (ok) => need(ok);\nasync function both() { await saved(1); }\nconst plain = () => 1;\n`;
  assert.deepEqual(await countChecks(helpers), { steps: 0, checks: 2 });
  assert.deepEqual(await countChecks(`${helpers}await both();\nawait saved(2);\nplain();\n`), { steps: 0, checks: 4 });
});

test("an untouched branch passes", async () => assert.equal(await onComputer(repo()), ""));

for (const [name, files, said] of [
  ["a step taken out", { "scripts/journeys/a.mjs": oneStep }, /1 steps, main has 2/],
  ["a step that keeps its name and loses its waitFor", { "scripts/journeys/a.mjs": WALK.replace("page.getByRole(\"heading\").waitFor()", "page") }, /1 checks, main has 2/],
  ["a check commented out", { "scripts/journeys/a.mjs": WALK.replace('await step("read"', '//await step("read"') }, /1 steps, main has 2/],
  ["an empty journey", { "scripts/journeys/a.mjs": "" }, /0 steps, main has 2/],
  ["a journey that does not parse", { "scripts/journeys/a.mjs": "await run(" }, /cannot be read/],
  ["a journey removed", { "scripts/journeys/a.mjs": null }, /a\.mjs is gone/],
  ["its entry removed", { "journeys.json": { agenda: ENTRIES.agenda } }, /main walks it with a\.mjs, and this branch does not walk it/],
  ["a lower minimum", { "journeys.json": entries({ min: { tablet: 2, phone: 3 } }) }, /minimum for tablet was 3 and is 2/],
  ["a pass removed", { "journeys.json": entries({ passes: ["tablet"], min: { tablet: 3 } }) }, /without phone it has 3 steps at least, main has 6/],
  ["a journey that CI stops walking", { "journeys.json": entries({ local: true }) }, /CI no longer walks it \(phone\)/],
]) {
  test(`red: ${name}`, async () => {
    const dir = repo();
    write(dir, files);
    assert.match(await onComputer(dir), said);
  });
}

test("green: less, with a fewer written in this branch", async () => {
  const dir = repo();
  commit(dir, { "scripts/journeys/a.mjs": oneStep, "journeys.json": entries({ min: { tablet: 2, phone: 2 }, fewer: "the title step moved to the component tests" }) });
  assert.equal(await onComputer(dir), "");
});

test("red: a fewer that main already had allows nothing else", async () => {
  const dir = repo(entries({ fewer: "an older cut" }));
  commit(dir, { "scripts/journeys/a.mjs": oneStep });
  assert.match(await onComputer(dir), /1 steps, main has 2/);
});

test("green: more steps and checks ask for no permission", async () => {
  const dir = repo();
  commit(dir, { "scripts/journeys/a.mjs": WALK.replace("  await step(\"read\"", "  await step(\"new\", async () => page.waitForURL(\"/\"));\n  await step(\"read\"") });
  assert.equal(await onComputer(dir), "");
});

test("a branch behind main is not red for what main added since", async () => {
  const dir = repo();
  git(dir, "switch", "-q", "main");
  commit(dir, { "scripts/journeys/a.mjs": `${WALK}${WALK}` });
  git(dir, "switch", "-q", "branch");
  assert.equal(await onComputer(dir), "");
});

test("the functions whose journey file changed are named", async () => {
  const dir = repo();
  commit(dir, { "scripts/journeys/b.mjs": `${WALK}\n` });
  assert.deepEqual([...(await compare(dir, {})).changed], ["agenda"]);
});

// What CI checks out: main has moved on, and the branch is merged into it.
function merged(branchFiles) {
  const dir = repo();
  commit(dir, branchFiles);
  git(dir, "switch", "-q", "main");
  commit(dir, { "scripts/journeys/b.mjs": `${WALK}${WALK}` });
  git(dir, "merge", "-q", "--no-ff", "-m", "union", "branch");
  return dir;
}

function shallow(origin, depth) {
  const dir = folder();
  execFileSync("git", ["clone", "-q", `--depth=${depth}`, "--branch", "main", pathToFileURL(origin).href, dir], { stdio: "ignore" });
  return dir;
}

for (const event of ["pull_request", "push"]) {
  const env = { CI: "true", GITHUB_EVENT_NAME: event };
  test(`in CI on a ${event}, the first parent is main`, async () => {
    assert.deepEqual((await compare(shallow(merged({}), 2), env)).problems, []);
    assert.match((await compare(shallow(merged({ "scripts/journeys/a.mjs": oneStep }), 2), env)).problems.join(), /1 steps, main has 2/);
  });

  test(`red: in CI on a ${event} with one commit there is no main to compare with`, async () => {
    assert.match((await compare(shallow(merged({}), 1), env)).problems.join(), /cannot be compared with main.*fetch-depth: 2/);
  });
}

test("red: a pull request checked out without main merged in", async () => {
  const dir = repo();
  commit(dir, { "scripts/journeys/a.mjs": oneStep });
  commit(dir, {});
  assert.match((await compare(dir, { CI: "true", GITHUB_EVENT_NAME: "pull_request" })).problems.join(), /cannot be compared with main/);
});

const record = (passed, resultado = "pasa") => ({ resultado, pasos: Array.from({ length: passed }, () => ({ resultado: "pasa" })) });

test("a pass is judged by the steps it added to its recorrido", () => {
  assert.deepEqual(walked(null, record(3), 3), {});
  assert.deepEqual(walked(record(3), record(6), 3), {});
  assert.match(walked(null, null, 3).failed, /no recorrido\.json/);
  assert.match(walked(null, record(2), 3).failed, /did 2 steps and its minimum in journeys\.json is 3/);
  assert.match(walked(record(3), record(3), 3).failed, /did 0 steps/);
  assert.match(walked(null, record(3), undefined).failed, /minimum in journeys\.json is missing/);
  assert.match(walked(null, record(9, "falla"), 3).failed, /does not say pasa/);
  assert.match(walked(record(3), record(9, "falla"), 3).failed, /does not say pasa/);
  // The second pass of a function whose first one failed is judged by its own steps.
  assert.deepEqual(walked(record(2, "falla"), record(5, "falla"), 3), {});
  assert.match(walked(null, record(4), 3).note, /did 4 steps and its minimum is 3/);
});

test("the map asks for a minimum for each pass of each journey", () => {
  const map = (entry) => ({
    mapa: { funciones: { service: ["a"] }, no_se_ve: [] },
    journeys: { service: entry },
    journeyFiles: [entry.journey],
  });
  const said = (entry) => problems(map(entry), ["a"]).join();
  assert.equal(said({ journey: "a.mjs", min: 3 }), "");
  assert.equal(said({ journey: "a.mjs", passes: ["x", "y"], min: { x: 1, y: 2 } }), "");
  assert.match(said({ journey: "a.mjs" }), /needs "min": <steps>/);
  assert.match(said({ journey: "a.mjs", min: 0 }), /needs "min"/);
  assert.match(said({ journey: "a.mjs", passes: ["x", "y"], min: { x: 1 } }), /needs "min": \{"x": <steps>, "y": <steps>\}/);
});

test("a function that is removed says why in removed.json, and the map still refuses a name it does not have", async () => {
  const dir = repo();
  write(dir, { "journeys.json": { agenda: ENTRIES.agenda }, "scripts/journeys/a.mjs": null });
  assert.match(await onComputer(dir), /write "service": "<why>" in \.claude\/skills\/verify-opencovers\/removed\.json/);
  write(dir, { "removed.json": { service: "the service screen is gone" } });
  assert.equal(await onComputer(dir), "");
  const map = (service) => ({ mapa: { funciones: { agenda: ["a"] }, no_se_ve: [] }, journeys: { agenda: { journey: "b.mjs", min: 4 }, service }, journeyFiles: ["b.mjs"] });
  for (const service of [{ fewer: "gone" }, { without: "no screen" }, {}]) {
    assert.match(problems(map(service), ["a"]).join(), /journeys\.json names "service"/);
  }
});

test("red: the reason for a removed function has to be written in the branch", async () => {
  const dir = repo(ENTRIES, { "removed.json": { service: "an older cut" } });
  write(dir, { "journeys.json": { agenda: ENTRIES.agenda } });
  assert.match(await onComputer(dir), /service checks less than main/);
  write(dir, { "removed.json": { service: "  " } });
  assert.match(await onComputer(dir), /service checks less than main/);
  write(dir, { "removed.json": { service: "gone for good" } });
  assert.equal(await onComputer(dir), "");
});

test("a function under a new name with the same journey passes, and is still compared", async () => {
  const renamed = (service = {}) => ({ booking: { ...ENTRIES.service, ...service }, agenda: ENTRIES.agenda });
  const dir = repo();
  write(dir, { "journeys.json": renamed() });
  assert.equal(await onComputer(dir), "");
  write(dir, { "scripts/journeys/a.mjs": oneStep });
  assert.match(await onComputer(dir), /^booking \(service on main\) checks less than main: a\.mjs has 1 steps.*"fewer" of "booking"/);
  write(dir, { "journeys.json": renamed({ fewer: "the title step is gone" }) });
  assert.equal(await onComputer(dir), "");
});

/** A function walked once, on a main with or without its minimum, then as the branch has it. */
async function walkedAs(main, branch) {
  const dir = repo({ service: { journey: "a.mjs", ...main } });
  write(dir, { "journeys.json": { service: { journey: "a.mjs", ...branch } } });
  return onComputer(dir);
}
const two = (x, y, more = {}) => ({ passes: ["x", "y"], min: { x, y }, ...more });
const one = { min: 10 };

test("a pass may be gained, split or merged when in all no less is done, in CI too", async () => {
  assert.equal(await walkedAs(one, two(10, 30, { ci_passes: ["x"] })), "");
  assert.equal(await walkedAs(one, two(5, 5)), "");
  assert.equal(await walkedAs(two(10, 10), { passes: ["x"], min: { x: 20 } }), "");
  // A main without minimums: the passes are all there is to count.
  assert.equal(await walkedAs({}, two(7, 36, { ci_passes: ["x"] })), "");
});

test("red: a pass changed for a shorter one, less in all, or less in CI", async () => {
  const tablet = two(10, 10);
  const other = (x, z, more = {}) => ({ passes: ["x", "z"], min: { x, z }, ...more });
  assert.match(await walkedAs(tablet, other(10, 5)), /without y it has 15 steps at least, main has 20/);
  assert.match(await walkedAs(tablet, other(15, 5)), /z has 5 steps at least in place of y, which had 10/);
  assert.match(await walkedAs(one, two(4, 5)), /without its one pass it has 9 steps at least, main has 10/);
  assert.match(await walkedAs(one, two(10, 30, { ci_passes: [] })), /without its one pass it has 0 steps at least in CI, main has 10/);
  assert.match(await walkedAs(one, two(5, 30, { ci_passes: ["x"] })), /5 steps at least in CI, main has 10/);
  assert.match(await walkedAs(one, two(10, 30, { local: true })), /in CI, main has 10/);
  assert.match(await walkedAs(tablet, { ...tablet, ci_passes: ["x"] }), /CI no longer walks it \(y\)/);
  assert.match(await walkedAs({}, two(7, 36, { ci_passes: [] })), /without its one pass it has 0 passes in CI, main has 1/);
});

test("a computer with no main is warned and given a command that works, also from a clone of one branch", async () => {
  const origin = repo();
  commit(origin, {});
  commit(origin, {});
  for (const depth of [[], ["--depth=1"]]) {
    const dir = folder();
    execFileSync("git", ["clone", "-q", ...depth, "--single-branch", "--branch", "branch", pathToFileURL(origin).href, dir], { stdio: "ignore" });
    const { problems: found, notCompared } = await compare(dir, {});
    assert.deepEqual(found, []);
    assert.match(notCompared, /^the journeys were NOT compared with main, so only "min" holds them: .+\. To compare, run: git fetch/);
    execFileSync("sh", ["-c", notCompared.split("To compare, run: ")[1]], { cwd: dir, stdio: "ignore" });
    write(dir, { "scripts/journeys/a.mjs": oneStep });
    assert.match(await onComputer(dir), /1 steps, main has 2/);
  }
});

test("a branch that left a main with no journeys.json is told to merge main", async () => {
  const dir = folder();
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(path.join(dir, "README"), "");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "before the skill");
  git(dir, "switch", "-q", "-c", "branch");
  commit(dir, { "journeys.json": ENTRIES, "scripts/journeys/a.mjs": WALK, "scripts/journeys/b.mjs": WALK });
  assert.match((await compare(dir, {})).notCompared, /\(at [0-9a-f]{8}\).*&& git merge origin\/main$/);
});

// verify.sh run itself, on a repository where the database, the servers, pnpm and the screens are stand-ins.
const ROOT = path.join(import.meta.dirname, "..");
const INSTANCE = `import path from "node:path";
export const ROOT = path.join(import.meta.dirname, "../../../..");
export const FOLDER = 1;
export const STATE = path.join(ROOT, ".audit/state");
export const STATE_FILE = path.join(STATE, "instance.json");
export const PORTS = { owner: 0, api: 1, web: 2 };
export const DB = "none";
export const DB_PORT = 3;
export const dbUrl = () => "";
export const listening = async (port) => port === DB_PORT;
export const query = async () => [];
export const readState = () => null;
export const findOwner = async () => null;
`;
// What a journey of the stand-in does instead of a screen: it adds its passed steps to the recorrido of its function.
const HARNESS = `import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readMap } from "./map.mjs";
export async function walk(body) {
  const journey = path.basename(process.argv[1]);
  const [funcion] = Object.entries(readMap().journeys).find(([, entry]) => entry.journey === journey);
  const file = path.join(process.env.VERIFY_EVIDENCE, funcion, "recorrido.json");
  mkdirSync(path.dirname(file), { recursive: true });
  let record = { funcion, resultado: "pasa", limpio: true, pasos: [] };
  try {
    record = JSON.parse(readFileSync(file, "utf8"));
  } catch {}
  await body(async () => record.pasos.push({ resultado: "pasa" }));
  writeFileSync(file, JSON.stringify(record));
}
`;
/** Three steps, the last one only on the passes that are not named in `skips`. */
const journey = (skips = "none") => `import { walk } from "../walk.mjs";
await walk(async (step) => {
  await step("one");
  await step("two");
  if (process.argv[2] !== "${skips}") await step("three");
});
`;

function instance(journeys, files) {
  const dir = folder();
  const put = (file, content = "") => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), content, { mode: 0o755 });
  };
  git(dir, "init", "-q", "-b", "main");
  for (const file of ["verify.mjs", "kept.mjs", "map.mjs", "evidence.mjs"]) {
    put(`${SKILL}/scripts/${file}`, readFileSync(path.join(ROOT, SKILL, "scripts", file)));
  }
  put(`${SKILL}/scripts/instance.mjs`, INSTANCE);
  put(`${SKILL}/scripts/walk.mjs`, HARNESS);
  put(`${SKILL}/scripts/web.mjs`, "console.log(`web ready on ${process.env.WEB_PORT}`);\nsetInterval(() => {}, 1000);\n");
  put(`${SKILL}/mapa.json`, JSON.stringify({ funciones: {}, no_se_ve: [] }));
  put("apps/api/src/index.ts", "console.log(`listening on port ${process.env.PORT} `);\nsetInterval(() => {}, 1000);\n");
  put("apps/web/package.json", "{}");
  put("bin/pnpm", "#!/bin/sh\nexit 0\n");
  put(".gitignore", ".audit/\nnode_modules\n");
  mkdirSync(path.join(dir, "apps/web/node_modules"), { recursive: true });
  mkdirSync(path.join(dir, "apps/api/node_modules"), { recursive: true });
  symlinkSync(path.join(ROOT, "apps/web/node_modules/vite"), path.join(dir, "apps/web/node_modules/vite"));
  symlinkSync(path.join(ROOT, "apps/api/node_modules/tsx"), path.join(dir, "apps/api/node_modules/tsx"));
  commit(dir, { "journeys.json": journeys, ...files });
  return dir;
}

/** `verify.sh run`, with no variable of the machine that runs this test but what it needs. */
function verifyRun(dir, env = {}) {
  const { PATH, HOME, TMPDIR = tmpdir() } = process.env;
  const run = spawnSync(process.execPath, [path.join(dir, SKILL, "scripts/verify.mjs"), "run"], {
    cwd: dir,
    env: { PATH: `${path.join(dir, "bin")}${path.delimiter}${PATH}`, HOME, TMPDIR, ...env },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status: run.status, output: run.stdout + run.stderr };
}

const PASSES = { service: { journey: "a.mjs", passes: ["tablet", "phone"], min: { tablet: 3, phone: 2 } } };

test("verify.sh run stops before it starts when a journey checks less than main", () => {
  const dir = instance(PASSES, { "scripts/journeys/a.mjs": journey("phone") });
  git(dir, "switch", "-q", "-c", "branch");
  write(dir, { "scripts/journeys/a.mjs": journey("phone").replace('  await step("two");\n', "") });
  const { status, output } = verifyRun(dir);
  assert.equal(status, 1, output);
  assert.match(output, /service checks less than main: a\.mjs has 2 steps, main has 3/);
  assert.doesNotMatch(output, /^(ok|FAIL|stopped|staff app)/m);
});

test("verify.sh run holds each pass to its own minimum", () => {
  const green = verifyRun(instance(PASSES, { "scripts/journeys/a.mjs": journey("phone") }));
  assert.equal(green.status, 0, green.output);
  assert.match(green.output, /^ok {3}a tablet\nok {3}a phone$/m);
  const short = verifyRun(instance(PASSES, { "scripts/journeys/a.mjs": journey("tablet") }));
  assert.equal(short.status, 1, short.output);
  assert.match(short.output, /^FAIL a tablet: it did 2 steps and its minimum in journeys\.json is 3\nok {3}a phone$/m);
});

test("verify.sh run in CI walks a local journey that the branch changed, and no other local one", () => {
  const local = (file) => ({ journey: file, min: 3, local: true });
  const dir = instance({ changed: local("a.mjs"), untouched: local("b.mjs") }, { "scripts/journeys/a.mjs": journey(), "scripts/journeys/b.mjs": journey() });
  commit(dir, { "scripts/journeys/a.mjs": `${journey()}\n` });
  const { status, output } = verifyRun(dir, { CI: "true" });
  assert.equal(status, 0, output);
  assert.match(output, /^ok {3}a\nskip b \(walked locally, not in CI\)$/m);
});

test("verify.sh run on a computer with no main says so twice, walks, and still holds the minimum", () => {
  const dir = instance(PASSES, { "scripts/journeys/a.mjs": journey("tablet") });
  git(dir, "switch", "-q", "-c", "branch");
  git(dir, "branch", "-q", "-D", "main");
  const { status, output } = verifyRun(dir);
  assert.equal(status, 1, output);
  assert.equal(output.match(/^WARNING: the journeys were NOT compared with main/gm)?.length, 2, output);
  assert.match(output, /^FAIL a tablet: it did 2 steps/m);
});
