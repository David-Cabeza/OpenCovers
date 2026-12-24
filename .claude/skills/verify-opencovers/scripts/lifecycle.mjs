// Proves that verify.sh leaves nothing behind when a port is taken, when it fails, when it is interrupted or killed, and
// when two folders verify at once. `node lifecycle.mjs [OTHER_CHECKOUT]`: the two folder cases need a second checkout
// with its dependencies installed. Where there is a Docker daemon it also checks who stops the database container, on a
// throwaway one of its own. Exit 0 pass, 1 fail.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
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

const launched = [];

/** Starts verify.sh and remembers every process and port it used. */
function launch(instance, command, env = {}) {
  const child = spawn("bash", [path.join(instance.ROOT, SKILL, "verify.sh"), command], {
    env: { ...process.env, ...env },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const used = { instance, child, env, output: "", pids: new Set([child.pid]), ports: new Set() };
  child.stdout.on("data", (chunk) => (used.output += chunk));
  child.stderr.on("data", (chunk) => (used.output += chunk));
  const watch = setInterval(() => {
    for (const p of table()) if (used.pids.has(p.ppid)) used.pids.add(p.pid);
    const state = instance.readState();
    for (const port of [state?.apiPort, state?.webPort]) if (port) used.ports.add(port);
  }, 100);
  used.done = new Promise((resolve) => child.on("close", (code, signal) => resolve(code ?? signal))).finally(() => clearInterval(watch));
  launched.push(used);
  return used;
}

/** The exit of a launch, or a failure instead of a hang. */
const exit = (used) =>
  Promise.race([
    used.done,
    sleep(180_000, null, { ref: false }).then(() => {
      throw new Error("still running after 180 s");
    }),
  ]);

const need = (ok, why) => {
  if (!ok) throw new Error(why);
};

const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const works = (...args) => spawnSync("docker", args, { stdio: "ignore" }).status === 0;

const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

// Who stops the database container. The server is a throwaway one, so no other work depends on it.
async function databaseContainer() {
  if (!works("info")) {
    // CI has a daemon: there a skip would be the check going missing.
    if (process.env.CI) failed++;
    console.log(`${process.env.CI ? "FAIL" : "skip"}  the database container (no Docker daemon)`);
    return;
  }
  // Docker Hub refuses pulls past a quota, so a public mirror stands by.
  const image = ["postgres:16", "mirror.gcr.io/library/postgres:16"].find((name) => works("image", "inspect", name) || works("pull", "--quiet", name));
  need(image, "cannot pull postgres:16");
  const name = `verify-lifecycle-${process.pid}`;
  const port = await freePort();
  // A `docker` that lingers after the real one has done its work, which is when a signal or a kill arrives.
  const shim = mkdtempSync(path.join(tmpdir(), "verify-shim-"));
  writeFileSync(path.join(shim, "docker"), `#!/bin/sh
"$REAL_DOCKER" "$@"
rc=$?
if [ -n "$SLOW_DOCKER" ]; then case "$1" in $SLOW_DOCKER) sleep 3 ;; esac; fi
exit $rc
`);
  chmodSync(path.join(shim, "docker"), 0o755);
  const env = {
    PATH: `${shim}${path.delimiter}${process.env.PATH}`,
    REAL_DOCKER: execFileSync("sh", ["-c", "command -v docker"], { encoding: "utf8" }).trim(),
    VERIFY_DB_PORT: String(port),
    VERIFY_DB_CONTAINER: name,
  };
  const running = () => docker("inspect", "-f", "{{.State.Running}}", name) === "true";
  const psql = (sql) => docker("exec", name, "psql", "-h", "127.0.0.1", "-U", "postgres", "-Atc", sql);
  const startIt = async () => {
    docker("start", name);
    for (let i = 0; ; i++) {
      try {
        return psql("select 1");
      } catch (e) {
        if (i === 120) throw e;
        await sleep(500);
      }
    }
  };
  /** Nothing of the launches is left, and the server verify started is stopped again with no database of theirs in it. */
  const leftStopped = async (...uses) => {
    for (const used of uses) await stopped(used);
    need(!running(), "the database container was left running");
    await startIt();
    const left = psql("select datname from pg_database where datname like 'opencovers_verify%'");
    docker("stop", name);
    need(!left, `database left: ${left}`);
  };

  docker("create", "--name", name, "-e", "POSTGRES_PASSWORD=postgres", "-p", `127.0.0.1:${port}:5432`, image);
  const remove = () => {
    spawnSync("docker", ["rm", "-f", "-v", name], { stdio: "ignore", detached: true });
    rmSync(shim, { recursive: true, force: true });
  };
  process.on("exit", remove);
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));
  await startIt();
  docker("stop", name);

  await scenario("the server verify started stops with down", async (start) => {
    const up = start(here, "up", env);
    need((await exit(up)) === 0, `exit ${await exit(up)}`);
    need(running(), "up did not start the server");
    const down = start(here, "down", env);
    need((await exit(down)) === 0, `down: exit ${await exit(down)}`);
    await leftStopped(up, down);
    return "stopped";
  });

  await scenario("the server stops after a failure", async (start) => {
    const up = start(here, "up", { ...env, PASSWORD: "short" });
    need((await exit(up)) === 1, `exit ${await exit(up)}`);
    await leftStopped(up);
    return "stopped";
  });

  await scenario("Ctrl-C while the server starts", async (start) => {
    const up = start(here, "up", { ...env, SLOW_DOCKER: "start" });
    await until(up, running, "docker start");
    process.kill(-up.child.pid, "SIGINT");
    need((await exit(up)) === 130, `exit ${await exit(up)}`);
    need(!up.output.includes("no database"), "it blamed the database for the Ctrl-C");
    await leftStopped(up);
    return "exit 130, stopped";
  });

  await scenario("kill -9 while the server starts", async (start) => {
    const up = start(here, "up", { ...env, SLOW_DOCKER: "start" });
    await until(up, running, "docker start");
    process.kill(-up.child.pid, "SIGKILL");
    await exit(up);
    const down = start(here, "down", env);
    need((await exit(down)) === 0, `down: exit ${await exit(down)}`);
    await leftStopped(up, down);
    return "the next down stopped it";
  });

  await scenario("Ctrl-C again and again during the cleanup", async (start) => {
    // Every docker call lingers, so the later signals arrive while the cleanup is inside one.
    const up = start(here, "up", { ...env, SLOW_DOCKER: "*" });
    await until(up, () => here.readState()?.webPort, "the staff app");
    while (up.child.exitCode === null) {
      try {
        process.kill(-up.child.pid, "SIGINT");
      } catch {
        break;
      }
      await sleep(250);
    }
    need((await exit(up)) === 130, `exit ${await exit(up)}`);
    await leftStopped(up);
    return "exit 130, stopped";
  });

  await scenario("a server already running is left running", async (start) => {
    await startIt();
    const up = start(here, "up", env);
    need((await exit(up)) === 0, `exit ${await exit(up)}`);
    const down = start(here, "down", env);
    need((await exit(down)) === 0, `down: exit ${await exit(down)}`);
    await stopped(up);
    need(running(), "it stopped a server it had not started");
    docker("stop", name);
    return "still running";
  });
}

