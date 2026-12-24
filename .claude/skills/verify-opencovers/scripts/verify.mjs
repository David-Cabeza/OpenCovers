// up | doctor | down | run. One verification instance per worktree: its own database, ports and processes.
// Node, not shell tools, so it behaves the same on macOS and Linux.
import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DB, DB_PORT, dbUrl, listening, query, readState, ROOT, STATE, STATE_FILE } from "./instance.mjs";

const scripts = import.meta.dirname;
const DB_CONTAINER = process.env.VERIFY_DB_CONTAINER ?? "opencovers-db-1";
// Written when this script starts the shared database container, so that the last instance to leave stops it again.
const STARTED = path.join(tmpdir(), `verify-started-${DB_CONTAINER}`);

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
  save({ pids: { ...readState().pids, [name]: child.pid } });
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

/** The process is one of this worktree's: its command line carries the path, so a recycled pid is never mistaken. */
function ours(pid, needle = `${ROOT}/`) {
  if (!pid) return false;
  try {
    return execFileSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" }).includes(needle);
  } catch {
    return false;
  }
}

const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const startedAt = () => docker("inspect", "-f", "{{.State.StartedAt}}", DB_CONTAINER);

// An interrupt waits for this to end: a server that is still starting cannot be asked who uses it.
async function ensureDatabaseServer() {
  let started = false;
  if (!(await listening(DB_PORT))) {
    try {
      // `docker start`, not `docker compose up`: from a worktree that recreates the container with this worktree's paths.
      docker("start", DB_CONTAINER);
    } catch {
      throw new Failure("no database: run `docker compose up -d` in the main checkout");
    }
    started = true;
    writeFileSync(STARTED, startedAt());
  }
  for (let i = 0; ; i++) {
    try {
      await query("postgres", "select 1");
      break;
    } catch (e) {
      if (i < 60) {
        await sleep(500);
        continue;
      }
      if (started) {
        docker("stop", DB_CONTAINER);
        rmSync(STARTED, { force: true });
      }
      throw new Failure(`no database on :${DB_PORT}: ${e.message}`);
    }
  }
  check();
}

async function releaseDatabaseServer() {
  if (!existsSync(STARTED)) return;
  // A container started again since by someone else is theirs.
  if (startedAt() === readFileSync(STARTED, "utf8")) {
    const [{ users }] = await query(
      "postgres",
      `select (select count(*) from pg_database where datname like 'opencovers\\_verify\\_%')
            + (select count(*) from pg_stat_activity where backend_type = 'client backend' and pid <> pg_backend_pid()) as users`,
    );
    if (Number(users) > 0) return;
    docker("stop", DB_CONTAINER);
    console.log(`stopped ${DB_CONTAINER}, which verify had started`);
  }
  rmSync(STARTED, { force: true });
}

async function teardown({ keepLogs = false } = {}) {
  const state = readState();
  for (const name of ["web", "api"]) {
    const pid = state?.pids[name];
    if (!ours(pid)) continue;
    await stopGroup(pid);
    console.log(`stopped ${name}`);
  }
  if (await listening(DB_PORT)) {
    await query("postgres", `drop database if exists ${DB} with (force)`);
    console.log(`dropped ${DB}`);
    await releaseDatabaseServer();
  } else {
    console.log(`no database server on :${DB_PORT}, so ${DB} was not dropped`);
  }
  rmSync(keepLogs ? STATE_FILE : STATE, { recursive: true, force: true });
}

async function up() {
  const before = readState();
  if (before && (ours(before.owner, "verify.mjs") || ours(before.pids.api) || ours(before.pids.web))) {
    throw new Failure("already up (run down first)");
  }
  // A port asked for and taken stops here, before anything is created.
  await choosePort("API_PORT", 3100);
  await choosePort("WEB_PORT", 5183);
  mkdirSync(STATE, { recursive: true });
  rmSync(STATE_FILE, { force: true });
  writeFileSync(STATE_FILE, JSON.stringify({ owner: process.pid, pids: {} }), { flag: "wx" });
  try {
    await create();
    check();
  } catch (e) {
    if (e.log) console.error(`==> ${e.log} <==\n${readFileSync(e.log, "utf8").split("\n").slice(-20).join("\n")}`);
    await teardown({ keepLogs: true });
    console.error(`nothing left running; logs stay in ${STATE}`);
    throw e;
  }
}

async function create() {
  const env = { DATABASE_URL: dbUrl(DB) };
  await ensureDatabaseServer();
  await query("postgres", `drop database if exists ${DB} with (force)`);
  await query("postgres", `create database ${DB}`);
  await mustStep("migrate", ["db:migrate"], { command: "pnpm", env });
  await mustStep("widget", ["--filter", "@opencovers/widget", "build"], { command: "pnpm", env });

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
      for (const pid of Object.values(readState().pids)) await stopGroup(pid);
    }
  }

  await mustStep("seed", ["--filter", "@opencovers/api", "demo:seed"], { command: "pnpm", env: { ...env, ALLDAY: "1", BASE: `http://localhost:${apiPort}` } });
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
    for (const file of readdirSync(path.join(scripts, "journeys")).sort()) {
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

const down = () => teardown();
const commands = { up, doctor, down, run };
const command = commands[process.argv[2]];
if (!command) {
  console.error("usage: verify.sh up|doctor|down|run");
  process.exit(2);
}
try {
  process.exitCode = (await command()) ?? 0;
} catch (e) {
  if (e instanceof Interrupted) {
    console.error(`interrupted by ${e.message}`);
    process.exitCode = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 }[e.message];
  } else {
    console.error(e instanceof Failure ? e.message : e);
    process.exitCode = 1;
  }
}
