// scripts/test-turn.mjs, run through the real `pnpm test` lines of the root and of apps/api, in two or three throwaway
// copies of a workspace whose battery only sleeps. Every case has a port and a log of its own, so they run side by side.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "..");
const manifest = (path) => JSON.parse(readFileSync(join(ROOT, path), "utf8"));

// HOLD keeps the battery going until the case releases it (or a minute, should the case die).
const BATTERY = `
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const { LOG, NAME = "?", HOLD, EXIT = "0", STRAY, NESTED, DEEP, SHOUT } = process.env;
const alive = (pid) => /^[^Z]/.test(spawnSync("ps", ["-o", "state=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim());
const events = () => { try { return readFileSync(LOG, "utf8").trim().split("\\n").map(JSON.parse); } catch { return []; } };
const idle = (detached) => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached });
const log = (event, more) => appendFileSync(LOG, JSON.stringify({ event, name: NAME, at: Date.now(), ...more }) + "\\n");
const others = events().filter((e) => e.event === "start").flatMap((e) => e.pids).filter(alive);
const worker = idle(false);
worker.unref();
let stray;
if (STRAY) { stray = idle(STRAY === "detached"); stray.unref(); }
const pids = [process.pid, worker.pid];
if (DEEP) {
  // A child in a group of its own, with a child: what a test that starts a server leaves when it hangs. None of the
  // three minds being asked to end.
  process.on("SIGTERM", () => {});
  const code = 'process.on("SIGTERM", () => {}); const c = require("node:child_process").spawn(process.execPath, ["-e", "process.on(process.argv[1], () => {}); setInterval(() => {}, 1000)", "SIGTERM"], { stdio: "ignore" }); console.log(c.pid); setInterval(() => {}, 1000)';
  const child = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "ignore"], detached: true });
  const [grandchild] = await once(child.stdout, "data");
  pids.push(child.pid, Number(grandchild));
}
log("start", { pids, others, stray: stray?.pid, args: process.argv.slice(2) });
if (SHOUT) {
  const go = setInterval(() => {
    if (!existsSync(LOG + "." + NAME + ".shout")) return;
    clearInterval(go);
    process.stdout.write("x".repeat(400000));
  }, 50);
}
console.log("battery output");
console.error("battery warning");
if (NESTED) {
  // A run inside this one, while whoever has the turn cannot answer.
  const holder = Number(process.env.TEST_TURN_HOLDER);
  process.kill(holder, "SIGSTOP");
  spawnSync("pnpm", ["test"], { cwd: NESTED, stdio: "inherit", timeout: 20000, env: { ...process.env, NESTED: "", NAME: "inside" } });
  process.kill(holder, "SIGCONT");
}
const started = Date.now();
const end = () => { worker.kill(); log("end"); process.exit(Number(EXIT)); };
if (HOLD) setInterval(() => (existsSync(LOG + "." + NAME) || Date.now() - started > 60000) && end(), 50);
else setTimeout(end, 500);
`;

const work = mkdtempSync(join(tmpdir(), "oc-test-turn-"));

const writesItsName = (file) => `
import { appendFileSync } from "node:fs";
appendFileSync(process.env.LOG, JSON.stringify({ name: process.env.NAME, file: "${file}" }) + "\\n");
`;

function makeCopy(name) {
  const dir = join(work, name);
  mkdirSync(join(dir, "scripts"), { recursive: true });
  mkdirSync(join(dir, "apps/api"), { recursive: true });
  copyFileSync(join(ROOT, "scripts/test-turn.mjs"), join(dir, "scripts/test-turn.mjs"));
  const { packageManager, scripts } = manifest("package.json");
  // `outer` is a pnpm that runs another, with a shell that stays between them.
  // `bare` is the line of `test:scripts`, which names no limit, with the battery as its command. `listed` is that line
  // with two files of its own in the list.
  const line = (command) => scripts["test:scripts"].replace(/"node --test [^"]*"/, `"${command}"`);
  const bare = line("node apps/api/battery.mjs");
  const listed = line("node --test listed/a.test.mjs listed/b.test.mjs");
  const own = { test: scripts.test, outer: "pnpm test; exit $?", bare, listed };
  mkdirSync(join(dir, "listed"));
  for (const file of ["a", "b", "c"]) writeFileSync(join(dir, `listed/${file}.test.mjs`), writesItsName(file));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, private: true, packageManager, scripts: own }));
  writeFileSync(join(dir, "pnpm-workspace.yaml"), 'packages:\n  - "apps/*"\n');
  const api = manifest("apps/api/package.json").scripts.test.replace("vitest run", "node battery.mjs");
  writeFileSync(join(dir, "apps/api/package.json"), JSON.stringify({ name: "api", scripts: { test: api } }));
  writeFileSync(join(dir, "apps/api/battery.mjs"), BATTERY);
  mkdirSync(join(dir, "apps/api/sub"));
  for (const file of ["one", "two", "three", "four"]) writeFileSync(join(dir, `apps/api/${file}.test.ts`), "");
  for (const file of ["web.test.tsx", "widget.spec.ts", "script.test.mjs"]) writeFileSync(join(dir, "apps/api", file), "");
  writeFileSync(join(dir, "apps/api/tanda.sh"), "exec node battery.mjs\n");
  return dir;
}

