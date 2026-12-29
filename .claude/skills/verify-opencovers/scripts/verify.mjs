// up | doctor | down | run. One verification instance per worktree: its own database, ports and processes.
// Node, not shell tools, so it behaves the same on macOS and Linux.
import { execFileSync, spawn } from "node:child_process";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { servedState, sha256 } from "./evidence.mjs";
import { DB, DB_PORT, dbUrl, findOwner, FOLDER, listening, PORTS, query, readState, ROOT, STATE, STATE_FILE } from "./instance.mjs";
import { compare, recorrido, walked } from "./kept.mjs";
import { minimums, readMap } from "./map.mjs";

const scripts = import.meta.dirname;
const DB_CONTAINER = process.env.VERIFY_DB_CONTAINER ?? "opencovers-db-1";
const DOWN = ".claude/skills/verify-opencovers/scripts/verify.sh down";

class Failure extends Error {
  constructor(message, log) {
    super(message);
    this.log = log;
  }
}
class Interrupted extends Error {}

// A closed terminal or pipe must not stop the cleanup half way.
process.stdout.on("error", () => {});
process.stderr.on("error", () => {});

let interrupted = null;
let stopAsked;
const toStop = new Promise((resolve) => (stopAsked = resolve));
const running = new Set();
// What this process started and has not stopped, by pid. It never signals any other process.
const children = new Map();
const signalGroup = (pid, signal) => {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
};
const EXIT = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
function interrupt(by) {
  if (interrupted) return;
  // One that holds no folder has started nothing: it ends at once, also while it waits on whatever holds the port.
  if (!owner.listening) process.exit(EXIT[by]);
  interrupted = by;
  stopAsked();
  // SIGINT whatever arrived: on it Playwright closes its browser and exits.
  for (const pid of running) signalGroup(pid, "SIGINT");
  setTimeout(() => running.forEach((pid) => signalGroup(pid, "SIGKILL")), 10_000).unref();
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, interrupt);
const check = () => {
  if (interrupted) throw new Interrupted(interrupted);
};

async function stopGroup(pid) {
  for (const [signal, tries] of [["SIGTERM", 150], ["SIGKILL", 50]]) {
    if (!signalGroup(pid, signal)) return;
    for (let i = 0; i < tries; i++) {
      await sleep(100);
      if (!signalGroup(pid, 0)) return;
    }
  }
  throw new Failure(`process group ${pid} does not end`);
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

// Ready is our own process saying so. A port that answers can belong to another instance that started first.
async function startServer(name, args, ready, options) {
  const log = path.join(STATE, `${name}.log`);
  const child = start(name, args, { ...options, log });
  let ended;
  child.done.then((code) => (ended = code));
  for (let i = 0; i < 600; i++) {
    check();
    const out = readFileSync(log, "utf8");
    if (out.includes(ready)) {
      child.unref();
      return child;
    }
    if (ended !== undefined) throw new Failure(`${name} exited (${ended})`, log);
    await sleep(100);
  }
  throw new Failure(`${name} not ready after 60 s`, log);
}

// For docker, also while cleaning up: in its own group, so a Ctrl-C at the terminal cannot cut it short.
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

const docker = (...args) => capture("docker", args);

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

// The one `up` or `run` of a folder is the one that has the folder's port, first as UDP: the system gives that to one
// process, in one step, and frees it when that process dies, however it dies. From that step on it also keeps what
// others ask there. A TCP port takes two steps, and Linux can refuse it to both of two that arrive together.
const greeting = `verify ${FOLDER} ${process.pid}\n`;
const claim = createSocket("udp4", (_, asker) => claim.send(greeting, asker.port, asker.address)).unref();

// Only the one that has the folder stops what it started, and `down` asks it to, over TCP.
const askers = new Set();
const owner = createServer((socket) => {
  askers.add(socket.unref());
  socket.on("error", () => {});
  socket.on("close", () => askers.delete(socket));
  socket.on("data", (data) => String(data) === "stop\n" && interrupt("down"));
  socket.write(greeting);
});
// A `down` that waits is told "done" only when `clean`: this process knows that it leaves nothing running.
let clean = false;
let failure = "";
const look = (...ports) => `lsof -nP ${ports.map((port) => `-iTCP:${port}`).join(" ")} -sTCP:LISTEN`;

/** The pid of the `up` or `run` that has the claim, or undefined: whatever else has it gets 5 s, as in `findOwner`. */
async function claimant() {
  const asker = createSocket("udp4");
  asker.send("who", PORTS.owner, "127.0.0.1");
  const [said] = await Promise.race([once(asker, "message"), sleep(5000, [""], { ref: false })]);
  asker.close();
  return String(said).match(`^verify ${FOLDER} (\\d+)\n`)?.[1];
}

async function takeFolder() {
  const refusal = (socket, take) => new Promise((resolve) => socket.on("error", resolve)[take](PORTS.owner, "127.0.0.1", () => resolve()));
  const claimed = await refusal(claim, "bind");
  const refused = claimed ?? (await refusal(owner, "listen"));
  if (!refused) return;
  const other = claimed ? { pid: await claimant() } : await findOwner();
  other?.socket?.destroy();
  if (other?.pid) throw new Failure(`another verify.sh is running in this worktree (pid ${other.pid}). Wait for it, or run: ${DOWN}`);
  const lsof = claimed ? `lsof -nP -iUDP:${PORTS.owner}` : look(PORTS.owner);
  throw new Failure(`port ${PORTS.owner}, which this worktree needs, is taken (${refused.code}) and no verify.sh of it answers there: ${lsof}`);
}

async function teardown({ keepLogs = false } = {}) {
  clean = false;
  for (const [pid, name] of children) {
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
      throw new Failure(`could not drop ${DB}: ${why(e)}. Its processes are stopped; the next up drops it`);
    }
  } else {
    console.log(`no database server on :${DB_PORT}: ${DB}, if it is there, stays until the next up drops it`);
  }
  rmSync(keepLogs ? STATE_FILE : STATE, { recursive: true, force: true });
  clean = true;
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
  await takeFolder();
  // A taken port stops here, before anything is created or removed: behind it can be the server of a killed `up`.
  for (const [name, port] of [["API_PORT", PORTS.api], ["WEB_PORT", PORTS.web]]) {
    if (await listening(port)) throw new Failure(`port ${port} is taken, by a server that a killed up left or by another program (${look(port)}). Set ${name} to a free one`);
  }
  clean = true;
  check();
  rmSync(STATE, { recursive: true, force: true });
  mkdirSync(STATE, { recursive: true });
  try {
    const servers = await create();
    check();
    return servers;
  } catch (e) {
    if (e.log) console.error(tail(e.log));
    await teardown({ keepLogs: true });
    console.error(`nothing left running; logs stay in ${STATE}`);
    throw e;
  }
}

