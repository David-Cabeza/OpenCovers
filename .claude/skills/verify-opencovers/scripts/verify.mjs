// up | doctor | down | run. One verification instance per worktree: its own database, ports and processes.
// Node, not shell tools, so it behaves the same on macOS and Linux.
import { execFileSync, spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DB, DB_PORT, dbUrl, listening, query, readState, ROOT, STATE, STATE_FILE } from "./instance.mjs";

const scripts = import.meta.dirname;
const SELF = import.meta.filename;
const DB_CONTAINER = process.env.VERIFY_DB_CONTAINER ?? "opencovers-db-1";
const IN_ROOT = ["--dir", `${ROOT}/`];
const DOWN = ".claude/skills/verify-opencovers/scripts/verify.sh down";

class Failure extends Error {
  constructor(message, log) {
    super(message);
    this.log = log;
  }
}
class PortTaken extends Failure {}
class Interrupted extends Error {}

// A closed terminal or pipe must not stop the cleanup half way.
process.stdout.on("error", () => {});
process.stderr.on("error", () => {});

let interrupted = null;
const running = new Set();
// What this process started and has not stopped, by pid. Also kept here, so cleaning up never depends on the state file.
const children = new Map();
const signalGroup = (pid, signal) => {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
};
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    if (interrupted) return;
    interrupted = signal;
    // SIGINT whatever arrived: on it Playwright closes its browser and exits.
    for (const pid of running) signalGroup(pid, "SIGINT");
    setTimeout(() => running.forEach((pid) => signalGroup(pid, "SIGKILL")), 10_000).unref();
  });
}
const check = () => {
  if (interrupted) throw new Interrupted(interrupted);
};

async function stopGroup(pid) {
  if (!signalGroup(pid, "SIGTERM")) return;
  for (let i = 0; i < 150; i++) {
    await sleep(100);
    if (!signalGroup(pid, 0)) return;
  }
  signalGroup(pid, "SIGKILL");
}

// Every child leads its own process group: stopping it stops what it spawned, and a Ctrl-C reaches it only through here.
function start(name, args, { cwd = ROOT, env, log, command = process.execPath }) {
  const fd = log ? openSync(log, "w") : null;
  const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, detached: true, stdio: ["ignore", fd ?? "inherit", fd ?? "inherit"] });
  if (fd !== null) closeSync(fd);
  child.done = new Promise((resolve) => {
    child.on("error", (e) => resolve(e.message));
    child.on("exit", (code, signal) => resolve(code ?? signal));
  });
  children.set(child.pid, name);
  record(name, child.pid);
  return child;
}

async function step(args, options) {
  check();
  const child = start("step", args, options);
  running.add(child.pid);
  const code = await child.done;
  await stopGroup(child.pid);
  running.delete(child.pid);
  children.delete(child.pid);
  check();
  return code;
}

async function mustStep(name, args, options) {
  const log = path.join(STATE, `${name}.log`);
  const code = await step(args, { ...options, log });
  if (code !== 0) throw new Failure(`${name} failed (${code})`, log);
}

async function choosePort(name, first) {
  const asked = process.env[name];
  if (asked) {
    if (await listening(Number(asked))) throw new Failure(`port ${asked} is taken by another process; set ${name} to a free one`);
    return Number(asked);
  }
  for (let port = first; port < first + 100; port++) if (!(await listening(port))) return port;
  throw new Failure(`no free port from ${first}; set ${name}`);
}

// Ready is our own process saying so. A port that answers can belong to another instance that started first.
async function startServer(name, args, ready, options) {
  const log = path.join(STATE, `${name}.log`);
  const child = start(name, args, { ...options, log });
  let ended;
  child.done.then((code) => (ended = code));
  for (let i = 0; i < 600; i++) {
    check();
    const out = readFileSync(log, "utf8");
    if (out.includes(ready)) return child.unref();
    if (ended !== undefined) {
      if (/EADDRINUSE|already in use/.test(out)) throw new PortTaken(`${name}: port taken`, log);
      throw new Failure(`${name} exited (${ended})`, log);
    }
    await sleep(100);
  }
  throw new Failure(`${name} not ready after 60 s`, log);
}