const cuts = join(work, "cuts.log");
const [a, b, c] = ["copy-a", "copy-b", "copy-c"].map(makeCopy);

// What a global pnpm of another version does to run the pinned one: it starts the copy it keeps (under `.tools` for pnpm
// 10, `links` for 11) as a child and blocks until that one ends. The copy here hands over to the pnpm of this machine.
const blocksOn = (command) => `process.exit(require("node:child_process").spawnSync(${command}, { stdio: "inherit" }).status ?? 1);\n`;
function switching(store, name) {
  const pinned = join(work, store, "pinned/bin/pnpm");
  mkdirSync(join(pinned, ".."), { recursive: true });
  writeFileSync(pinned, blocksOn('"pnpm", process.argv.slice(2)'));
  const other = join(work, name, "pnpm.cjs");
  mkdirSync(join(other, ".."), { recursive: true });
  writeFileSync(other, blocksOn(`process.execPath, [${JSON.stringify(pinned)}, ...process.argv.slice(2)]`));
  return other;
}
const otherPnpm = switching(".tools/pnpm", "global-10");
const otherPnpm11 = switching("links/@/pnpm", "global-11");
const otherStandalone = switching("links/@pnpm/exe", "global-standalone");

// A `ps` that takes its time, to widen the gap in which a run is reading who launched it.
const slowPs = join(work, "slow-ps");
mkdirSync(slowPs);
writeFileSync(join(slowPs, "ps"), '#!/bin/sh\nsleep 0.3\nexec /bin/ps "$@"\n', { mode: 0o755 });

// A shell that takes its time to start, to keep a run's own shell from starting while the case kills.
const slowSh = join(work, "slow-sh");
mkdirSync(slowSh);
writeFileSync(join(slowSh, "sh"), '#!/bin/sh\nsleep 1\nexec /bin/sh "$@"\n', { mode: 0o755 });

// A `ps` that cannot see PID 1, as with `hidepid`, and says the top pnpm hangs from it.
const blindPs = join(work, "blind-ps");
mkdirSync(blindPs);
writeFileSync(join(blindPs, "ps"), `#!/bin/sh\n/bin/ps "$@" | awk '/corepack pnpm/ && NF > 2 { $2 = 1 } !(NF > 1 && $1 == 1)'\n`, { mode: 0o755 });

// Holds a run as it starts, before it reads who launched it, so a case can kill that one first: no race with a clock.
const holdAtStart = join(work, "hold-at-start.mjs");
writeFileSync(
  holdAtStart,
  `
import { existsSync, writeFileSync } from "node:fs";
const at = process.env.HOLD_AT_START;
if (at && process.argv[1]?.endsWith("test-turn.mjs") && process.argv[2] !== "--hold") {
  writeFileSync(at, String(process.ppid));
  const nap = new Int32Array(new SharedArrayBuffer(4));
  while (!existsSync(at + ".go")) Atomics.wait(nap, 0, 0, 20);
}
`,
);
// The same switch under corepack, whose process list shows `corepack pnpm`.
const corepack = join(work, "corepack");
writeFileSync(corepack, blocksOn('"pnpm", process.argv.slice(3)'));

// A terminal or a pipe for a command, which a case reads, stops reading, fills or closes by writing to this program.
const TERMINAL = `
import fcntl, os, pty, select, subprocess, sys

kind, command = sys.argv[1], sys.argv[2:]
out, into = pty.openpty() if kind == "terminal" else os.pipe()
run = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=into, stderr=into, start_new_session=True)
reading, gone = True, False

def fill():
    flags = fcntl.fcntl(into, fcntl.F_GETFL)
    fcntl.fcntl(into, fcntl.F_SETFL, flags | os.O_NONBLOCK)
    for size in (4096, 1):
        try:
            while True:
                os.write(into, b"x" * size)
        except BlockingIOError:
            pass
    # Left blocking, as a pipe is born: a process of the run may have changed it, and then no write would wait.
    fcntl.fcntl(into, fcntl.F_SETFL, flags & ~os.O_NONBLOCK)
    os.write(2, b"filled")

# A run may be over with its lines still in a terminal that was stopped: this does not end before it has read them all.
def unread():
    return not gone and (not reading or select.select([out], [], [], 0)[0])

while run.poll() is None or unread():
    ready = select.select([0, out] if reading else [0], [], [], 0.05)[0]
    if 0 in ready:
        for word in os.read(0, 100).split():
            if word == b"stop":
                reading = False
            if word == b"read":
                reading = True
            if word == b"fill":
                fill()
            if word == b"close":
                os.close(out)
                os.close(into)
                reading, gone = False, True
    if reading and out in ready:
        os.write(1, os.read(out, 65536))
sys.exit(run.returncode if run.returncode >= 0 else 128 - run.returncode)
`;
const python = spawnSync("python3", ["--version"]).status === 0;

