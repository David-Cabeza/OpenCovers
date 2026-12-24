// scripts/test-turn.mjs, run through the real `pnpm test` lines of the root and of apps/api, in two or three throwaway
// copies of a workspace whose battery only sleeps. Every case uses a port of its own.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

const ROOT = resolve(import.meta.dirname, "..");
const manifest = (path) => JSON.parse(readFileSync(join(ROOT, path), "utf8"));

const BATTERY = `
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
const { LOG, NAME = "?", SECONDS = "1", EXIT = "0", STRAY } = process.env;
const alive = (pid) => /^[^Z]/.test(spawnSync("ps", ["-o", "state=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim());
const events = () => { try { return readFileSync(LOG, "utf8").trim().split("\\n").map(JSON.parse); } catch { return []; } };
const idle = (detached) => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached });
const log = (event, more) => appendFileSync(LOG, JSON.stringify({ event, name: NAME, at: Date.now(), ...more }) + "\\n");
const others = events().filter((e) => e.event === "start").flatMap((e) => e.pids).filter(alive);
const worker = idle(false);
worker.unref();
let stray;
if (STRAY) { stray = idle(STRAY === "detached"); stray.unref(); }
log("start", { pids: [process.pid, worker.pid], others, stray: stray?.pid, args: process.argv.slice(2) });
console.log("battery output");
console.error("battery warning");
setTimeout(() => { worker.kill(); log("end"); process.exit(Number(EXIT)); }, Number(SECONDS) * 1000);
`;

const work = mkdtempSync(join(tmpdir(), "oc-test-turn-"));

function makeCopy(name) {
  const dir = join(work, name);
  mkdirSync(join(dir, "scripts"), { recursive: true });
  mkdirSync(join(dir, "apps/api"), { recursive: true });
  copyFileSync(join(ROOT, "scripts/test-turn.mjs"), join(dir, "scripts/test-turn.mjs"));
  const { packageManager, scripts } = manifest("package.json");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, private: true, packageManager, scripts: { test: scripts.test } }));
  writeFileSync(join(dir, "pnpm-workspace.yaml"), 'packages:\n  - "apps/*"\n');
  const api = manifest("apps/api/package.json").scripts.test.replace("vitest run", "node battery.mjs");
  writeFileSync(join(dir, "apps/api/package.json"), JSON.stringify({ name: "api", scripts: { test: api } }));
  writeFileSync(join(dir, "apps/api/battery.mjs"), BATTERY);
  return dir;
}

const [a, b, c] = ["copy-a", "copy-b", "copy-c"].map(makeCopy);

const freePort = () =>
  new Promise((done) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });

let port;
let log;
let runs = [];
let cases = 0;

const events = () => {
  try {
    return readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
  } catch {
    return [];
  }
};
const find = (event, name) => events().find((e) => e.event === event && e.name === name);

const table = () =>
  spawnSync("ps", ["-A", "-o", "pid=,ppid=,state=,command="], { encoding: "utf8" })
    .stdout.split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/))
    .filter(Boolean)
    .map(([, pid, ppid, state, command]) => ({ pid: Number(pid), ppid: Number(ppid), state, command }));

const alive = (pid) => table().some((p) => p.pid === pid && !p.state.startsWith("Z"));

function tree(pid) {
  const all = table();
  const found = all.filter((p) => p.pid === pid);
  for (let i = 0; i < found.length; i++) found.push(...all.filter((p) => p.ppid === found[i].pid));
  return found;
}

async function until(what, check, ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = check();
    if (value) return value;
    await sleep(50);
  }
  assert.fail(`timed out waiting for ${what}\n${runs.map((r) => `--- ${r.name}\n${r.stdout}${r.stderr}`).join("\n")}`);
}

/** `pnpm test` (or another command) in a copy, as its own process group so that a signal to the group is what a terminal's Ctrl-C does. */
function test(dir, { name, seconds = 1, env = {}, command = "pnpm", args = ["test"] }) {
  const base = { ...process.env };
  for (const key of ["CI", "OPENCOVERS_TEST_TURN", "OPENCOVERS_TEST_TURN_TOKEN"]) delete base[key];
  const child = spawn(command, args, {
    cwd: dir,
    detached: true,
    env: {
      ...base,
      pnpm_config_verify_deps_before_run: "false",
      OPENCOVERS_TEST_TURN_PORT: String(port),
      LOG: log,
      NAME: name,
      SECONDS: String(seconds),
      ...env,
    },
  });
  const run = { name, child, stdout: "", stderr: "" };
  child.stdout.on("data", (chunk) => (run.stdout += chunk));
  child.stderr.on("data", (chunk) => (run.stderr += chunk));
  child.on("close", (code, signal) => (run.result = { code, signal }));
  runs.push(run);
  return run;
}

const started = (name) => until(`${name} to start`, () => find("start", name));
const waiting = (run) => until(`${run.name} to wait`, () => run.stderr.includes("test turn: waiting for"));
const dead = (pids) => until(`${pids} to die`, () => pids.every((pid) => !alive(pid)), 5000);