async function create() {
  // Read before anything is built or started: what the servers run is what the evidence of a journey is about.
  const served = servedState(ROOT);
  const env = { DATABASE_URL: dbUrl(DB) };
  await ensureDatabaseServer();
  await query("postgres", `drop database if exists ${DB} with (force)`);
  await query("postgres", `create database ${DB}`);
  await mustStep("migrate", ["db:migrate"], { command: "pnpm", env });
  await mustStep("widget", ["--filter", "@opencovers/widget", "build"], { command: "pnpm", env });
  served.builds["apps/widget/dist"] = Date.now();

  const { api: apiPort, web: webPort } = PORTS;
  // node, not `pnpm start`, so the pid is the server itself.
  const api = await startServer("api", ["--import", "tsx", path.join(ROOT, "apps/api/src/index.ts")], `listening on port ${apiPort} `, {
    cwd: path.join(ROOT, "apps/api"),
    env: {
      ...env,
      PORT: String(apiPort),
      RATE_LIMIT: "off",
      DIETARY: "on",
      // Without an address where anyone can report a logo, the instance takes no upload.
      LOGO_TAKEDOWN_CONTACT: "avisos@example.com",
      BETTER_AUTH_URL: `http://localhost:${apiPort}`,
      TRUSTED_ORIGINS: `http://localhost:${webPort},http://localhost:5173,http://localhost:${apiPort}`,
    },
  });
  const web = await startServer("web", [path.join(scripts, "web.mjs")], `web ready on ${webPort}`, {
    env: { ROOT, API_PORT: String(apiPort), WEB_PORT: String(webPort) },
  });
  // Only now are the ports ours: a journey and `doctor` believe what the state says.
  writeFileSync(STATE_FILE, JSON.stringify({ apiPort, webPort, ...served }));

  await mustStep("seed", ["--filter", "@opencovers/api", "demo:seed"], { command: "pnpm", env: { ...env, ALLDAY: "1", BASE: `http://localhost:${apiPort}` } });
  // The demo's service closes for the night, and then a journey that books or seats now is refused. A service from one
  // day change to the next is open at every hour.
  await query(DB, "update services s set open_start = v.day_change_time, open_end = v.day_change_time from venues v where v.id = s.venue_id");
  const widget = readFileSync(path.join(STATE, "seed.log"), "utf8").match(/Booking widget: \S+/)?.[0];
  console.log(widget?.replace("http://localhost:5173", `http://localhost:${webPort}`));
  console.log(`staff app: http://localhost:${webPort}  (demo@opencovers.test / demo-password-123)`);
  console.log(`state and logs: ${STATE}`);
  return [api, web];
}