// The holder of the turn looks at the clock once a second. Here each look comes after a millisecond and finds a second
// gone by, so half an hour takes seconds. It writes down how long the run had when it ended.
const fastClock = join(work, "fast-clock.mjs");
writeFileSync(
  fastClock,
  `
import { writeFileSync } from "node:fs";
if (process.argv[1]?.endsWith("test-turn.mjs") && process.argv[2] === "--hold") {
  const [every, start] = [setInterval, Date.now()];
  let passed = 0;
  Date.now = () => start + passed;
  globalThis.setInterval = (look, ms, ...rest) => (ms === 1000 ? every(() => { passed += ms; look(); }, 1) : every(look, ms, ...rest));
  process.on("exit", () => writeFileSync(process.env.CLOCK, String(passed / 60000)));
}
`,
);

const freePort = () =>
  new Promise((done) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });

const table = () =>
  spawnSync("ps", ["-A", "-ww", "-o", "pid=,ppid=,state=,command="], { encoding: "utf8" })
    .stdout.split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/))
    .filter(Boolean)
    .map(([, pid, ppid, state, command]) => ({ pid: Number(pid), ppid: Number(ppid), state, command }));

// `E` (macOS) is a killed process on its way out: it runs nothing, and a terminal that is gone can keep it there.
const alive = (pid) => table().some((p) => p.pid === pid && !p.state.startsWith("Z") && !p.state.includes("E"));

function tree(pid) {
  const all = table();
  const found = all.filter((p) => p.pid === pid);
  for (let i = 0; i < found.length; i++) found.push(...all.filter((p) => p.ppid === found[i].pid));
  return found;
}

let cases = 0;

/** One case: its port, its log and the runs it started, all killed when it ends. */
async function stand(t) {
  const port = await freePort();
  const log = join(work, `case-${++cases}.log`);
  const runs = [];

  const events = () => {
    try {
      return readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
    } catch {
      return [];
    }
  };
  const find = (event, name) => events().find((e) => e.event === event && e.name === name);

  async function until(what, check, ms = 30_000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const value = check();
      if (value) return value;
      await sleep(50);
    }
    assert.fail(`timed out waiting for ${what}\n${runs.map((r) => `--- ${r.name}\n${r.stdout}${r.stderr}`).join("\n")}`);
  }

  /** `pnpm test` (or another command) in a copy, as its own process group so that a signal to the group is what a terminal's Ctrl-C does. */
  function test(dir, { name, env = {}, command = "pnpm", args = ["test"] }) {
    const base = { ...process.env };
    // With NODE_TEST_CONTEXT, which this file inherits from its runner, a `node --test` of a case runs no files.
    for (const key of ["CI", "GITHUB_ACTIONS", "OPENCOVERS_TEST_TURN", "OPENCOVERS_TEST_TURN_LIMIT_MIN", "TEST_TURN_HOLDER", "NODE_TEST_CONTEXT"]) delete base[key];
    const child = spawn(command, args, {
      cwd: dir,
      detached: true,
      env: { ...base, pnpm_config_verify_deps_before_run: "false", OPENCOVERS_TEST_TURN_PORT: String(port), OPENCOVERS_TEST_TURN_CUTS: cuts, LOG: log, NAME: name, ...env },
    });
    const run = { name, child, stdout: "", stderr: "" };
    child.stdout.on("data", (chunk) => (run.stdout += chunk));
    child.stderr.on("data", (chunk) => (run.stderr += chunk));
    child.on("close", (code, signal) => (run.result = { code, signal }));
    runs.push(run);
    return run;
  }

  t.after(() => {
    // The group takes what `pnpm test` left behind if it was killed; the holder then ends its own.
    // Backwards, as the first run usually has the turn: ended earlier, it hands it to one still waiting, whose battery
    // then starts in the middle of this cleanup.
    for (const run of runs.toReversed()) {
      for (const p of tree(run.child.pid)) spawnSync("kill", ["-9", String(p.pid)]);
      spawnSync("kill", ["-9", "--", `-${run.child.pid}`]);
    }
    for (const event of events()) {
      for (const pid of [...(event.pids ?? []), event.stray].filter(Boolean)) if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  });

  const started = (name) => until(`${name} to start`, () => find("start", name));
  const said = (run, text) => until(`${run.name} to say "${text}"`, () => run.stderr.includes(text));
  const dead = (pids) => until(`${pids} to die`, () => pids.every((pid) => !alive(pid)), 10_000);
  const ended = (run) => until(`${run.name} to end`, () => run.result);
  return {
    port,
    log,
    find,
    events,
    until,
    test,
    started,
    said,
    dead,
    ended,
    waiting: (run) => said(run, "test turn: waiting for"),
    release: (name) => writeFileSync(`${log}.${name}`, ""),
    async passes(run) {
      assert.deepEqual(await ended(run), { code: 0, signal: null }, run.stdout + run.stderr);
    },
    /** The run of `name` was cut short: its battery is gone and never got to its end. */
    async stopped(name) {
      await dead(find("start", name).pids);
      assert.equal(find("end", name), undefined, `the battery of ${name} ran to its end`);
    },
    /** `second` started after `first` ended, and found none of the earlier batteries' processes alive. */
    oneAfterTheOther(first, second) {
      assert.ok(find("start", second).at >= find("end", first).at, `${second} started before ${first} ended`);
      assert.deepEqual(find("start", second).others, []);
    },
  };
}

/** A battery held in copy-a, a second run waiting in copy-b. */
async function twoRuns(t, first = {}, second = {}) {
  const s = await stand(t);
  const running = s.test(a, { name: "first", ...first, env: { HOLD: "1", ...first.env } });
  await s.started("first");
  const waiter = s.test(b, { name: "second", ...second });
  await s.waiting(waiter);
  return { ...s, first: running, second: waiter };
}