const save = (values) => writeFileSync(STATE_FILE, JSON.stringify({ ...readState(), ...values }));

/** Noted so that a later run can stop it, should this one be killed. */
const record = (name, pid) => {
  const state = readState();
  if (state) save({ pids: { ...state.pids, [name]: pid } });
};

// For docker and ps, also while cleaning up: in its own group, so a Ctrl-C at the terminal cannot cut it short.
function capture(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(err.trim() || `${command} exited ${code}`))));
  });
}

/** The process is one of this worktree's: its command line carries the path, so a recycled pid is never mistaken. */
async function ours(pid, needle = `${ROOT}/`) {
  if (!pid) return false;
  return capture("ps", ["-ww", "-o", "command=", "-p", String(pid)]).then(
    (command) => command.includes(needle),
    () => false,
  );
}

const docker = (...args) => capture("docker", args);

// Who starts and who stops agree through the process table, not through a file: a command is in it from its first
// instant to its last. `up` and `run` go on only when no other command of this worktree is there. `down` first stops
// every `up` and `run`, waits until they have ended, and only then reads what was left.
async function others() {
  const table = await capture("ps", ["-ww", "-A", "-o", "pid=,command="]);
  return table.split("\n").flatMap((line) => {
    const [, pid, program, rest] = line.match(/^\s*(\d+)\s+(\S+) (.*)$/) ?? [];
    if (!/(^|\/)node$/.test(program) || !rest.startsWith(`${SELF} `) || Number(pid) === process.pid) return [];
    const command = rest.slice(SELF.length + 1).split(" ")[0];
    return ["up", "run", "down"].includes(command) ? [{ pid: Number(pid), command }] : [];
  });
}

async function takeTurn() {
  for (let i = 0; ; i++) {
    const alive = await others();
    check();
    if (alive.length === 0) return;
    // Two that start at once see each other: the higher pid leaves at once and the lower one gives it 5 s to do so.
    if (i === 50 || alive.some((other) => other.command === "down" || other.pid < process.pid)) {
      throw new Failure(`another verify.sh is running in this worktree (pid ${alive[0].pid}). Wait for it, or run: ${DOWN}`);
    }
    await sleep(100);
  }
}

async function stopOthers() {
  const told = new Set();
  for (let i = 0; ; i++) {
    const alive = (await others()).filter((other) => other.command !== "down");
    if (alive.length === 0) return;
    for (const { pid, command } of alive) {
      // On SIGTERM it stops what it started and ends. One that has not after 30 s, such as a suspended one, is killed.
      if (told.has(pid) && i < 300) continue;
      if (!told.has(pid)) console.log(`stopping the ${command} that is running (pid ${pid})`);
      told.add(pid);
      try {
        process.kill(pid, i < 300 ? "SIGTERM" : "SIGKILL");
      } catch {}
    }
    await sleep(100);
  }
}

/** Some errors, such as a refused connection to both addresses of localhost, come with an empty message. */
const why = (e) => e.message || e.errors?.[0]?.message || e.code || String(e);

async function serverAnswers(between = () => {}) {
  for (let i = 0; ; i++) {
    between();
    try {
      return await query("postgres", "select 1");
    } catch (e) {
      if (i === 60) throw new Failure(`the database on :${DB_PORT} does not answer: ${why(e)}`);
      await sleep(500);
    }
  }
}

// The database container is never verify's: it starts one that is stopped, and never stops any.
async function ensureDatabaseServer() {
  if (!(await listening(DB_PORT))) {
    const running = await docker("inspect", "-f", "{{.State.Running}}", DB_CONTAINER).catch((e) => {
      if (!/no such (object|container)/i.test(e.message)) {
        throw new Failure(`no database: nothing on :${DB_PORT} and Docker does not answer. Start Docker and run this again (${e.message.split("\n")[0]})`);
      }
      throw new Failure(`no database: nothing on :${DB_PORT} and no container ${DB_CONTAINER} to start. Run \`docker compose up -d\` in the main checkout`);
    });
    if (running !== "true") {
      // `docker start`, not `docker compose up`: from a worktree that recreates the container with this worktree's paths.
      await docker("start", DB_CONTAINER).catch((e) => {
        throw new Failure(`no database: cannot start ${DB_CONTAINER}: ${why(e)}`);
      });
      console.log(`started ${DB_CONTAINER}, which was stopped; verify leaves it running`);
    }
  }
  await serverAnswers(check);
}