async function doctor() {
  const state = readState() ?? {};
  const web = `http://localhost:${state.webPort}`;
  const other = await findOwner();
  other?.socket.destroy();
  const checks = {
    "its up or run is there": () => other !== null,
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

async function run() {
  const kept = await compare(ROOT);
  if (kept.problems.length) {
    console.error(kept.problems.join("\n"));
    return 1;
  }
  const warnings = kept.notCompared ? [`WARNING: ${kept.notCompared}`] : [];
  for (const warning of warnings) console.log(warning);
  await up();
  const results = [];
  const notes = [...warnings];
  let failed = true;
  // One new folder for this run, with the evidence of each function in a folder of its own inside.
  const evidence = path.join(ROOT, ".audit/verify", `${new Date().toISOString().replace(/[:.]/g, "-")}-run`);
  // CI runs the journeys and the passes it ran before the newer ones, which are walked on a contributor's machine: no
  // minutes are added there, but for a journey that the branch changes.
  const entries = Object.entries(readMap().journeys);
  try {
    // `run NAME` runs that journey alone.
    const only = process.argv[3];
    const journeys = only ? [`${only}.mjs`] : readdirSync(path.join(scripts, "journeys")).filter((file) => file.endsWith(".mjs") && !file.startsWith("."));
    for (const file of journeys.sort()) {
      const name = file.replace(/\.mjs$/, "");
      const [funcion = name, entry = {}] = entries.find(([, found]) => found.journey === file) ?? [];
      const { local, passes = [""], ci_passes: ciPasses = passes } = entry;
      if (!only && local && process.env.CI && !kept.changed.has(funcion)) {
        results.push(`skip ${name} (walked locally, not in CI)`);
        continue;
      }
      for (const pass of process.env.CI ? ciPasses : passes) {
        const folder = path.join(evidence, funcion);
        const before = recorrido(folder);
        const code = await step([path.join(scripts, "journeys", file), ...pass.split(" ").filter(Boolean)], { env: { VERIFY_EVIDENCE: evidence } });
        const { failed: short, note } = code === 0 ? walked(before, recorrido(folder), minimums(entry)[pass]) : {};
        const walk = `${name}${pass ? ` ${pass}` : ""}`;
        results.push(`${code === 0 && !short ? "ok  " : "FAIL"} ${walk}${short ? `: ${short}` : ""}`);
        if (note) notes.push(`note ${walk}: ${note}`);
      }
    }
    failed = results.some((line) => line.startsWith("FAIL"));
  } finally {
    console.log([...results, ...notes].join("\n"));
    for (const line of recorridos(evidence)) console.log(line);
    await teardown({ keepLogs: failed });
    if (failed) console.log(`server logs stay in ${STATE}`);
  }
  return failed ? 1 : 0;
}

/** One line for each function walked: its result and the sha256 of its `recorrido.json`. */
function recorridos(folder) {
  if (!existsSync(folder)) return [];
  return readdirSync(folder).sort().flatMap((name) => {
    const file = path.join(folder, name, "recorrido.json");
    if (!existsSync(file)) return [];
    const { funcion, resultado, limpio } = JSON.parse(readFileSync(file, "utf8"));
    return [`recorrido ${funcion}: ${resultado}${limpio ? "" : " (limpio: false)"} sha256 ${sha256(file)}`];
  });
}

// `up` stays in front of what it started, until Ctrl-C, a signal, `down`, or the end of one of its servers.
async function keep() {
  const servers = await up();
  console.log(`ready. Ctrl-C here, or ${DOWN}, stops it`);
  const died = await Promise.race([toStop, ...servers.map((server) => server.done.then((code) => `${children.get(server.pid)} exited (${code})`))]);
  await teardown({ keepLogs: Boolean(died) });
  if (died) throw new Failure(`${died}; the rest is stopped, logs stay in ${STATE}`);
}

async function down() {
  const other = await findOwner();
  const { apiPort, webPort } = readState() ?? { apiPort: PORTS.api, webPort: PORTS.web };
  const unknown = `so down cannot know whether its servers are running; look with: ${look(PORTS.owner, apiPort, webPort)}`;
  if (!other) throw new Failure(`nothing was stopped: no up or run of this worktree answers, ${unknown}`);
  console.log(`asking the verify.sh that is running (pid ${other.pid}) to stop, and waiting for it`);
  other.socket.write("stop\n");
  const said = await Promise.race([other.closed, sleep(120_000, null, { ref: false })]);
  other.socket.destroy();
  if (said === "done") return console.log("it has stopped everything it started");
  if (said === null) throw new Failure(`pid ${other.pid} is still stopping after 120 s; run down again to wait for it`);
  throw new Failure(said || `pid ${other.pid} ended without saying that all stopped, ${unknown}`);
}

const commands = { up: keep, doctor, down, run };
const command = commands[process.argv[2]];
if (!command) {
  console.error("usage: verify.sh up|doctor|down|run [journey]");
  process.exit(2);
}
try {
  process.exitCode = (await command()) ?? 0;
} catch (e) {
  if (!(e instanceof Interrupted)) console.error(e instanceof Failure ? e.message : e);
  failure = why(e);
  process.exitCode = 1;
}
if (owner.listening) {
  owner.close();
  claim.close();
  for (const socket of askers) socket.end(clean ? "done" : failure);
}
// Whatever the interrupted step made of it, the exit code says which signal stopped us.
if (interrupted === "down") console.error("stopped by down");
else if (interrupted) {
  console.error(`interrupted by ${interrupted}`);
  process.exitCode = EXIT[interrupted];
}