async function until(used, ready, what) {
  for (let i = 0; i < 1200; i++) {
    if (ready()) return;
    need(used.child.exitCode === null, `ended before ${what}`);
    await sleep(100);
  }
  throw new Error(`never reached ${what}`);
}

async function stopped({ instance, pids, ports }) {
  const { ROOT, STATE_FILE, readState, listening } = instance;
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
}

async function leftNothing(used) {
  await stopped(used);
  const { DB, query } = used.instance;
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
  const before = launched.length;
  try {
    const evidence = await body(launch);
    console.log(`ok    ${name} (${evidence}, ${Math.round((Date.now() - started) / 1000)} s)`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}: ${e.message}`);
    for (const used of launched.slice(before)) {
      console.log(used.output.split("\n").slice(-12).join("\n"));
      for (const pid of used.pids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
      await used.done;
      spawnSync("bash", [path.join(used.instance.ROOT, SKILL, "verify.sh"), "down"], { env: { ...process.env, ...used.env }, timeout: 120_000 });
    }
  }
}

await scenario("a port already taken", async (start) => {
  const holder = createServer().listen(0);
  await new Promise((resolve) => holder.once("listening", resolve));
  try {
    const { port } = holder.address();
    const up = start(here, "up", { API_PORT: String(port) });
    need((await exit(up)) === 1, `exit ${await exit(up)}`);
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
  need((await exit(up)) === 1, `exit ${await exit(up)}`);
  need(up.output.includes("seed failed"), "it did not fail at the seed");
  need(up.ports.size === 2, "the servers had not started");
  await leftNothing(up);
  return "seed failed, ports freed";
});

await scenario("Ctrl-C while it starts", async (start) => {
  const up = start(here, "up");
  await until(up, () => here.readState()?.webPort, "the staff app");
  // The whole foreground group, as a terminal does.
  process.kill(-up.child.pid, "SIGINT");
  need((await exit(up)) === 130, `exit ${await exit(up)}`);
  await leftNothing(up);
  return "exit 130";
});

await scenario("cancelled during a journey", async (start) => {
  const run = start(here, "run");
  await until(run, () => run.output.includes("PASS sign in"), "a journey");
  run.child.kill("SIGTERM");
  need((await exit(run)) === 143, `exit ${await exit(run)}`);
  await leftNothing(run);
  return `exit 143, ${run.pids.size} processes gone`;
});

await scenario("journeys that fail", async (start) => {
  // The file macOS drops into any folder opened in the Finder.
  const stray = path.join(here.ROOT, SKILL, "journeys", ".DS_Store");
  const mine = !existsSync(stray);
  if (mine) writeFileSync(stray, "not a journey");
  try {
    const run = start(here, "run", { CHROME: "/nonexistent/chrome" });
    need((await exit(run)) === 1, `exit ${await exit(run)}`);
    need(run.output.includes("FAIL widget"), "the run stopped before its last journey");
    need(!run.output.includes("DS_Store"), "a file that is not a journey was run");
    await leftNothing(run);
    return "exit 1, every journey reported";
  } finally {
    if (mine) rmSync(stray);
  }
});

const other = process.argv[2];
const there = other ? await import(path.resolve(other, SKILL, "instance.mjs")) : null;

await scenario("killed with the servers up", async (start) => {
  const neighbour = there ? start(there, "up") : null;
  if (neighbour) need((await exit(neighbour)) === 0, "the other folder did not start");
  const run = start(here, "run");
  await until(run, () => run.output.includes("PASS sign in"), "a journey");
  run.child.kill("SIGKILL");
  const up = start(here, "up");
  need((await exit(up)) === 0, `the next up: exit ${await exit(up)}`);
  need(up.output.includes("cleaning up what an earlier run left"), "it did not say that it cleaned up");
  await exit(run);
  if (neighbour) {
    const doctor = start(there, "doctor");
    need((await exit(doctor)) === 0, "the other folder was touched");
    need((await exit(start(there, "down"))) === 0, "the other folder's down failed");
    await leftNothing(neighbour);
  }
  need((await exit(start(here, "down"))) === 0, "down failed");
  await leftNothing(run);
  await leftNothing(up);
  return `the next up started clean${neighbour ? ", the other folder untouched" : ""}`;
});

if (there) {
  await scenario("two folders verify at once", async (start) => {
    need(there.DB !== here.DB, "both folders use the same database");
    const runs = [start(here, "run"), start(there, "run")];
    for (const run of runs) need((await exit(run)) === 0, `${run.instance.ROOT} exit ${await exit(run)}`);
    for (const run of runs) await leftNothing(run);
    const [a, b] = runs.map((run) => [...run.ports]);
    need(!a.some((port) => b.includes(port)), `shared a port: ${a} and ${b}`);
    return `both passed, ports ${a.join("/")} and ${b.join("/")}`;
  });
} else {
  console.log("skip  two folders verify at once (no second checkout given)");
}

await databaseContainer();

process.exit(failed ? 1 : 0);