const launched = { command: process.execPath, args: [otherPnpm, "test"] };
const runner = (p) => /test-turn\.mjs (?!--hold)/.test(p.command) && p.command.includes("pnpm -r");
const holderOfTheTurn = (p) => p.command.includes("test-turn.mjs --hold pnpm");

const kills = {
  "kill -9 of `pnpm test` itself": { pick: (all, top) => [all.find((p) => p.pid === top)] },
  "kill -9 of the runner": { pick: (all) => [all.find(runner)] },
  "kill -9 of the holder of the turn": { pick: (all) => [all.find(holderOfTheTurn)] },
  // By parentage: what `pnpm` looks like in a process list depends on how it was installed.
  "kill -9 of the inner `pnpm -r`": { pick: (all) => [all.find((p) => p.ppid === all.find(holderOfTheTurn)?.pid)] },
  "kill -9 of the runner and the holder at once (`pkill -9 -f test-turn`)": { pick: (all) => [all.find(runner), all.find(holderOfTheTurn)] },
  "kill -9 of a pnpm that started another and blocks, as a version switch does": { first: launched, pick: (all, top) => [all.find((p) => p.pid === top)] },
  "kill -9 of a `corepack pnpm` that started another": { first: { command: process.execPath, args: [corepack, "pnpm", "test"] }, pick: (all, top) => [all.find((p) => p.pid === top)] },
  "kill -9 of a pnpm whose script runs `pnpm test`": { first: { args: ["outer"] }, pick: (all, top) => [all.find((p) => p.pid === top)] },
  // The pnpm that runs the script, not the top: a global pnpm that switched version holds a plain `kill` and does nothing.
  "kill of a pnpm whose script runs `pnpm test`": {
    first: { args: ["outer"] },
    pick: (all) => [all.find((p) => p.pid === all.find((s) => s.command.includes("-c pnpm test; exit"))?.ppid)],
    signal: "SIGTERM",
  },
};

