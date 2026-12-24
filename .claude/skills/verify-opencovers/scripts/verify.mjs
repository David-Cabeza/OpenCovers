// up | doctor | down | run. One verification instance per worktree: its own database, ports and processes.
// Node, not shell tools, so it behaves the same on macOS and Linux.
import { execFileSync, spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DB, DB_PORT, dbUrl, listening, query, readState, ROOT, STATE, STATE_FILE } from "./instance.mjs";

const scripts = import.meta.dirname;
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
function start(args, { cwd = ROOT, env, log, command = process.execPath }) {
  const fd = log ? openSync(log, "w") : null;
  const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, detached: true, stdio: ["ignore", fd ?? "inherit", fd ?? "inherit"] });
  if (fd !== null) closeSync(fd);
  child.done = new Promise((resolve) => {
    child.on("error", (e) => resolve(e.message));
    child.on("exit", (code, signal) => resolve(code ?? signal));
  });
  return child;
}

async function step(args, options) {
  check();
  const child = start(args, options);
  running.add(child.pid);
  record("step", child.pid);
  const code = await child.done;
  await stopGroup(child.pid);
  running.delete(child.pid);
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
  const child = start(args, { ...options, log });
  record(name, child.pid);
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

const CLAIMS = `${path.basename(STATE)}.claim.`;

/** The pid of another `up` or `run` alive in this worktree. The claims of dead ones are removed on the way. */
async function otherClaim() {
  for (const file of readdirSync(tmpdir())) {
    const pid = Number(file.slice(CLAIMS.length));
    if (!file.startsWith(CLAIMS) || pid === process.pid) continue;
    if (await ours(pid, "verify.mjs")) return pid;
    rmSync(path.join(tmpdir(), file), { force: true });
  }
}

// One `up` or `run` at a time in a worktree. Each leaves its claim before it looks for others, so of two that start at
// once at most one goes on, and it does so before anything of the other is read or removed.
async function claim() {
  const mine = path.join(tmpdir(), `${CLAIMS}${process.pid}`);
  process.on("exit", () => rmSync(mine, { force: true }));
  for (let attempt = 1; ; attempt++) {
    writeFileSync(mine, "");
    const other = await otherClaim();
    if (!other) return;
    rmSync(mine);
    if (attempt === 5) throw new Failure(`another verify.sh is running in this worktree (pid ${other}). Wait for it, or run: ${DOWN}`);
    // Two that saw each other both stepped back: a different wait each lets one through.
    await sleep(Math.random() * 200);
  }
}

async function serverAnswers() {
  for (let i = 0; ; i++) {
    try {
      return await query("postgres", "select 1");
    } catch (e) {
      if (i === 60) throw new Failure(`the database on :${DB_PORT} does not answer: ${e.message}`);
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
        throw new Failure(`no database: cannot start ${DB_CONTAINER}: ${e.message}`);
      });
      console.log(`started ${DB_CONTAINER}, which was stopped; verify leaves it running`);
    }
  }
  await serverAnswers();
  check();
}

async function teardown({ keepLogs = false } = {}) {
  const state = readState();
  for (const name of ["step", "web", "api"]) {
    const pid = state?.pids[name];
    if (!(await ours(pid))) continue;
    await stopGroup(pid);
    console.log(`stopped ${name}`);
  }
  if (await listening(DB_PORT)) {
    try {
      await serverAnswers();
      await query("postgres", `drop database if exists ${DB} with (force)`);
      console.log(`dropped ${DB}`);
    } catch (e) {
      // The state file stays, so `down` can be run again.
      throw new Failure(`could not drop ${DB}: ${e.message}. Once the server answers, run: ${DOWN}`);
    }
  } else {
    console.log(`no database server on :${DB_PORT}: ${DB}, if it is there, stays until you start the server and run: ${DOWN}`);
  }
  rmSync(keepLogs ? STATE_FILE : STATE, { recursive: true, force: true });
}

async function up() {
  await claim();
  const before = readState();
  if (before) {
    if (before.kept && (await ours(before.pids.api)) && (await ours(before.pids.web))) throw new Failure(`already up. To stop it, run: ${DOWN}`);
    console.log("cleaning up what an earlier run left");
    await teardown();
  }
  // A port asked for and taken stops here, before anything is created.
  await choosePort("API_PORT", 3100);
  await choosePort("WEB_PORT", 5183);
  mkdirSync(STATE, { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify({ pids: {} }));
  try {
    await create();
    check();
  } catch (e) {
    if (e.log) console.error(`==> ${e.log} <==\n${readFileSync(e.log, "utf8").split("\n").slice(-20).join("\n")}`);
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
      for (const name of ["api", "web"]) await stopGroup(readState().pids[name]);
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
  await otherClaim();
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