/** The run of `name` was cut short: its battery is gone and never got to its end. */
async function stopped(name) {
  await dead(find("start", name).pids);
  assert.equal(find("end", name), undefined, `the battery of ${name} ran to its end`);
}

/** Puts what a run was told on the report, so a CI log shows it. */
const report = (t, run) => {
  for (const line of run.stderr.split("\n").filter((l) => l.startsWith("test turn:"))) t.diagnostic(`${run.name} run printed "${line}"`);
};

const ended = (run) => until(`${run.name} to end`, () => run.result, 30_000);

async function passes(run) {
  assert.deepEqual(await ended(run), { code: 0, signal: null }, run.stdout + run.stderr);
}

/** `second` started after `first` ended, and found none of the earlier batteries' processes alive. */
function oneAfterTheOther(first, second) {
  assert.ok(find("start", second).at >= find("end", first).at, `${second} started before ${first} ended`);
  assert.deepEqual(find("start", second).others, []);
}

describe("one test run at a time", { timeout: 300_000 }, () => {
  before(async () => {
    // The first `pnpm test` of a copy writes pnpm's state file; do it outside the cases.
    port = await freePort();
    log = join(work, "warm-up.log");
    for (const dir of [a, b, c]) await passes(test(dir, { name: dir, seconds: 0 }));
  });
  afterEach(() => {
    // The group takes what `pnpm test` left behind if it was killed; the holder then ends its own.
    for (const run of runs) {
      for (const p of tree(run.child.pid)) spawnSync("kill", ["-9", String(p.pid)]);
      spawnSync("kill", ["-9", "--", `-${run.child.pid}`]);
    }
    for (const event of events()) {
      for (const pid of [...(event.pids ?? []), event.stray].filter(Boolean)) if (alive(pid)) process.kill(pid, "SIGKILL");
    }
    runs = [];
  });
  after(() => rmSync(work, { recursive: true, force: true }));
  const fresh = async () => {
    port = await freePort();
    log = join(work, `case-${++cases}.log`);
  };

  it("makes the second wait, says for whom and since when, and both pass", async (t) => {
    await fresh();
    const first = test(a, { name: "first", seconds: 2 });
    await started("first");
    const second = test(b, { name: "second" });
    await waiting(second);
    assert.match(second.stderr, /waiting for the run in copy-a \(pid \d+\), going since \d\d:\d\d:\d\d \(\d+ s\)/);
    await passes(first);
    await passes(second);
    oneAfterTheOther("first", "second");
    report(t, second);
    t.diagnostic(`both passed; the second battery started ${find("start", "second").at - find("end", "first").at} ms after the first ended`);
  });

  it("serialises two that arrive at the same instant, and three", async () => {
    await fresh();
    const all = [a, b, c].map((dir, i) => test(dir, { name: `run-${i}` }));
    await Promise.all(all.map(passes));
    const order = events().filter((e) => e.event === "start");
    assert.equal(order.length, 3);
    for (let i = 1; i < order.length; i++) oneAfterTheOther(order[i - 1].name, order[i].name);
  });

  const targets = {
    "`pnpm test` itself": (all, top) => all.find((p) => p.pid === top),
    "the runner": (all) => all.find((p) => /test-turn\.mjs (?!--hold)/.test(p.command) && p.command.includes("pnpm -r")),
    "the holder of the turn": (all) => all.find((p) => p.command.includes("test-turn.mjs --hold pnpm")),
    // By parentage: what `pnpm` looks like in a process list depends on how it was installed.
    "the inner `pnpm -r`": (all) => all.find((p) => p.ppid === all.find((h) => h.command.includes("test-turn.mjs --hold pnpm"))?.pid),
  };
  for (const [what, pick] of Object.entries(targets)) {
    it(`frees the turn, with nothing left running, after kill -9 of ${what}`, async (t) => {
      await fresh();
      const first = test(a, { name: "first", seconds: 60 });
      await started("first");
      const second = test(b, { name: "second" });
      await waiting(second);
      const target = pick(tree(first.child.pid), first.child.pid);
      assert.ok(target, `no process found for ${what}`);
      const killed = Date.now();
      process.kill(target.pid, "SIGKILL");
      await passes(second);
      await stopped("first");
      assert.deepEqual(find("start", "second").others, []);
      report(t, second);
      t.diagnostic(`pid ${target.pid} killed; the second battery started ${find("start", "second").at - killed} ms later, found none of the first alive, and passed`);
    });
  }

  it("does not let a waiter that was killed take the turn later", async () => {
    await fresh();
    const first = test(a, { name: "first", seconds: 9 });
    await started("first");
    const second = test(b, { name: "second" });
    await waiting(second);
    const left = tree(second.child.pid).map((p) => p.pid);
    process.kill(second.child.pid, "SIGKILL");
    await dead(left);
    await passes(first);
    assert.equal(find("start", "second"), undefined);
  });

  it("stops the running one on Ctrl-C and hands the turn over", async () => {
    await fresh();
    const first = test(a, { name: "first", seconds: 60 });
    await started("first");
    const second = test(b, { name: "second" });
    await waiting(second);
    process.kill(-first.child.pid, "SIGINT");
    const { code, signal } = await ended(first);
    assert.ok(signal === "SIGINT" || code !== 0, `code ${code} signal ${signal}`);
    await passes(second);
    await stopped("first");
  });

  it("stops the waiting one on Ctrl-C and leaves the running one alone", async () => {
    await fresh();
    const first = test(a, { name: "first", seconds: 9 });
    await started("first");
    const second = test(b, { name: "second" });
    await waiting(second);
    const left = tree(second.child.pid).map((p) => p.pid);
    process.kill(-second.child.pid, "SIGINT");
    await dead(left);
    await passes(first);
    assert.equal(find("start", "second"), undefined);
  });

  for (const stray of ["same-group", "detached"]) {
    it(`is not kept by a ${stray} child that outlives the run`, async () => {
      await fresh();
      await passes(test(a, { name: "first", env: { STRAY: stray } }));
      const second = test(b, { name: "second" });
      await passes(second);
      assert.ok(!second.stderr.includes("waiting"), second.stderr);
      // A child that left the group is out of reach; it lives on, without the turn.
      assert.equal(alive(find("start", "first").stray), stray === "detached");
    });
  }

  it("keeps the exit code and the output of the tests", async () => {
    await fresh();
    const results = [];
    for (const env of [{}, { OPENCOVERS_TEST_TURN: "off" }]) {
      const run = test(a, { name: "first", env: { EXIT: "3", ...env } });
      const { code } = await ended(run);
      const same = (text) => text.replace(/\d+(\.\d+)?m?s\b/g, "_");
      results.push({ code, stdout: same(run.stdout), stderr: same(run.stderr) });
    }
    assert.deepEqual(results[0], results[1]);
    assert.notEqual(results[0].code, 0);
    assert.match(results[0].stdout, /battery output/);
    assert.match(results[0].stdout + results[0].stderr, /battery warning/);
  });

  const free = {
    "CI": { env: { CI: "true" } },
    "OPENCOVERS_TEST_TURN=off": { env: { OPENCOVERS_TEST_TURN: "off" } },
    "a test file named at the root": { args: ["test", "one.test.ts"] },
    "a test file of one package": { args: ["--filter", "api", "test", "one.test.ts"] },
  };
  for (const [what, options] of Object.entries(free)) {
    it(`does not wait with ${what}`, async () => {
      await fresh();
      const first = test(a, { name: "first", seconds: 60 });
      await started("first");
      const second = test(b, { ...options, name: "second" });
      await passes(second);
      assert.deepEqual(find("start", "second").args, options.args?.slice(-1) ?? []);
      assert.ok(!second.stderr.includes("test turn:"), second.stderr);
    });
  }

  it("takes the turn for a package's whole battery, and a stale token does not skip it", async () => {
    await fresh();
    const first = test(a, { name: "first", seconds: 2 });
    await started("first");
    const second = test(join(b, "apps/api"), { name: "second", env: { OPENCOVERS_TEST_TURN_TOKEN: "of-a-run-long-gone" } });
    await waiting(second);
    await passes(first);
    await passes(second);
    oneAfterTheOther("first", "second");
  });

  it("waits, and says how to get past it, when another program has the port", async () => {
    await fresh();
    const sockets = [];
    const stranger = createServer((socket) => sockets.push(socket));
    await new Promise((done) => stranger.listen(port, "127.0.0.1", done));
    const run = test(a, { name: "first" });
    await until("the hint", () => run.stderr.includes("does not answer as a test turn. Still waiting. To run without a turn"));
    assert.equal(find("start", "first"), undefined);
    for (const socket of sockets) socket.destroy();
    await new Promise((done) => stranger.close(done));
    await passes(run);
  });

  const flock = spawnSync("flock", ["--version"]).status === 0;
  it("asks nothing of a lock taken outside with flock", { skip: !flock && "flock is not installed" }, async () => {
    await fresh();
    const outside = join(work, "outside.lock");
    const wrapped = (dir, name, seconds) => test(dir, { name, seconds, command: "flock", args: [outside, "pnpm", "test"] });
    const holder = test(work, { name: "other", command: "flock", args: [outside, "sleep", "60"] });
    await sleep(300);
    await passes(test(a, { name: "unwrapped" }));
    process.kill(-holder.child.pid, "SIGKILL");
    await ended(holder);

    const bare = test(a, { name: "bare", seconds: 2 });
    await started("bare");
    const under = wrapped(b, "under-flock", 1);
    await waiting(under);
    const queued = wrapped(c, "queued-on-flock", 1);
    await Promise.all([bare, under, queued].map(passes));
    oneAfterTheOther("bare", "under-flock");
    oneAfterTheOther("under-flock", "queued-on-flock");
  });
});
