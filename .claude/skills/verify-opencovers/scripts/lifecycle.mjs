// Proves that verify.sh leaves nothing behind when a port is taken, when it fails, when it is interrupted or killed, and
// when two folders verify at once. `node lifecycle.mjs [OTHER_CHECKOUT]`: the two folder cases need a second checkout
// with its dependencies installed. Where there is a Docker daemon it also proves that verify never stops a database
// container, on a throwaway one of its own. Exit 0 pass, 1 fail.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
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

const temporary = [];
process.on("exit", () => temporary.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));
const scratch = () => {
  temporary.push(mkdtempSync(path.join(tmpdir(), "verify-lifecycle-")));
  return temporary.at(-1);
};

/** An environment whose `tool` runs `script` in place of the real one, which it has in $REAL. */
function shim(tool, script) {
  const dir = scratch();
  const real = execFileSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim();
  writeFileSync(path.join(dir, tool), `#!/bin/sh\nREAL='${real}'\n${script}\n`);
  chmodSync(path.join(dir, tool), 0o755);
  return { PATH: `${dir}${path.delimiter}${process.env.PATH}` };
}

const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

// verify never stops a database container. The one used here is a throwaway, so no other work depends on it.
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
  const asked = path.join(scratch(), "docker.log");
  // Notes what verify asks for, and can linger after the real `docker` has done its work, when a signal arrives.
  const env = {
    ...shim("docker", `echo "$1" >> "$DOCKER_LOG"
"$REAL" "$@"
rc=$?
[ "$1" = "$SLOW_DOCKER" ] && sleep 3
exit $rc`),
    DOCKER_LOG: asked,
    VERIFY_DB_PORT: String(port),
    VERIFY_DB_CONTAINER: name,
  };
  const create = () => docker("create", "--name", name, "-e", "POSTGRES_PASSWORD=postgres", "-p", `127.0.0.1:${port}:5432`, image, "-c", "max_connections=30");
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
  const stopIt = () => docker("stop", name);
  const command = async (start, verb, extra = {}) => {
    const used = start(here, verb, { ...env, ...extra });
    used.code = await exit(used);
    return used;
  };
  /** A command with the server stopped at first, cut while `docker start` has not returned yet. */
  const cutWhileStarting = async (start, signal) => {
    stopIt();
    const up = start(here, "up", { ...env, SLOW_DOCKER: "start" });
    await until(up, running, "docker start");
    process.kill(-up.child.pid, signal);
    up.code = await exit(up);
    return up;
  };
  /** An instance left up by a kill -9, and then its database container removed, as `docker compose down` does. */
  const killedAndRemoved = async (start) => {
    await startIt();
    const up = start(here, "up", env);
    await until(up, () => here.readState()?.webPort, "the staff app");
    up.child.kill("SIGKILL");
    await exit(up);
    docker("rm", "-f", "-v", name);
    return up;
  };
  const noTrace = (used) => need(!/^\s+at |no such (object|container)/im.test(used.output), "it printed a raw error");
  const serverLeftAlone = async (...uses) => {
    for (const used of uses) await stopped(used);
    need(running(), "the database container was stopped");
    const left = psql("select datname from pg_database where datname like 'opencovers_verify%'");
    need(!left, `database left: ${left}`);
  };
  const said = `started ${name}, which was stopped; verify leaves it running`;

  create();
  process.on("exit", () => spawnSync("docker", ["rm", "-f", "-v", name], { stdio: "ignore", detached: true }));
  await startIt();

  await scenario("a stopped server is started and left running", async (start) => {
    stopIt();
    const up = await command(start, "up");
    need(up.code === 0, `exit ${up.code}`);
    need(up.output.includes(said), "it did not say that it leaves the server running");
    const down = await command(start, "down");
    need(down.code === 0, `down: exit ${down.code}`);
    await serverLeftAlone(up, down);
    return "running";
  });

  await scenario("a server already running is used and left running", async (start) => {
    await startIt();
    const up = await command(start, "up");
    need(up.code === 0, `exit ${up.code}`);
    need(!up.output.includes(said), "it says that it started a running server");
    const down = await command(start, "down");
    need(down.code === 0, `down: exit ${down.code}`);
    await serverLeftAlone(up, down);
    return "running";
  });

  await scenario("the server stays after a failure", async (start) => {
    stopIt();
    const up = await command(start, "up", { PASSWORD: "short" });
    need(up.code === 1, `exit ${up.code}`);
    await serverLeftAlone(up);
    return "running";
  });

  await scenario("Ctrl-C while the server starts", async (start) => {
    const up = await cutWhileStarting(start, "SIGINT");
    need(up.code === 130, `exit ${up.code}`);
    need(up.output.includes(said) && !up.output.includes("no database"), "wrong message");
    await serverLeftAlone(up);
    return "exit 130, running";
  });

  await scenario("someone restarts the server after a kill -9", async (start) => {
    const killed = await cutWhileStarting(start, "SIGKILL");
    stopIt();
    await startIt();
    const up = await command(start, "up");
    need(up.code === 0, `exit ${up.code}`);
    const down = await command(start, "down");
    need(down.code === 0, `down: exit ${down.code}`);
    await serverLeftAlone(killed, up, down);
    return "their server is still running";
  });

  await scenario("others hold every connection", async (start) => {
    // verify is the one that starts it.
    stopIt();
    const up = await command(start, "up");
    need(up.code === 0, `exit ${up.code}`);
    const { Client } = createRequire(path.join(here.ROOT, "apps/api/package.json"))("pg");
    const clients = [];
    const connect = async () => {
      const client = new Client({ connectionString: `postgres://postgres:postgres@localhost:${port}/postgres`, connectionTimeoutMillis: 2000 });
      client.on("error", () => {});
      await client.connect().then(
        () => clients.push(client),
        () => {},
      );
    };
    // 40 of them for 30 slots, and they take each slot that the servers of verify free.
    let filling = true;
    const fill = (async () => {
      await Promise.all(Array.from({ length: 40 }, connect));
      while (filling) {
        await connect();
        await sleep(10);
      }
    })();
    try {
      for (let i = 0; i < 100 && clients.length < 15; i++) await sleep(100);
      need(clients.length >= 15, `only ${clients.length} connections held`);
      const down = await command(start, "down");
      need(running(), "the database container was stopped");
      await Promise.all(clients.map((client) => client.query("select 1")));
      need(down.code === 1 && down.output.includes("could not drop"), `down: exit ${down.code}`);
      noTrace(down);
    } finally {
      filling = false;
      await fill;
      await Promise.all(clients.map((client) => client.end().catch(() => {})));
    }
    const down = await command(start, "down");
    need(down.code === 0, `second down: exit ${down.code}`);
    await serverLeftAlone(up, down);
    return "their connections kept, database dropped by the next down";
  });

  await scenario("the server goes away while up starts", async (start) => {
    await startIt();
    rmSync(here.STATE, { recursive: true, force: true });
    const up = start(here, "up", env);
    await until(up, () => existsSync(path.join(here.STATE, "api.log")), "the API");
    stopIt();
    need((await exit(up)) === 1, `exit ${await exit(up)}`);
    noTrace(up);
    await startIt();
    const down = await command(start, "down");
    need(down.code === 0, `down: exit ${down.code}`);
    await serverLeftAlone(up, down);
    return "no stack lines, the next down drops the database";
  });

  await scenario("down after the container is removed", async (start) => {
    const killed = await killedAndRemoved(start);
    try {
      const down = await command(start, "down");
      need(down.code === 0 && down.output.includes("no database server on"), `down: exit ${down.code}`);
      noTrace(down);
      await stopped(killed);
      return "it says so and cleans the rest";
    } finally {
      create();
    }
  });

  await scenario("up after the container is removed", async (start) => {
    const killed = await killedAndRemoved(start);
    try {
      const up = await command(start, "up");
      need(up.code === 1 && up.output.includes(`no container ${name} to start`), `up: exit ${up.code}`);
      noTrace(up);
      await stopped(killed);
      return "it cleans up, then says what is missing";
    } finally {
      create();
    }
  });

  await scenario("verify never asks docker to stop anything", async () => {
    const verbs = [...new Set(readFileSync(asked, "utf8").trim().split("\n"))].sort();
    need(verbs.join() === "inspect,start", `it asked for: ${verbs.join(", ")}`);
    return `only ${verbs.join(" and ")}`;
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
      spawnSync("bash", [path.join(used.instance.ROOT, SKILL, "verify.sh"), "down"], { env: { ...process.env, ...used.env }, timeout: 120_000, killSignal: "SIGKILL" });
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

// Node's own option, so that the real pnpm step hangs: nothing stands in for the command line a later run reads.
await scenario("killed during a step that does not end", async (start) => {
  const dir = scratch();
  const hung = path.join(dir, "pid");
  writeFileSync(
    path.join(dir, "hang.mjs"),
    `import { writeFileSync } from "node:fs";
if (process.argv[1]?.endsWith("seed-demo-venue.ts")) {
  writeFileSync(${JSON.stringify(hung)}, String(process.pid));
  await new Promise((resolve) => setTimeout(resolve, 600_000));
}
`,
  );
  const up = start(here, "up", { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import ${pathToFileURL(path.join(dir, "hang.mjs"))}` });
  await until(up, () => existsSync(hung), "the seed");
  // Long enough for the watch to have seen the processes of the step.
  await sleep(500);
  up.child.kill("SIGKILL");
  await exit(up);
  const down = start(here, "down");
  need((await exit(down)) === 0, `down: exit ${await exit(down)}`);
  await leftNothing(up);
  return "the next down stopped it";
});

await scenario("Ctrl-C again and again during the cleanup", async (start) => {
  // `ps` lingers, so that the later signals arrive while the cleanup waits for it.
  const up = start(here, "up", shim("ps", `"$REAL" "$@"\nrc=$?\nsleep 1\nexit $rc`));
  await until(up, () => here.readState()?.webPort, "the staff app");
  while (up.child.exitCode === null) {
    try {
      process.kill(-up.child.pid, "SIGINT");
    } catch {
      break;
    }
    await sleep(100);
  }
  need((await exit(up)) === 130, `exit ${await exit(up)}`);
  await leftNothing(up);
  return "exit 130";
});

/**
 * An `up` that waits at its first TCP connection until `release()`: after it has read the state, before it writes it.
 * Node's own option, so that verify.mjs runs as it is.
 */
function heldBeforeItWrites() {
  const dir = scratch();
  const [held, go] = ["held", "go"].map((name) => path.join(dir, name));
  writeFileSync(
    path.join(dir, "hold.mjs"),
    `import { existsSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
if (process.argv[1]?.endsWith("verify.mjs")) {
  const connect = net.connect;
  net.connect = (options, then) => {
    if (existsSync(${JSON.stringify(go)})) return connect(options, then);
    writeFileSync(${JSON.stringify(held)}, "");
    const socket = new net.Socket();
    const wait = setInterval(() => {
      if (!existsSync(${JSON.stringify(go)})) return;
      clearInterval(wait);
      socket.connect(options, then);
    }, 50);
    return socket;
  };
  syncBuiltinESMExports();
}
`,
  );
  const env = { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import ${pathToFileURL(path.join(dir, "hold.mjs"))}` };
  return { env, reached: () => existsSync(held), release: () => writeFileSync(go, "") };
}

/** The same at its second `ps`: after it has read what an earlier run left, before it acts on it. */
function heldBeforeItCleans() {
  const dir = scratch();
  const [first, held, go] = ["first", "held", "go"].map((name) => path.join(dir, name));
  const env = shim("ps", `if ! mkdir '${first}' 2>/dev/null; then : > '${held}'; while [ ! -e '${go}' ]; do sleep 0.05; done; fi\nexec "$REAL" "$@"`);
  return { env, reached: () => existsSync(held), release: () => writeFileSync(go, "") };
}

/** An environment whose first `ps` waits for another process like it: two that look only once both are there. */
function seeingEachOther() {
  const dir = scratch();
  // With a limit: a process that is left alone here, such as the cleanup of a failed case, must still end.
  return shim("ps", `if mkdir '${dir}'/met-$PPID 2>/dev/null; then i=0; while [ $(ls -d '${dir}'/met-* | wc -l) -lt 2 ] && [ $i -lt 400 ]; do sleep 0.05; i=$((i+1)); done; fi\nexec "$REAL" "$@"`);
}

/** Exactly one of two `up` went on, untouched; the other one said so in one line. */
async function oneWentOn(start, both) {
  for (const up of both) up.code = await exit(up);
  need(both.map((up) => up.code).sort().join() === "0,1", `exits ${both.map((up) => up.code).join(" and ")}`);
  const [winner, loser] = both.toSorted((a, b) => a.code - b.code);
  const said = loser.output.trim().split("\n");
  need(said.length === 1 && said[0].startsWith("another verify.sh is running"), `the other one said ${said.length} lines: ${said.slice(-3).join(" / ")}`);
  const doctor = start(here, "doctor");
  need((await exit(doctor)) === 0, "the one that went on was touched");
  need((await exit(start(here, "down"))) === 0, "down failed");
  for (const up of [winner, loser]) await leftNothing(up);
  return "one went on untouched, the other said so in one line";
}

/** Two `up` in this folder, the second while `hold` keeps the first half way. One goes on; the other one only says so. */
async function twoUps(start, hold) {
  const first = start(here, "up", hold.env);
  let second;
  try {
    await until(first, hold.reached, "the point where it is held");
    second = start(here, "up");
    await exit(second);
  } finally {
    // Also after a failure: the cleanup that follows runs with the same environment.
    hold.release();
  }
  return oneWentOn(start, [first, second]);
}

await scenario("two up at once in one folder", (start) => twoUps(start, heldBeforeItWrites()));

await scenario("two up at once over what a killed run left", async (start) => {
  const killed = start(here, "up");
  await until(killed, () => here.readState()?.webPort, "the staff app");
  killed.child.kill("SIGKILL");
  await exit(killed);
  const evidence = await twoUps(start, heldBeforeItCleans());
  await leftNothing(killed);
  return evidence;
});

await scenario("two up at once that see each other", (start) => {
  const env = seeingEachOther();
  return oneWentOn(start, [start(here, "up", env), start(here, "up", env)]);
});

await scenario("up with Docker off", async (start) => {
  // Nothing on the port, and a Docker address where nothing listens: the daemon of this machine is left as it is.
  const up = start(here, "up", {
    VERIFY_DB_PORT: String(await freePort()),
    DOCKER_HOST: `unix://${path.join(scratch(), "none.sock")}`,
    DOCKER_CONTEXT: "default",
  });
  need((await exit(up)) === 1, `exit ${await exit(up)}`);
  need(up.output.includes("Docker does not answer") && !up.output.includes("no container"), "it did not say that Docker is off");
  await leftNothing(up);
  return "says that Docker does not answer";
});

/** `down` at a moment of `up` or `run`: once both have ended, nothing of either is left. */
async function downDuring(start, moment, { command = "up", env = {} } = {}) {
  // Logs that an earlier case left would stand for the moment.
  rmSync(here.STATE, { recursive: true, force: true });
  const up = start(here, command);
  await until(up, () => moment(up), "the moment");
  const down = start(here, "down", env);
  need((await exit(down)) === 0, `down: exit ${await exit(down)}`);
  await exit(up);
  await leftNothing(up);
}

const logged = (name) => () => existsSync(path.join(here.STATE, `${name}.log`));

// A `ps` that lingers on its second call: `down` then acts on what it read long after it read it.
await scenario("down while up starts, with a slow ps", async (start) => {
  const dir = scratch();
  const [first, second] = ["first", "second"].map((name) => path.join(dir, name));
  const env = shim("ps", `if ! mkdir '${first}' 2>/dev/null && mkdir '${second}' 2>/dev/null; then sleep 6; fi\nexec "$REAL" "$@"`);
  await downDuring(start, logged("api"), { env });
  return "nothing left";
});

await scenario("down at any moment of an up", async (start) => {
  const moments = [() => true, logged("migrate"), logged("api"), logged("web"), logged("seed"), (up) => up.output.includes("staff app")];
  for (const moment of moments) await downDuring(start, moment);
  return `${moments.length} moments, nothing left`;
});

await scenario("down during a run", async (start) => {
  // A journey under way, and the last one reported, which is while the run cleans up.
  for (const line of ["PASS sign in", "ok   widget"]) await downDuring(start, (run) => run.output.includes(line), { command: "run" });
  return "in a journey and in its cleanup, nothing left";
});

await scenario("up stops what it started with its state folder gone", async (start) => {
  const up = start(here, "up", { PASSWORD: "short" });
  await until(up, () => here.readState()?.webPort, "the staff app");
  rmSync(here.STATE, { recursive: true, force: true });
  need((await exit(up)) === 1, `exit ${await exit(up)}`);
  await leftNothing(up);
  return "both servers stopped";
});

await scenario("down ends an up that is suspended", async (start) => {
  const up = start(here, "up");
  await until(up, () => here.readState()?.webPort, "the staff app");
  up.child.kill("SIGSTOP");
  const down = start(here, "down");
  need((await exit(down)) === 0, `down: exit ${await exit(down)}`);
  await leftNothing(up);
  return "killed after its time to stop";
});

// A port that takes one connection and closes: there when verify looks, gone when it asks.
await scenario("the database goes away right after it is found", async (start) => {
  const server = createServer((socket) => {
    socket.destroy();
    server.close();
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const up = start(here, "up", { VERIFY_DB_PORT: String(server.address().port) });
  need((await exit(up)) === 1, `exit ${await exit(up)}`);
  need(/does not answer: \S/.test(up.output), "it gave no reason");
  return "says why";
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