describe("one test run at a time", { concurrency: 3, timeout: 300_000 }, () => {
  before(async () => {
    // The first `pnpm test` of a copy writes pnpm's state file; do it outside the cases.
    const s = await stand({ after() {} });
    for (const dir of [a, b, c]) await s.passes(s.test(dir, { name: dir }));
  });
  after(() => rmSync(work, { recursive: true, force: true }));

  it("makes the second wait, says for whom, since when and how to get out, again and again, and both pass", async (t) => {
    const s = await twoRuns(t, {}, { env: { OPENCOVERS_TEST_TURN_REMIND_MS: "200" } });
    await s.said(s.second, "test turn: still waiting for the run in copy-a");
    assert.match(s.second.stderr, /still waiting for the run in copy-a \(pid \d+\), going since \d\d:\d\d:\d\d \(\d+ s\)\. To stop waiting: Ctrl-C\. To run without a turn/);
    s.release("first");
    await s.passes(s.first);
    await s.passes(s.second);
    s.oneAfterTheOther("first", "second");
    t.diagnostic(`the second battery started ${s.find("start", "second").at - s.find("end", "first").at} ms after the first ended`);
  });

  it("serialises two that arrive at the same instant, and three", async (t) => {
    const s = await stand(t);
    await Promise.all([a, b, c].map((dir, i) => s.passes(s.test(dir, { name: `run-${i}` }))));
    const order = s.events().filter((e) => e.event === "start");
    assert.equal(order.length, 3);
    for (let i = 1; i < order.length; i++) s.oneAfterTheOther(order[i - 1].name, order[i].name);
  });

  for (const [what, { first, pick, signal = "SIGKILL" }] of Object.entries(kills)) {
    it(`frees the turn, with nothing left running, after ${what}`, async (t) => {
      const s = await twoRuns(t, first);
      const targets = pick(tree(s.first.child.pid), s.first.child.pid);
      assert.ok(targets.every(Boolean), `no process found for ${what}`);
      const killed = Date.now();
      for (const target of targets) process.kill(target.pid, signal);
      await s.passes(s.second);
      await s.stopped("first");
      assert.deepEqual(s.find("start", "second").others, []);
      t.diagnostic(`the second battery started ${s.find("start", "second").at - killed} ms after the kill, found none of the first alive, and passed`);
    });
  }

  const goneAtStart = {
    "the pnpm right above it": { victim: (run, parent) => parent },
    "the pnpm that switched version and started that one": { victim: (run) => run.child.pid, options: launched },
    "the pnpm 11 that switched version and started that one": { victim: (run) => run.child.pid, options: { command: process.execPath, args: [otherPnpm11, "test"] } },
    "the standalone pnpm 11 that switched version and started that one": { victim: (run) => run.child.pid, options: { command: process.execPath, args: [otherStandalone, "test"] } },
  };
  for (const [what, { victim, options }] of Object.entries(goneAtStart)) {
    it(`runs nothing and takes no turn when ${what} was gone as it started`, async (t) => {
      const s = await stand(t);
      const at = `${s.log}.at`;
      const run = s.test(a, { ...options, name: "first", env: { HOLD_AT_START: at, NODE_OPTIONS: `--import=${pathToFileURL(holdAtStart)}` } });
      const parent = Number(await s.until("the run to start", () => existsSync(at) && readFileSync(at, "utf8")));
      const killed = victim(run, parent);
      process.kill(killed, "SIGKILL");
      await s.dead([killed]);
      writeFileSync(`${at}.go`, "");
      await s.said(run, "test turn: the pnpm that started this run is gone");
      await s.ended(run);
      assert.equal(s.find("start", "first"), undefined);
      await s.passes(s.test(b, { name: "second" }));
    });
  }

  it("cuts a run that goes over its limit, with all it started, as a failure, writes it down and lets the next one in", async (t) => {
    const s = await twoRuns(t, { env: { DEEP: "1", OPENCOVERS_TEST_TURN_LIMIT_MIN: "0.25" } });
    await s.passes(s.second);
    const { code } = await s.ended(s.first);
    assert.equal(code, 124);
    assert.equal(s.find("start", "first").pids.length, 4);
    await s.stopped("first");
    assert.deepEqual(s.find("start", "second").others, []);
    const line = /cut by time at its limit of 0\.25 min with the turn, not by a failed test \(exit code 124\): pnpm -r .*copy-a, pid \d+\)/;
    assert.match(s.first.stderr, line);
    assert.match(readFileSync(cuts, "utf8"), line);
  });

  it("leaves a process of someone else alone when it cuts a run, however alike it looks", async (t) => {
    const s = await stand(t);
    // Named as the battery is, but started from here and not by the run.
    const dir = join(work, "stranger");
    mkdirSync(dir);
    writeFileSync(join(dir, "battery.mjs"), "setInterval(() => {}, 1000)");
    const stranger = spawn(process.execPath, [join(dir, "battery.mjs")], { stdio: "ignore" });
    t.after(() => stranger.kill("SIGKILL"));
    const run = s.test(a, { name: "first", env: { HOLD: "1", OPENCOVERS_TEST_TURN_LIMIT_MIN: "0.25" } });
    await s.ended(run);
    assert.match(run.stderr, /cut by time at its limit of 0\.25 min/);
    await s.stopped("first");
    assert.ok(alive(stranger.pid), "the cut killed a process the run did not start");
  });

  it("leaves a long run within its limit alone, and does not count the wait", async (t) => {
    const s = await twoRuns(t, { env: { OPENCOVERS_TEST_TURN_LIMIT_MIN: "1" } }, { env: { HOLD: "1", OPENCOVERS_TEST_TURN_LIMIT_MIN: "0.1" } });
    await sleep(8000);
    s.release("first");
    await s.passes(s.first);
    // Long enough for one look at the clock: a wait that counted would cut it here.
    await s.started("second");
    await sleep(1500);
    s.release("second");
    await s.passes(s.second);
    s.oneAfterTheOther("first", "second");
    assert.ok(!(s.first.stderr + s.second.stderr).includes("cut by time"));
  });

  it("does not count the time the machine slept", async (t) => {
    const s = await stand(t);
    const run = s.test(a, { name: "first", env: { HOLD: "1", OPENCOVERS_TEST_TURN_LIMIT_MIN: "0.3" } });
    await s.started("first");
    const holder = tree(run.child.pid).find(holderOfTheTurn).pid;
    process.kill(holder, "SIGSTOP");
    await sleep(20_000);
    process.kill(holder, "SIGCONT");
    await sleep(2000);
    s.release("first");
    await s.passes(run);
  });

  // Each way an output can stop whoever writes to it. `told` goes to the terminal once the run has started or, for
  // `atTheTurn`, while it still waits.
  const unheard = {
    "a terminal that nobody reads": { kind: "terminal", told: "stop", env: { SHOUT: "1" } },
    "a full terminal": { kind: "terminal", told: "stop fill" },
    "a terminal that is gone": { kind: "terminal", told: "close" },
    "a full pipe, after it waited for the turn": { kind: "pipe", told: "stop fill", waits: true },
    "a terminal that was full when its turn came": { kind: "terminal", told: "stop fill", waits: true, atTheTurn: true },
  };
  for (const [what, { kind, told, env, waits, atTheTurn }] of Object.entries(unheard)) {
    it(`cuts a run by time, writes it down and frees the turn with ${what}`, { skip: !python && "python3 is not installed" }, async (t) => {
      const s = await stand(t);
      const written = `${s.log}.cuts`;
      let first;
      if (waits) {
        first = s.test(a, { name: "first", env: { HOLD: "1" } });
        await s.started("first");
      }
      const run = s.test(b, {
        name: "stuck",
        command: "python3",
        args: ["-I", "-c", TERMINAL, kind, "pnpm", "test"],
        env: { HOLD: "1", ...env, pnpm_config_update_notifier: "false", OPENCOVERS_TEST_TURN_LIMIT_MIN: "0.25", OPENCOVERS_TEST_TURN_CUTS: written },
      });
      const tell = async () => {
        run.child.stdin.write(`${told}\n`);
        if (told.includes("fill")) await s.said(run, "filled");
      };
      if (waits) {
        await s.until("it to wait", () => run.stdout.includes("waiting for"));
        if (atTheTurn) await tell();
        s.release("first");
        await s.passes(first);
        // The waiter takes the turn at once. Not asked who has it: a holder that stopped cannot say.
        await sleep(1000);
      }
      if (!atTheTurn) {
        await s.started("stuck");
        await tell();
        s.release("stuck.shout");
      }
      await s.passes(s.test(c, { name: "next" }));
      const line = /cut by time at its limit of 0\.25 min with the turn, not by a failed test \(exit code 124\)/;
      // Outside macOS, closing a terminal can hang up the run, which then ends by itself before its limit.
      if (told !== "close" || process.platform === "darwin") assert.match(readFileSync(written, "utf8"), line);
      if (!atTheTurn) await s.stopped("stuck");
      assert.ok(!tree(run.child.pid).some(holderOfTheTurn), "the holder of the turn is still there");
      // Whoever reads again gets the cut and its code. A terminal that is gone has nobody to tell.
      if (told !== "close") {
        run.child.stdin.write("read\n");
        assert.deepEqual(await s.ended(run), { code: 124, signal: null });
        assert.match(run.stdout, line);
      }
    });
  }

  const limits = {
    "`pnpm test` at the root": { minutes: 30 },
    "`pnpm test` of the API": { dir: "apps/api", minutes: 30 },
    "a line with no `--limit`, as that of `test:scripts`": { args: ["bare"], minutes: 60 },
    "a run that asks for longer": { value: "45", minutes: 45 },
    "a run that asks for `Infinity`": { value: "Infinity", minutes: 30 },
    "a run that asks for `1e999`": { value: "1e999", minutes: 30 },
    "a run that asks for `90min`": { value: "90min", minutes: 30 },
    "a run that asks for `0`": { value: "0", minutes: 30 },
    "a run that asks for `-5`": { value: "-5", minutes: 30 },
    "a line with no `--limit` that asks for `Infinity`": { args: ["bare"], value: "Infinity", minutes: 60 },
  };
  for (const [what, { dir = "", args, value, minutes }] of Object.entries(limits)) {
    it(`cuts ${what} at ${minutes} min, with exit code 124`, async (t) => {
      const s = await stand(t);
      const clock = `${s.log}.clock`;
      const env = { HOLD: "1", NODE_OPTIONS: `--import=${pathToFileURL(fastClock)}`, CLOCK: clock, OPENCOVERS_TEST_TURN_CUTS: `${s.log}.cuts` };
      if (value !== undefined) env.OPENCOVERS_TEST_TURN_LIMIT_MIN = value;
      const run = s.test(join(a, dir), { name: "first", args, env });
      assert.equal((await s.ended(run)).code, 124, run.stdout + run.stderr);
      assert.equal(Number(readFileSync(clock, "utf8")), minutes);
      assert.match(run.stderr, new RegExp(`cut by time at its limit of ${minutes} min`));
    });
  }

  it("leaves nothing running when the runner and the holder die before the run's shell has started", async (t) => {
    const s = await stand(t);
    const first = s.test(a, { name: "first", env: { HOLD: "1", PATH: `${slowSh}:${process.env.PATH}` } });
    const [run, holder, shell] = await s.until("the run's shell", () => {
      const all = tree(first.child.pid);
      const holding = all.find(holderOfTheTurn);
      const child = all.find((p) => p.ppid === holding?.pid);
      return child && [all.find(runner), holding, child];
    });
    for (const target of [run, holder]) process.kill(target.pid, "SIGKILL");
    await s.dead([shell.pid]);
    assert.equal(s.find("end", "first"), undefined);
  });

  it("takes a launcher that `ps` hides and another user owns for alive", { skip: process.getuid() === 0 && "PID 1 is our own" }, async (t) => {
    const s = await stand(t);
    await s.passes(s.test(a, { name: "first", command: process.execPath, args: [corepack, "pnpm", "test"], env: { PATH: `${blindPs}:${process.env.PATH}` } }));
  });

  it("does not let a waiter whose outer pnpm was killed take the turn later", async (t) => {
    const s = await twoRuns(t, {}, { ...launched, env: { PATH: `${slowPs}:${process.env.PATH}` } });
    const left = tree(s.second.child.pid).map((p) => p.pid);
    process.kill(s.second.child.pid, "SIGKILL");
    await s.dead(left);
    s.release("first");
    await s.passes(s.first);
    assert.equal(s.find("start", "second"), undefined);
  });

  it("stops the running one on Ctrl-C and hands the turn over", async (t) => {
    const s = await twoRuns(t);
    process.kill(-s.first.child.pid, "SIGINT");
    // No claim on its exit code: pnpm versions differ on it, with this script or without it.
    await s.ended(s.first);
    await s.passes(s.second);
    await s.stopped("first");
  });

  it("stops the waiting one on Ctrl-C and leaves the running one alone", async (t) => {
    const s = await twoRuns(t);
    const left = tree(s.second.child.pid).map((p) => p.pid);
    process.kill(-s.second.child.pid, "SIGINT");
    await s.dead(left);
    s.release("first");
    await s.passes(s.first);
    assert.equal(s.find("start", "second"), undefined);
  });

  for (const stray of ["same-group", "detached"]) {
    it(`is not kept by a ${stray} child that outlives the run`, async (t) => {
      const s = await stand(t);
      await s.passes(s.test(a, { name: "first", env: { STRAY: stray } }));
      const second = s.test(b, { name: "second" });
      await s.passes(second);
      assert.ok(!second.stderr.includes("waiting"), second.stderr);
      // A child that left the group is out of reach; it lives on, without the turn.
      assert.equal(alive(s.find("start", "first").stray), stray === "detached");
    });
  }

  it("keeps the exit code and the output of the tests", async (t) => {
    const s = await stand(t);
    const results = [];
    for (const env of [{}, { OPENCOVERS_TEST_TURN: "off" }]) {
      const run = s.test(a, { name: "first", env: { EXIT: "3", ...env } });
      const { code } = await s.ended(run);
      const same = (text) => text.replace(/\d+(\.\d+)?m?s\b/g, "_");
      results.push({ code, stdout: same(run.stdout), stderr: same(run.stderr) });
    }
    assert.deepEqual(results[0], results[1]);
    assert.notEqual(results[0].code, 0);
    assert.match(results[0].stdout, /battery output/);
    assert.match(results[0].stdout + results[0].stderr, /battery warning/);
  });

  it("does not wait on GitHub, with the turn off, or when a few test files that exist are named", async (t) => {
    const s = await stand(t);
    s.test(a, { name: "first", env: { HOLD: "1" } });
    await s.started("first");
    const three = ["one.test.ts", "two.test.ts", "three.test.ts"];
    const free = {
      "on GitHub": { env: { CI: "true", GITHUB_ACTIONS: "true" } },
      "OPENCOVERS_TEST_TURN=off": { env: { OPENCOVERS_TEST_TURN: "off" } },
      "a file of one package": { args: ["--filter", "api", "test", "one.test.ts"] },
      "three files": { args: ["--filter", "api", "test", ...three] },
      "test files by their other names": { args: ["--filter", "api", "test", "web.test.tsx", "widget.spec.ts", "script.test.mjs"] },
      "a file after an option with `=`": { args: ["--filter", "api", "test", "--reporter=dot", "one.test.ts"] },
      "a file after an option and its value": { args: ["--filter", "api", "test", "-t", "name", "one.test.ts"] },
    };
    await Promise.all(
      Object.entries(free).map(async ([name, options]) => {
        const run = s.test(b, { ...options, name });
        await s.passes(run);
        assert.ok(!run.stderr.includes("test turn:"), run.stderr);
        const tests = (args = []) => args.filter((arg) => /\.(test|spec)\./.test(arg));
        assert.deepEqual(tests(s.find("start", name).args), tests(options.args), name);
      }),
    );
  });

  /** Each of these runs, from copy-b unless it names another folder, waits while copy-a has the turn. */
  async function allWait(t, runs) {
    const s = await stand(t);
    s.test(a, { name: "first", env: { HOLD: "1" } });
    await s.started("first");
    await Promise.all(Object.entries(runs).map(([name, { dir = b, ...options }]) => s.waiting(s.test(dir, { ...options, name }))));
    assert.deepEqual(
      s.events().map((e) => e.name),
      ["first"],
    );
  }

  it("takes the turn with `CI` set by hand", async (t) => {
    await allWait(t, {
      "CI=1": { env: { CI: "1" } },
      "CI=true": { env: { CI: "true" } },
      "env CI=1": { command: "env", args: ["CI=1", "pnpm", "test"] },
    });
  });

  it("takes the turn for a script, which may hold the whole battery", async (t) => {
    const dir = join(b, "apps/api");
    const turn = (...args) => ({ dir, command: process.execPath, args: ["../../scripts/test-turn.mjs", ...args] });
    await allWait(t, {
      "bash and a file": turn("bash", "tanda.sh"),
      "sh and a file": turn("sh", "./tanda.sh"),
      "node and a file": turn("node", "battery.mjs"),
      "env CI=1 bash and a file": { dir, command: "env", args: ["CI=1", process.execPath, "../../scripts/test-turn.mjs", "bash", "tanda.sh"] },
      "a test file beside one that is not": { args: ["--filter", "api", "test", "one.test.ts", "tanda.sh"] },
    });
  });

  it("takes the turn in every doubtful case", async (t) => {
    const gone = spawnSync("true").pid;
    const doubtful = {
      "CI=false": { env: { CI: "false" } },
      "CI=0": { env: { CI: "0" } },
      "--reporter dot": { args: ["test", "--reporter", "dot"] },
      "--bail 1": { args: ["test", "--bail", "1"] },
      "--shard 1/3": { args: ["test", "--shard", "1/3"] },
      "-t name": { args: ["test", "-t", "name"] },
      // The package's own run does not find that path from its folder.
      "a file named from the root": { args: ["test", "apps/api/one.test.ts"] },
      "a folder": { dir: join(b, "apps/api"), args: ["test", "sub/"] },
      "this folder": { dir: join(b, "apps/api"), args: ["test", "."] },
      "part of a name": { dir: join(b, "apps/api"), args: ["test", "one"] },
      "a file that is not there": { dir: join(b, "apps/api"), args: ["test", "gone.test.ts"] },
      "a folder beside a file": { dir: join(b, "apps/api"), args: ["test", "one.test.ts", "sub"] },
      "a folder after an option": { dir: join(b, "apps/api"), args: ["test", "--coverage", "sub", "one.test.ts"] },
      "four files": { dir: join(b, "apps/api"), args: ["test", "one.test.ts", "two.test.ts", "three.test.ts", "four.test.ts"] },
      "only a file that an option may own": { dir: join(b, "apps/api"), args: ["test", "--exclude", "one.test.ts"] },
      "a holder long gone": { env: { TEST_TURN_HOLDER: String(gone) } },
      "a package's whole battery": { dir: join(b, "apps/api") },
    };
    await allWait(t, doubtful);
  });

  // Such a line runs every file it names, whatever comes after: nothing added narrows it.
  const onTop = {
    "one of its own files": { added: ["listed/a.test.mjs"], files: ["a", "b"] },
    "two files, one from outside the line": { added: ["listed/a.test.mjs", "listed/c.test.mjs"], files: ["a", "b", "c"] },
    "an option with `=` and a file": { added: ["--test-reporter=dot", "listed/a.test.mjs"], files: ["a", "b"] },
    "an option, its value and a file": { added: ["--test-name-pattern", "x", "listed/a.test.mjs"], files: ["a", "b"] },
    "a file and then an option": { added: ["listed/a.test.mjs", "--test-only"], files: ["a", "b"] },
  };
  for (const [what, { added, files }] of Object.entries(onTop)) {
    it(`takes the turn for a line that names its test files, with ${what} added`, async (t) => {
      const s = await stand(t);
      s.test(a, { name: "first", env: { HOLD: "1" } });
      await s.started("first");
      const run = s.test(b, { name: "second", args: ["listed", ...added] });
      // Not `waiting`: a run that skips the queue fails here as soon as it ends, not by time.
      await s.until("it to wait or end", () => run.result || run.stderr.includes("test turn: waiting for"));
      assert.ok(!run.result, `it ran without a turn:\n${run.stdout}${run.stderr}`);
      s.release("first");
      await s.passes(run);
      assert.deepEqual(s.events().flatMap((e) => e.file ?? []).sort(), files);
    });
  }

  it("never waits for itself, even while whoever has the turn does not answer", async (t) => {
    const s = await stand(t);
    const run = s.test(a, { name: "first", env: { NESTED: join(b, "apps/api") } });
    await s.passes(run);
    assert.ok(s.find("end", "inside"), run.stdout + run.stderr);
    assert.ok(!run.stderr.includes("test turn:"), run.stderr);
  });

  it("waits, and says again and again how to get out, when another program has the port", async (t) => {
    const s = await stand(t);
    const sockets = [];
    const stranger = createServer((socket) => sockets.push(socket));
    await new Promise((done) => stranger.listen(s.port, "127.0.0.1", done));
    const leave = () => {
      for (const socket of sockets) socket.destroy();
      stranger.close();
    };
    // A case that fails must not keep the port: an open server keeps this process alive.
    t.after(() => stranger.listening && leave());
    const run = s.test(a, { name: "first", env: { OPENCOVERS_TEST_TURN_REMIND_MS: "200" } });
    await s.said(run, "test turn: still waiting for port");
    assert.match(run.stderr, /does not answer as a test turn.*To stop waiting: Ctrl-C\. To run without a turn/);
    assert.equal(s.find("start", "first"), undefined);
    leave();
    await s.passes(run);
  });

  it("looks at most twice a second at a holder that closes each connection after answering", async (t) => {
    const s = await stand(t);
    let looks = 0;
    const hasty = createServer((socket) => {
      looks++;
      socket.end(`${JSON.stringify({ app: "test-turn", folder: "elsewhere", pid: process.pid, since: Date.now() })}\n`);
    });
    await new Promise((done) => hasty.listen(s.port, "127.0.0.1", done));
    t.after(() => hasty.listening && hasty.close());
    const run = s.test(a, { name: "first" });
    await s.waiting(run);
    const [from, before] = [Date.now(), looks];
    await sleep(1500);
    const [elapsed, seen] = [Date.now() - from, looks - before];
    assert.ok(seen <= elapsed / 500 + 1, `${seen} looks in ${elapsed} ms`);
    hasty.close();
    await s.passes(run);
  });

  const flock = spawnSync("flock", ["--version"]).status === 0;
  it("asks nothing of a lock taken outside with flock", { skip: !flock && "flock is not installed" }, async (t) => {
    const s = await stand(t);
    const outside = join(work, "outside.lock");
    const wrapped = (dir, name) => s.test(dir, { name, command: "flock", args: [outside, "pnpm", "test"] });
    const other = s.test(work, { name: "other", command: "flock", args: [outside, "sleep", "60"] });
    await sleep(300);
    await s.passes(s.test(a, { name: "unwrapped" }));
    process.kill(-other.child.pid, "SIGKILL");
    await s.ended(other);

    const bare = s.test(a, { name: "bare", env: { HOLD: "1" } });
    await s.started("bare");
    const under = wrapped(b, "under-flock");
    await s.waiting(under);
    const queued = wrapped(c, "queued-on-flock");
    s.release("bare");
    await Promise.all([bare, under, queued].map((run) => s.passes(run)));
    s.oneAfterTheOther("bare", "under-flock");
    s.oneAfterTheOther("under-flock", "queued-on-flock");
  });
});