async function teardown({ keepLogs = false } = {}) {
  // Its own children from memory. Those of a run that was killed from the state file, checked, as a pid can be reused.
  const left = new Map(children);
  for (const [name, pid] of Object.entries(readState()?.pids ?? {})) if (!left.has(pid) && (await ours(pid))) left.set(pid, name);
  for (const [pid, name] of left) {
    if (!signalGroup(pid, 0)) continue;
    await stopGroup(pid);
    console.log(`stopped ${name}`);
  }
  children.clear();
  if (await listening(DB_PORT)) {
    try {
      await serverAnswers();
      await query("postgres", `drop database if exists ${DB} with (force)`);
      console.log(`dropped ${DB}`);
    } catch (e) {
      // The state file stays, so `down` can be run again.
      throw new Failure(`could not drop ${DB}: ${why(e)}. Once the server answers, run: ${DOWN}`);
    }
  } else {
    console.log(`no database server on :${DB_PORT}: ${DB}, if it is there, stays until you start the server and run: ${DOWN}`);
  }
  rmSync(keepLogs ? STATE_FILE : STATE, { recursive: true, force: true });
}

// The end of a step's log, without the stack frames: the file has them.
function tail(log) {
  try {
    const lines = readFileSync(log, "utf8").split("\n").slice(-20);
    return `==> ${log} <==\n${lines.filter((line) => !/^\s+at /.test(line)).join("\n")}`;
  } catch {
    return `no log left at ${log}`;
  }
}

