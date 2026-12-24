#!/usr/bin/env node
// Usage: node scripts/test-turn.mjs "<command>" [arguments the caller added]
// One test run at a time per machine, across every copy of the repository. No dependencies: another program shares the
// turn by copying this file, or by keeping this agreement.
//   Turn    Port 27433 of 127.0.0.1. Whoever listens on it has the turn. A waiter connects, waits for the connection to
//           close and tries to listen, so there is no order of arrival.
//   Answer  To each connection, one line of JSON, and the connection stays open:
//           {"app":"test-turn","folder":"<where it runs>","pid":<process that runs it>,"since":<ms since 1970>}
//   Inside  The run has TEST_TURN_HOLDER=<pid of the listening process> in its environment. Whoever finds that pid alive
//           is already inside: it takes no turn and asks nothing.
//   Death   The system frees the port when the listener dies, so nothing goes stale. Its run dies with it.
// Not pg_advisory_lock: it is per database server, not per machine, and a restart drops it while the tests go on.
// Two processes: the runner stays in the caller's process group; the holder has the port and runs the tests in a process
// group of their own. Each kills that group if the other dies, and a shell inside the group does if both die at once.
import { spawn, spawnSync } from "node:child_process";
import { connect, createServer } from "node:net";
import { basename, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const APP = "test-turn";
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
const self = fileURLToPath(import.meta.url);
const port = Number(process.env.OPENCOVERS_TEST_TURN_PORT) || 27433;
const remindEvery = Number(process.env.OPENCOVERS_TEST_TURN_REMIND_MS) || 120_000;
const say = (text) => console.error(`test turn: ${text}`);

// `$PPID` is the holder. `kill 0` is the run's own group, this watcher with it.
const GUARDED = `(trap '' INT TERM HUP; while kill -0 "$PPID" 2>/dev/null; do sleep 0.2; done; kill -9 0) </dev/null >/dev/null 2>&1 & exec "$@"`;

function killGroup(group, signal = "SIGKILL") {
  try {
    process.kill(-group, signal);
  } catch {
    // Nothing is left in the group.
  }
}

function alive(pid) {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

function exitLike(code, signal) {
  if (!signal) process.exit(code);
  process.removeAllListeners(signal);
  process.kill(process.pid, signal);
}

/** Parent and command line of those processes, from `ps` because macOS has no /proc. Empty where `ps` cannot say. */
function look(pids) {
  const { stdout } = spawnSync("ps", ["-ww", "-o", "pid=,ppid=,args=", "-p", pids.join(",")], { encoding: "utf8" });
  const rows = (stdout ?? "").split("\n").map((line) => line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/));
  return new Map(rows.filter(Boolean).map(([, pid, ppid, args]) => [Number(pid), { ppid: Number(ppid), args }]));
}

/** The parent of this script and every pnpm above it, with the shells between them, from the bottom up. */
function launchers() {
  const chain = [process.ppid];
  const shells = [];
  let seen = look(chain).get(chain[0]);
  while (seen?.ppid > 1) {
    const pid = seen.ppid;
    seen = look([pid]).get(pid);
    if (/^(\S*\/)?(ba|da|z|a|k)?sh -c /.test(seen?.args)) shells.push(pid);
    else if (/(^|\/)pnpm(\.[cm]?js)?(\s|$)/.test(seen?.args)) chain.push(...shells.splice(0), pid);
    else break;
  }
  return chain;
}

/**
 * `kill -9` reaches one process. A global pnpm of another version runs the pinned one as its child, so the `pnpm test`
 * one sees may be several parents up, and killing it leaves all those below alive. A dead one shows as a new parent of
 * its child, reaped or not.
 */
function whenALauncherDies(gone) {
  const chain = launchers();
  const links = chain.slice(1).map((parent, i) => [chain[i], parent]);
  return setInterval(() => {
    if (process.ppid !== chain[0]) return gone();
    if (!links.length) return;
    const now = look(links.map(([pid]) => pid));
    if (links.some(([pid, parent]) => (now.has(pid) ? now.get(pid).ppid !== parent : !alive(pid)))) gone();
  }, 250);
}

/** Who has the port: its greeting and the open connection, which closes when it dies. Null if it gives no greeting. */
function meet() {
  return new Promise((done) => {
    const socket = connect(port, "127.0.0.1");
    const closed = new Promise((ended) => socket.once("close", ended));
    const give = (holder) => {
      clearTimeout(timer);
      if (!holder) socket.destroy();
      done(holder && { holder, socket, closed });
    };
    const timer = setTimeout(give, 2000);
    let text = "";
    socket.setEncoding("utf8");
    socket.on("error", () => {});
    closed.then(() => give());
    socket.on("data", (chunk) => {
      text += chunk;
      if (!text.includes("\n")) return;
      try {
        const holder = JSON.parse(text.slice(0, text.indexOf("\n")));
        give(holder.app === APP ? holder : undefined);
      } catch {
        give();
      }
    });
  });
}

function listen(greeting) {
  return new Promise((done, failed) => {
    const server = createServer((socket) => {
      socket.on("error", () => {});
      socket.write(`${JSON.stringify(greeting)}\n`);
    });
    server.once("error", (error) => (error.code === "EADDRINUSE" ? done(null) : failed(error)));
    server.listen(port, "127.0.0.1", () => done(server));
  });
}

const elapsed = (since) => {
  const seconds = Math.round((Date.now() - since) / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min`;
};

async function waitForTurn() {
  const arrived = Date.now();
  const out = "To stop waiting: Ctrl-C. To run without a turn: OPENCOVERS_TEST_TURN=off";
  let waited = false;
  let silentSince;
  let reason;
  const reminder = setInterval(() => reason && say(`still ${reason()}`), remindEvery);
  const waitFor = (what) => {
    waited = true;
    reason = what;
    say(reason());
  };
  for (;;) {
    const greeting = { app: APP, folder: basename(resolve(self, "../..")), pid: process.ppid, since: Date.now() };
    if (await listen(greeting)) {
      clearInterval(reminder);
      if (waited) say(`waited ${elapsed(arrived)}, starting now`);
      return;
    }
    const other = await meet();
    if (other) {
      silentSince = undefined;
      const { folder, pid, since } = other.holder;
      waitFor(() => `waiting for the run in ${folder} (pid ${pid}), going since ${new Date(since).toTimeString().slice(0, 8)} (${elapsed(since)}). ${out}`);
      await other.closed;
      reason = undefined;
      continue;
    }
    silentSince ??= Date.now();
    if (Date.now() - silentSince > 3000) {
      waitFor(
        () => `waiting for port ${port}: whoever has it does not answer as a test turn (lsof -nP -iTCP:${port} -sTCP:LISTEN names it). ${out}. If another program owns the port, give every copy the same OPENCOVERS_TEST_TURN_PORT.`,
      );
      silentSince = Number.POSITIVE_INFINITY;
    }
    await sleep(500);
  }
}

async function hold(command, args) {
  let group;
  const abandoned = () => {
    if (group) killGroup(group);
    process.exit(1);
  };
  process.once("disconnect", abandoned);
  if (!process.connected) abandoned();
  for (const signal of SIGNALS) process.on(signal, () => (group ? killGroup(group, signal) : exitLike(1, signal)));

  await waitForTurn();
  const env = { ...process.env, TEST_TURN_HOLDER: String(process.pid) };
  const child = spawn("sh", ["-c", GUARDED, "sh", command, ...args], { stdio: "inherit", detached: true, env });
  group = child.pid;
  // With a callback, a runner that has just died is not an error here: its `disconnect` follows and ends the run.
  if (group) process.send({ group }, () => {});
  child.on("exit", (code, signal) => {
    // Whatever the run left behind goes too: the next one must find the machine free.
    killGroup(group);
    exitLike(code, signal);
  });
}

function runInTurn(command, args) {
  let group;
  const holder = spawn(process.execPath, [self, "--hold", command, ...args], { stdio: ["inherit", "inherit", "inherit", "ipc"], detached: true });
  holder.on("message", (message) => (group = message.group));
  for (const signal of SIGNALS) process.on(signal, () => holder.kill(signal));
  const watch = whenALauncherDies(() => holder.connected && holder.disconnect());
  holder.on("exit", (code, signal) => {
    clearInterval(watch);
    if (group) killGroup(group);
    exitLike(code, signal);
  });
}

function runNow(command, args) {
  const child = spawn(command, args, { stdio: "inherit" });
  // A terminal's Ctrl-C reaches the child by itself. Passed on as well, it is one too many and vitest dies of it.
  for (const signal of SIGNALS) process.on(signal, () => (signal === "SIGINT" && process.stdin.isTTY ? undefined : child.kill(signal)));
  child.on("exit", exitLike);
}

/** A run inside the run that has the turn: `pnpm test` at the root runs the API package's `pnpm test`. */
function insideTheTurn() {
  // The holder is not asked: one slow to answer would leave the run waiting for itself.
  const holder = Number(process.env.TEST_TURN_HOLDER);
  return holder > 1 && alive(holder);
}

if (process.argv[2] === "--hold") {
  await hold(process.argv[3], process.argv.slice(4));
} else {
  const [command, ...fixed] = process.argv[2].split(" ");
  const added = process.argv.slice(3);
  const ci = !["", "0", "false"].includes((process.env.CI ?? "").toLowerCase());
  // An argument that is not an option picks test files, and a run of a few files takes no turn. One that follows an
  // option without `=` may be that option's value (`--bail 1`), so it does not count: in doubt, take the turn.
  const picksFiles = added.some((arg, i) => !arg.startsWith("-") && !/^-[^=]*$/.test(added[i - 1] ?? ""));
  const free = ci || process.env.OPENCOVERS_TEST_TURN === "off" || picksFiles || insideTheTurn();
  (free ? runNow : runInTurn)(command, [...fixed, ...added]);
}
