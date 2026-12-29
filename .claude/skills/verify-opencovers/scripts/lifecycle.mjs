// Proves that verify.sh leaves nothing behind when a port is taken, when it fails or is interrupted, that `down` never
// says all is stopped unless it is, and that it stops nothing of another folder or of an `up` that was killed.
// `node lifecycle.mjs [OTHER_CHECKOUT]`: the two folder cases need a second checkout
// with its dependencies installed. Where there is a Docker daemon it also proves that verify never stops a database
// container, on a throwaway one of its own. Exit 0 pass, 1 fail.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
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
function launch(instance, command, env = {}, root = instance.ROOT) {
  const child = spawn("bash", [path.join(root, SKILL, "verify.sh"), ...command.split(" ")], {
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

/**
 * An environment for two `up` that listen on the worktree's port at the same instant: both are refused, as Linux does
 * now and then. Each says that it is there, or that it ended without listening, and listens when it knows of the other.
 */
function refusedTogether() {
  const preload = path.join(scratch(), "listen.cjs");
  const notes = scratch();
  writeFileSync(
    preload,
    `const { readdirSync, readFileSync, writeFileSync } = require("node:fs");
const { Server } = require("node:net");
if (process.argv[1]?.endsWith("verify.mjs")) {
  const notes = ${JSON.stringify(`${notes}/`)};
  const note = (what) => writeFileSync(notes + process.pid, what);
  const gone = () => note("gone");
  process.on("exit", gone);
  const { listen } = Server.prototype;
  Server.prototype.listen = function (...args) {
    process.off("exit", gone);
    note("there");
    const look = setInterval(() => {
      const said = readdirSync(notes).map((pid) => readFileSync(notes + pid, "utf8"));
      if (said.length < 2 || said.includes("")) return;
      clearInterval(look);
      if (said.includes("gone")) listen.apply(this, args);
      else this.emit("error", Object.assign(new Error("listen EADDRINUSE"), { code: "EADDRINUSE" }));
    }, 10);
    return this;
  };
}`,
  );
  return { NODE_OPTIONS: `--require=${preload}` };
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
    const up = await ready(start, here, env);
    need(up.output.includes(said), "it did not say that it leaves the server running");
    await downStops(start, up, here, env);
    await serverLeftAlone(up);
    return "running";
  });

  await scenario("a server already running is used and left running", async (start) => {
    await startIt();
    const up = await ready(start, here, env);
    need(!up.output.includes(said), "it says that it started a running server");
    await downStops(start, up, here, env);
    await serverLeftAlone(up);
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
    const up = await ready(start, here, env);
    await downStops(start, up, here, env);
    await serverLeftAlone(killed, up);
    return "their server is still running";
  });

  await scenario("others hold every connection", async (start) => {
    // verify is the one that starts it.
    stopIt();
    const up = await ready(start, here, env);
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
      need((await exit(up)) === 1, `up: exit ${await exit(up)}`);
      noTrace(down);
    } finally {
      filling = false;
      await fill;
      await Promise.all(clients.map((client) => client.end().catch(() => {})));
    }
    const next = await ready(start, here, env);
    await downStops(start, next, here, env);
    await serverLeftAlone(up, next);
    return "down exits 1 and says why, their connections kept, database dropped by the next up";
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
    const next = await ready(start, here, env);
    await downStops(start, next, here, env);
    await serverLeftAlone(up, next);
    return "no stack lines, the next up drops the database";
  });

  await scenario("down after the container is removed", async (start) => {
    await startIt();
    const up = await ready(start, here, env);
    docker("rm", "-f", "-v", name);
    try {
      await downStops(start, up, here, env);
      need(up.output.includes("no database server on"), "it did not say that the database stays");
      noTrace(up);
      await stopped(up);
      return "it says so and cleans the rest";
    } finally {
      create();
    }
  });

  await scenario("up after the container is removed", async (start) => {
    docker("rm", "-f", "-v", name);
    try {
      const up = await command(start, "up");
      need(up.code === 1 && up.output.includes(`no container ${name} to start`), `up: exit ${up.code}`);
      noTrace(up);
      await stopped(up);
      return "it says what is missing";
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

async function until(used, met, what) {
  for (let i = 0; i < 1200; i++) {
    if (met()) return;
    need(used.child.exitCode === null, `ended before ${what}`);
    await sleep(100);
  }
  throw new Error(`never reached ${what}`);
}

const isReady = (up) => /^ready\./m.test(up.output);

/** An `up` that has said that it is ready. */
async function ready(start, instance = here, env = {}) {
  const up = start(instance, "up", env);
  await until(up, () => isReady(up), "ready");
  return up;
}

async function down(start, instance = here, env = {}, root) {
  const used = start(instance, "down", env, root);
  used.code = await exit(used);
  return used;
}

/** A `down` that exits 0. It is looked at as soon as it does, so nothing has had time to end on its own. */
async function downStops(start, up, instance = here, env = {}, root) {
  const used = await down(start, instance, env, root);
  need(used.code === 0, `down: exit ${used.code}: ${used.output.trim()}`);
  for (const port of up.ports) need(!(await instance.listening(port)), `port ${port} answers after down`);
  await exit(up);
}

async function stopped({ instance, pids, ports }) {
  const { ROOT, STATE_FILE, PORTS, readState, listening } = instance;
  const mine = [`${ROOT}/apps/`, `${ROOT}/${SKILL}/web.mjs`, `${ROOT}/${SKILL}/journeys/`];
  let alive;
  for (let i = 0; i < 100; i++) {
    alive = table().filter((p) => pids.has(p.pid) || mine.some((part) => p.command.includes(part)));
    if (alive.length === 0) break;
    await sleep(100);
  }
  need(alive.length === 0, `processes left: ${alive.map((p) => `${p.pid} ${p.command.slice(0, 80)}`).join("; ")}`);
  for (const port of [...ports, PORTS.owner]) need(!(await listening(port)), `port ${port} still answers`);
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
    }
  }
}

await scenario("a port already taken", async (start) => {
  // One asked for by name, and the worktree's own.
  for (const [port, env] of [[await freePort(), "API_PORT"], [here.PORTS.web]]) {
    const holder = createServer().listen(port, "127.0.0.1");
    await once(holder, "listening");
    const up = start(here, "up", env ? { [env]: String(port) } : {});
    try {
      need((await exit(up)) === 1, `exit ${await exit(up)}`);
      need(up.output.trim().split("\n").length === 1 && up.output.includes(`port ${port} is taken`), "not one line about the port");
      need(holder.listening, "the other program was touched");
    } finally {
      holder.close();
    }
    await leftNothing(up);
  }
  return "one line, the other program left alone";
});

await scenario("the worktree's own port held by another program", async (start) => {
  const cut = async (verb, kind) => {
    const waiting = start(here, verb);
    await sleep(2000);
    const began = Date.now();
    process.kill(-waiting.child.pid, "SIGINT");
    need((await exit(waiting)) === 130, `Ctrl-C on ${verb}, ${kind}: exit ${await exit(waiting)}`);
    need(Date.now() - began < 1500, `Ctrl-C on ${verb}, ${kind}: ended ${Date.now() - began} ms later`);
  };
  // What it does with a connection: answers something else, drips for ever, floods, says nothing, or passes for the
  // owner and never says done.
  const kinds = {
    other: (socket) => socket.end("hello\n"),
    drip: (socket) => socket.on("close", clearInterval.bind(null, setInterval(() => socket.write("x"), 500))),
    flood: (socket) => {
      const more = () => {
        while (!socket.destroyed && socket.write("x".repeat(65536)));
      };
      socket.on("drain", more);
      more();
    },
    mute: () => {},
    greets: (socket) => socket.write(`verify ${here.FOLDER} 1\n`),
  };
  for (const [kind, answer] of Object.entries(kinds)) {
    const held = [];
    const holder = createServer((socket) => {
      held.push(socket.on("error", () => {}));
      answer(socket);
    }).listen(here.PORTS.owner, "127.0.0.1");
    await once(holder, "listening");
    const timed = async (verb) => {
      const began = Date.now();
      const used = start(here, verb);
      used.code = await exit(used);
      need(Date.now() - began < (kind === "flood" ? 4000 : 9000), `${kind}: ${verb} took ${Date.now() - began} ms`);
      return used;
    };
    let up;
    try {
      if (kind === "greets") {
        // `down` would wait 120 s for it.
        await cut("down", kind);
        continue;
      }
      up = await timed("up");
      need(up.code === 1 && up.output.includes(`port ${here.PORTS.owner}, which this worktree needs, is taken`), `${kind}: up did not say so`);
      const used = await timed("down");
      need(used.code === 1 && used.output.includes("cannot know"), `${kind}: down: exit ${used.code}`);
      need((await timed("doctor")).code === 1, `${kind}: doctor passed`);
      for (const verb of kind === "mute" ? ["up", "down", "doctor"] : []) await cut(verb, kind);
      need(holder.listening, "the other program was touched");
    } finally {
      holder.close();
      for (const socket of held) socket.destroy();
    }
    await leftNothing(up);
  }
  return "up, down and doctor end on their own, and at once on Ctrl-C";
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

await scenario("Ctrl-C again and again during the cleanup", async (start) => {
  const up = start(here, "up");
  await until(up, () => here.readState()?.webPort, "the staff app");
  while (up.child.exitCode === null) {
    try {
      process.kill(-up.child.pid, "SIGINT");
    } catch {
      break;
    }
    await sleep(20);
  }
  // A signal of the burst can reach Node once it is on its way out, its handlers gone, and end it in place of the 130.
  // So this case alone takes either, and asks for the last line, which says that verify got to its end.
  const code = await exit(up);
  need(code === 130 || code === "SIGINT", `exit ${code}`);
  need(up.output.trim().endsWith("interrupted by SIGINT"), "it did not get to its last line");
  for (const port of Object.values(here.PORTS)) need(!(await here.listening(port)), `port ${port} still answers`);
  await leftNothing(up);
  return `exit ${code}`;
});

await scenario("Ctrl-C, SIGTERM and down each stop an up that is ready", async (start) => {
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]]) {
    const up = await ready(start);
    process.kill(signal === "SIGINT" ? -up.child.pid : up.child.pid, signal);
    need((await exit(up)) === code, `${signal}: exit ${await exit(up)}`);
    await leftNothing(up);
  }
  const up = await ready(start);
  await downStops(start, up);
  need((await exit(up)) === 0, `up after down: exit ${await exit(up)}`);
  await leftNothing(up);
  return "exit 130, 143 and 0, nothing left";
});

const oneGoesOn = (env) => async (start) => {
  const both = [start(here, "up", env), start(here, "up", env)];
  const loser = await Promise.race(both.map((up) => up.done.then(() => up)));
  const winner = both.find((up) => up !== loser);
  const said = loser.output.trim().split("\n");
  need(loser.child.exitCode === 1 && said.length === 1 && said[0].startsWith("another verify.sh is running"), `the other one said: ${said.slice(-3).join(" / ")}`);
  await until(winner, () => isReady(winner), "ready");
  const doctor = start(here, "doctor");
  need((await exit(doctor)) === 0, "the one that went on was touched");
  await downStops(start, winner);
  for (const up of both) await leftNothing(up);
  return "one went on untouched, the other said so in one line";
};

await scenario("two up at once in one folder", oneGoesOn({}));

await scenario("two up at once, both refused the port", oneGoesOn(refusedTogether()));

await scenario("an up killed with kill -9", async (start) => {
  const killed = await ready(start);
  killed.child.kill("SIGKILL");
  await exit(killed);
  const alive = () => table().filter((p) => killed.pids.has(p.pid)).length;
  const orphans = alive();
  need(orphans >= 2, "its servers went with it");
  // By hand, on the ports the dead one left, where its servers still answer.
  const journey = spawnSync(process.execPath, [path.join(here.ROOT, SKILL, "journeys/service.mjs")], { encoding: "utf8", timeout: 120_000 });
  need(journey.status === 1 && journey.stderr.includes("no up or run of this worktree is ready"), `a journey drove the old servers: exit ${journey.status}`);
  const used = await down(start);
  need(used.code === 1 && used.output.includes("cannot know") && used.output.includes(`-iTCP:${here.PORTS.api}`), `down: exit ${used.code}: ${used.output}`);
  const refused = start(here, "up");
  need((await exit(refused)) === 1 && refused.output.includes("is taken"), "the next up did not say that the port is taken");
  need(alive() === orphans, "something of the killed up was stopped");
  // By hand, as the message asks.
  for (const pid of killed.pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
  for (let i = 0; i < 100 && alive(); i++) await sleep(100);
  const next = await ready(start);
  await downStops(start, next);
  for (const up of [killed, refused, next]) await leftNothing(up);
  return `down and up stop nothing and say so, ${orphans} processes left for a person`;
});

const logged = (name) => () => existsSync(path.join(here.STATE, `${name}.log`));

await scenario("down at any moment of an up", async (start) => {
  const moments = [() => true, logged("migrate"), logged("api"), logged("web"), logged("seed"), (up) => up.output.includes("staff app")];
  let early = 0;
  for (const moment of moments) {
    // Logs that an earlier case left would stand for the moment.
    rmSync(here.STATE, { recursive: true, force: true });
    const up = start(here, "up");
    await until(up, () => moment(up), "the moment");
    const used = await down(start);
    // Before the up listens there is nobody to ask, and down has to say so.
    if (used.code !== 0) {
      need(used.code === 1 && used.output.includes("cannot know"), `down: exit ${used.code}: ${used.output}`);
      early++;
      await until(up, () => isReady(up), "ready");
      await downStops(start, up);
    }
    for (const port of up.ports) need(!(await here.listening(port)), `port ${port} answers after down`);
    await exit(up);
    await leftNothing(up);
  }
  return `${moments.length} moments, ${early} before there was anyone to ask, nothing left`;
});

// The cases that wait for a run to end take one journey, so that their limits do not grow with every new one.
await scenario("down during a run", async (start) => {
  // A long one, so that it is still under way when `down` arrives.
  const run = start(here, "run guests");
  await until(run, () => run.output.includes("PASS sign in"), "a journey");
  await downStops(start, run);
  need((await exit(run)) === 1, `run: exit ${await exit(run)}`);
  await leftNothing(run);
  // While the run cleans up: down stops it, or finds it gone and says that it cannot know.
  const last = start(here, "run export");
  await until(last, () => last.output.includes("ok   export"), "the last journey");
  const used = await down(start);
  need(used.code === 0 || used.output.includes("cannot know"), `down: exit ${used.code}: ${used.output}`);
  await exit(last);
  await leftNothing(last);
  return `in a journey and in its cleanup (exit ${used.code}), nothing left`;
});

await scenario("a server that dies", async (start) => {
  const up = await ready(start);
  process.kill(table().find((p) => up.pids.has(p.pid) && p.command.includes("apps/api/src/index.ts")).pid, "SIGKILL");
  need((await exit(up)) === 1 && up.output.includes("api exited"), `exit ${await exit(up)}`);
  await leftNothing(up);
  return "up stops the rest and exits 1";
});

await scenario("down to a suspended up", async (start) => {
  const up = await ready(start);
  up.child.kill("SIGSTOP");
  try {
    const used = await down(start);
    need(used.code === 1 && used.output.includes("cannot know"), `down: exit ${used.code}: ${used.output}`);
  } finally {
    up.child.kill("SIGCONT");
  }
  await downStops(start, up);
  await leftNothing(up);
  return "exit 1 while suspended, 0 after it wakes";
});

// A disk that ignores capitals, as on macOS, takes the same folder under another path.
const upper = here.ROOT.toUpperCase();
if (upper !== here.ROOT && existsSync(path.join(upper, SKILL))) {
  await scenario("the folder written with other capitals", async (start) => {
    for (const [from, to] of [[here.ROOT, upper], [upper, here.ROOT]]) {
      const up = start(here, "up", {}, from);
      await until(up, () => isReady(up), "ready");
      const second = start(here, "up", {}, to);
      need((await exit(second)) === 1 && second.output.includes("another verify.sh is running"), "a second up went on");
      await downStops(start, up, here, {}, to);
      await leftNothing(up);
    }
    return "one folder for up and down, both ways round";
  });
} else {
  console.log("skip  the folder written with other capitals (this disk tells them apart)");
}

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

if (there) {
  // CI puts a space and a ñ in the second folder's path: in the C locale a process table garbles such a path.
  await scenario("down in one folder leaves the other alone", async (start) => {
    const env = { LC_ALL: "C" };
    const mine = await ready(start);
    const theirs = await ready(start, there, env);
    await downStops(start, mine);
    const doctor = start(there, "doctor", env);
    need((await exit(doctor)) === 0, "the other folder was touched");
    const second = start(there, "up", env);
    need((await exit(second)) === 1 && second.output.includes("another verify.sh is running"), "a second up went on there");
    await downStops(start, theirs, there, env);
    await leftNothing(mine);
    await leftNothing(theirs);
    return "each down stops its own";
  });

  await scenario("two folders verify at once", async (start) => {
    need(there.DB !== here.DB, "both folders use the same database");
    const runs = [start(here, "run export"), start(there, "run export")];
    for (const run of runs) need((await exit(run)) === 0, `${run.instance.ROOT} exit ${await exit(run)}`);
    for (const run of runs) need(run.output.includes("ok   export") && !run.output.includes("ok   widget"), "not the one journey asked for");
    for (const run of runs) await leftNothing(run);
    const [a, b] = runs.map((run) => [...run.ports]);
    need(!a.some((port) => b.includes(port)), `shared a port: ${a} and ${b}`);
    return `both passed, ports ${a.join("/")} and ${b.join("/")}`;
  });
} else {
  console.log("skip  the two folder cases (no second checkout given)");
}

await databaseContainer();

process.exit(failed ? 1 : 0);