async function up() {
  await takeTurn();
  const before = readState();
  if (before) {
    if (before.kept && (await ours(before.pids.api)) && (await ours(before.pids.web))) throw new Failure(`already up. To stop it, run: ${DOWN}`);
    console.log("cleaning up what an earlier run left");
    await teardown();
  }
  // A port asked for and taken stops here, before anything is created.
  await choosePort("API_PORT", 3100);
  await choosePort("WEB_PORT", 5183);
  check();
  mkdirSync(STATE, { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify({ pids: {} }));
  try {
    await create();
    check();
  } catch (e) {
    if (e.log) console.error(tail(e.log));
    await teardown({ keepLogs: true }).then(
      () => console.error(`nothing left running; logs stay in ${STATE}`),
      (problem) => console.error(`cleanup failed: ${problem.message}. Run: ${DOWN}`),
    );
    throw e;
  }
}

async function create() {
  const env = { DATABASE_URL: dbUrl(DB) };
  await ensureDatabaseServer();
  await query("postgres", `drop database if exists ${DB} with (force)`);
  await query("postgres", `create database ${DB}`);
  await mustStep("migrate", [...IN_ROOT, "db:migrate"], { command: "pnpm", env });
  await mustStep("widget", [...IN_ROOT, "--filter", "@opencovers/widget", "build"], { command: "pnpm", env });

  let apiPort = 3099;
  let webPort = 5182;
  // Two instances that start at once can choose the same port: the one that loses looks further on.
  for (let attempt = 1; ; attempt++) {
    apiPort = await choosePort("API_PORT", apiPort + 1);
    webPort = await choosePort("WEB_PORT", webPort + 1);
    try {
      // node, not `pnpm start`, so the pid is the server itself.
      await startServer("api", ["--import", "tsx", path.join(ROOT, "apps/api/src/index.ts")], `listening on port ${apiPort} `, {
        cwd: path.join(ROOT, "apps/api"),
        env: {
          ...env,
          PORT: String(apiPort),
          RATE_LIMIT: "off",
          DIETARY: "on",
          BETTER_AUTH_URL: `http://localhost:${apiPort}`,
          TRUSTED_ORIGINS: `http://localhost:${webPort},http://localhost:5173,http://localhost:${apiPort}`,
        },
      });
      await startServer("web", [path.join(scripts, "web.mjs")], `web ready on ${webPort}`, {
        env: { ROOT, API_PORT: String(apiPort), WEB_PORT: String(webPort) },
      });
      // Only now are the ports ours: a journey, `doctor` and the lifecycle check believe what the state says.
      save({ apiPort, webPort });
      break;
    } catch (e) {
      if (!(e instanceof PortTaken) || attempt === 5) throw e;
      for (const pid of children.keys()) await stopGroup(pid);
      children.clear();
    }
  }

  await mustStep("seed", [...IN_ROOT, "--filter", "@opencovers/api", "demo:seed"], { command: "pnpm", env: { ...env, ALLDAY: "1", BASE: `http://localhost:${apiPort}` } });
  const widget = readFileSync(path.join(STATE, "seed.log"), "utf8").match(/Booking widget: \S+/)?.[0];
  console.log(widget?.replace("http://localhost:5173", `http://localhost:${webPort}`));
  console.log(`staff app: http://localhost:${webPort}  (demo@opencovers.test / demo-password-123)`);
  console.log(`state and logs: ${STATE}`);
}

async function doctor() {
  const state = readState() ?? { pids: {} };
  const web = `http://localhost:${state.webPort}`;
  const checks = {
    "api process is ours": () => ours(state.pids.api),
    "web process is ours": () => ours(state.pids.web),
    [`api health on ${state.apiPort}`]: async () => (await fetch(`http://localhost:${state.apiPort}/health`)).ok,
    [`staff app on ${state.webPort}`]: async () => (await fetch(`${web}/`)).ok,
    "demo sign-in through the proxy": async () =>
      (
        await fetch(`${web}/api/auth/sign-in/email`, {
          method: "POST",
          headers: { origin: web, "content-type": "application/json" },
          body: JSON.stringify({ email: "demo@opencovers.test", password: "demo-password-123" }),
        })
      ).ok,
    "seed has bookings today": async () => (await query(DB, "select count(*) as n from reservations where starts_at::date = now()::date"))[0].n > 0,
  };
  console.log(`head ${execFileSync("git", ["-C", ROOT, "log", "--oneline", "-1"], { encoding: "utf8" }).trim()}`);
  let bad = 0;
  for (const [name, test] of Object.entries(checks)) {
    const ok = await Promise.resolve()
      .then(test)
      .catch(() => false);
    console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
    if (!ok) bad = 1;
  }
  return bad;
}

// A journey that needs more than one pass names them here; every other file in journeys/ runs once.
const PASSES = { guests: ["tablet", "phone", "keyboard"] };

async function run() {
  await up();
  const results = [];
  let failed = true;
  try {
    const journeys = readdirSync(path.join(scripts, "journeys")).filter((file) => file.endsWith(".mjs") && !file.startsWith("."));
    for (const file of journeys.sort()) {
      const name = file.replace(/\.mjs$/, "");
      for (const pass of PASSES[name] ?? [null]) {
        const code = await step([path.join(scripts, "journeys", file), ...(pass ? [pass] : [])], {});
        results.push(`${code === 0 ? "ok  " : "FAIL"} ${name}${pass ? ` ${pass}` : ""}`);
      }
    }
    failed = results.some((line) => line.startsWith("FAIL"));
  } finally {
    console.log(results.join("\n"));
    await teardown({ keepLogs: failed });
    if (failed) console.log(`server logs stay in ${STATE}`);
  }
  return failed ? 1 : 0;
}

// An instance brought up by hand outlives this process. One that `run` brought up belongs to the run.
const keep = async () => {
  await up();
  save({ kept: true });
};
const down = async () => {
  await stopOthers();
  await teardown();
};
const commands = { up: keep, doctor, down, run };
const command = commands[process.argv[2]];
if (!command) {
  console.error("usage: verify.sh up|doctor|down|run");
  process.exit(2);
}
try {
  process.exitCode = (await command()) ?? 0;
} catch (e) {
  if (!(e instanceof Interrupted)) console.error(e instanceof Failure ? e.message : e);
  process.exitCode = 1;
}
// Whatever the interrupted step made of it, the exit code says who stopped us.
if (interrupted) {
  console.error(`interrupted by ${interrupted}`);
  process.exitCode = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 }[interrupted];
}
