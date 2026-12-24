// Proves that verify.sh leaves nothing behind when a port is taken, when it fails, when it is interrupted and when two
// folders verify at once. `node lifecycle.mjs [OTHER_CHECKOUT]`: the last case needs a second checkout with its
// dependencies installed. Exit 0 pass, 1 fail.
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import * as here from "./instance.mjs";

const SKILL = ".claude/skills/verify-opencovers/scripts";

const table = () =>
  execFileSync("ps", ["-ww", "-A", "-o", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
    .split("\n")
    .flatMap((line) => {
      const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
      return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] }] : [];
    });

/** Starts verify.sh and remembers every process and port it used. */
function launch(instance, command, env = {}) {
  const child = spawn("bash", [path.join(instance.ROOT, SKILL, "verify.sh"), command], {
    env: { ...process.env, ...env },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const used = { instance, child, output: "", pids: new Set([child.pid]), ports: new Set() };
  child.stdout.on("data", (chunk) => (used.output += chunk));
  child.stderr.on("data", (chunk) => (used.output += chunk));
  const watch = setInterval(() => {
    for (const p of table()) if (used.pids.has(p.ppid)) used.pids.add(p.pid);
    const state = instance.readState();
    for (const port of [state?.apiPort, state?.webPort]) if (port) used.ports.add(port);
  }, 100);
  used.done = new Promise((resolve) => child.on("close", (code, signal) => resolve(code ?? signal))).finally(() => clearInterval(watch));
  return used;
}

const need = (ok, why) => {
  if (!ok) throw new Error(why);
};

async function until(used, ready, what) {
  for (let i = 0; i < 1200; i++) {
    if (ready()) return;
    need(used.child.exitCode === null, `ended before ${what}`);
    await sleep(100);
  }
  throw new Error(`never reached ${what}`);
}

async function leftNothing({ instance, pids, ports }) {
  const { ROOT, DB, STATE_FILE, readState, listening, query } = instance;
  const mine = [`${ROOT}/apps/`, `${ROOT}/${SKILL}/web.mjs`, `${ROOT}/${SKILL}/journeys/`];
  let alive;
  for (let i = 0; i < 100; i++) {
    alive = table().filter((p) => pids.has(p.pid) || mine.some((part) => p.command.includes(part)));
    if (alive.length === 0) break;
    await sleep(100);
  }
  need(alive.length === 0, `processes left: ${alive.map((p) => `${p.pid} ${p.command.slice(0, 80)}`).join("; ")}`);
  for (const port of ports) need(!(await listening(port)), `port ${port} still answers`);
  need(readState() === null, `${STATE_FILE} left`);
  const rows = await query("postgres", `select 1 from pg_database where datname = '${DB}'`).catch((e) => {
    // No server is the state verify found it in: there is no database to leave behind.
    if (e.code === "ECONNREFUSED" || e instanceof AggregateError) return [];
    throw e;
  });
  need(rows.length === 0, `database ${DB} left`);
}

let failed = 0;
async function scenario(name, body) {
  const started = Date.now();
  const launched = [];
  const track = (...args) => {
    launched.push(launch(...args));
    return launched.at(-1);
  };
  try {
    const evidence = await body(track);
    console.log(`ok    ${name} (${evidence}, ${Math.round((Date.now() - started) / 1000)} s)`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}: ${e.message}`);
    for (const used of launched) {
      console.log(used.output.split("\n").slice(-30).join("\n"));
      if (used.child.exitCode === null) used.child.kill("SIGTERM");
      await used.done;
    }
  }
}

await scenario("a port already taken", async (start) => {
  const holder = createServer().listen(0);
  await new Promise((resolve) => holder.once("listening", resolve));
  try {
    const { port } = holder.address();
    const up = start(here, "up", { API_PORT: String(port) });
    need((await up.done) === 1, `exit ${await up.done}`);
    need(up.output.includes(`port ${port} is taken`), "no message about the port");
    await leftNothing(up);
    return `refused port ${port}`;
  } finally {
    holder.close();
  }
});

// The demo seed signs up with this password, which is too short: it fails with the API and the staff app already up.
await scenario("a failure half way", async (start) => {
  const up = start(here, "up", { PASSWORD: "short" });
  need((await up.done) === 1, `exit ${await up.done}`);
  need(up.output.includes("seed failed"), "it did not fail at the seed");
  need(up.ports.size === 2, "the servers had not started");
  await leftNothing(up);
  return "seed failed, ports freed";
});

await scenario("Ctrl-C while it starts", async (start) => {
  const up = start(here, "up");
  await until(up, () => here.readState()?.pids.web, "the staff app");
  // The whole foreground group, as a terminal does.
  process.kill(-up.child.pid, "SIGINT");
  need((await up.done) === 130, `exit ${await up.done}`);
  await leftNothing(up);
  return "exit 130";
});

await scenario("cancelled during a journey", async (start) => {
  const run = start(here, "run");
  await until(run, () => run.output.includes("PASS sign in"), "a journey");
  run.child.kill("SIGTERM");
  need((await run.done) === 143, `exit ${await run.done}`);
  await leftNothing(run);
  return `exit 143, ${run.pids.size} processes gone`;
});

await scenario("journeys that fail", async (start) => {
  const run = start(here, "run", { CHROME: "/nonexistent/chrome" });
  need((await run.done) === 1, `exit ${await run.done}`);
  need(run.output.includes("FAIL widget"), "the run stopped before its last journey");
  await leftNothing(run);
  return "exit 1, every journey reported";
});

const other = process.argv[2];
if (other) {
  await scenario("two folders verify at once", async (start) => {
    const there = await import(path.resolve(other, SKILL, "instance.mjs"));
    need(there.DB !== here.DB, "both folders use the same database");
    const runs = [start(here, "run"), start(there, "run")];
    for (const run of runs) need((await run.done) === 0, `${run.instance.ROOT} exit ${await run.done}`);
    for (const run of runs) await leftNothing(run);
    const [a, b] = runs.map((run) => [...run.ports]);
    need(!a.some((port) => b.includes(port)), `shared a port: ${a} and ${b}`);
    return `both passed, ports ${a.join("/")} and ${b.join("/")}`;
  });
} else {
  console.log("skip  two folders verify at once (no second checkout given)");
}

process.exit(failed ? 1 : 0);
