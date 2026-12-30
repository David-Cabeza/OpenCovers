#!/usr/bin/env node
// Usage: node scripts/test-turn.mjs [--limit=<minutes>] "<command>" [arguments the caller added]
// One test run at a time per machine, across every copy of the repository. No dependencies: another program shares the
// turn by copying this file, or by keeping this agreement.
//   Turn    Port 27433 of 127.0.0.1. Whoever listens on it has the turn. A waiter connects, waits for the connection to
//           close and tries to listen, so there is no order of arrival. Listen with SO_REUSEADDR (Node does), or a port
//           just freed can refuse you for a minute.
//   Answer  To each connection, within 2 s or the waiter takes you for another program, one line of JSON, and the
//           connection stays open:
//           {"app":"test-turn","folder":"<where it runs>","pid":<process that runs it>,"since":<ms since 1970>}
//   Inside  The run has TEST_TURN_HOLDER=<pid of the listening process> in its environment. Whoever finds that pid alive
//           is already inside: it takes no turn and asks nothing.
//   Death   The system frees the port when the listener dies, so nothing goes stale. Its run dies with it. No child may
//           inherit the listening socket (Node's default), or the port stays taken by a process that answers nobody.
//   Limit   A run that has had the turn for its limit is cut by its own holder, with every process below it, and ends
//           with 124, never a pass. The holder kills, writes the cut down and ends, which frees the turn, without waiting
//           for the run to be gone. The wait does not count, nor the time the machine slept. 60 minutes unless `--limit`
//           says otherwise, and OPENCOVERS_TEST_TURN_LIMIT_MIN wins over both when it is a plain number above zero. Each
//           cut is a line on stderr and in OPENCOVERS_TEST_TURN_CUTS (~/.cache/test-turn/cuts.log). Out of reach:
//           containers, and a process that left the group and whose parent is already gone.
//   Silent  Whoever has the turn writes nothing to stdout or stderr: the runner writes for it. A terminal or a pipe that
//           nobody reads would stop it with the turn taken.
//   Locks   Whoever already guards the same runs with another lock drops it, or everyone takes the two in the same
//           order. Otherwise each can hold one and wait for the other for good.
// Not pg_advisory_lock: it is per database server, not per machine, and a restart drops it while the tests go on.
// Two processes: the runner stays in the caller's process group; the holder has the port and runs the tests in a process
// group of their own. Each kills that group if the other dies, and a shell inside the group does if both die at once.
// Copying this file to another repository: keep it in `scripts/`, and mind these.
//   exec    The `test` line is `exec node scripts/test-turn.mjs "<command>"`. Without `exec`, killing `npm test` leaves
//           the tests running.
//   pnpm    Only a chain of pnpm is followed to its top. With npm one level works: killing an npm that started another
//           goes unnoticed.
//   Direct  Started with no package manager by whatever adopts orphans (a service, a script that is PID 1, a shell
//           already gone), it runs nothing and blames a pnpm. OPENCOVERS_TEST_TURN=off runs it.
// Limits: without `ps` (the `node:22-slim` image), or under a shell that is PID 1, a pnpm killed as the run starts is not
// noticed. A container or VM with its own network does not see the turn. Every copy shares the OPENCOVERS_TEST_TURN*
// variables. A pnpm of another version is recognised by the folder where it keeps its copies (`.tools`, `links`). If pnpm
// renames it, a pnpm killed as the run starts is not noticed: the cancelled run goes on and the next one waits for it,
// never two at once.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, statSync } from "node:fs";
import { connect, createServer } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const APP = "test-turn";
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
const self = fileURLToPath(import.meta.url);
const port = Number(process.env.OPENCOVERS_TEST_TURN_PORT) || 27433;
const remindEvery = Number(process.env.OPENCOVERS_TEST_TURN_REMIND_MS) || 120_000;
// The holder of the turn hands its lines to the runner, which holds nothing: a write, or on macOS the opening of a
// terminal that is gone, can stop a process for good.
const say = (text) => (process.argv[2] === "--hold" ? process.send({ say: text }, () => {}) : console.error(`test turn: ${text}`));

// The holder's pid is written in: `$PPID` would name the adopter if the holder died before this shell started. `kill 0`
// is the run's own group, this watcher with it.
const GUARDED = `(trap '' INT TERM HUP; while kill -0 ${process.pid} 2>/dev/null; do sleep 0.2; done; kill -9 0) </dev/null >/dev/null 2>&1 & exec "$@"`;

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

/** Every process that hangs from `pid`, also those that left its group. */
function below(pid) {
  const { stdout } = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" });
  const rows = (stdout ?? "").split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  const found = [pid];
  for (const parent of found) found.push(...rows.filter(([, ppid]) => ppid === parent).map(([child]) => child));
  return found.slice(1);
}

/** Whether a process no longer hangs from `parent`, or is gone. */
function hasLeft(now, pid, parent) {
  if (now.has(pid)) return now.get(pid).ppid !== parent;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error.code === "ESRCH";
  }
}

/** Who takes in an orphan here: pid 1, or a subreaper above this process. Asked of a process left behind on purpose. */
function adopter() {
  const { stdout } = spawnSync("sh", ["-c", `sh -c 'sleep 0.1; ps -o ppid= -p "$$"' &`], { encoding: "utf8" });
  return Number(stdout);
}

/**
 * The parent of this script and every pnpm above it, with the shells between them, from the bottom up. Null when one of
 * them was gone before it could be read: the run is cancelled, and no later look would tell.
 */
function launchers() {
  const parent = process.ppid;
  const above = [];
  let pid = parent;
  while (pid > 0) {
    const seen = look([pid]).get(pid);
    if (!seen) {
      if (hasLeft(new Map(), pid)) return null;
      break;
    }
    const pnpm = /(^|\/)(corepack(\.c?js)? +)?pnpm(\.[cm]?js)?(\s|$)/.test(seen.args);
    if (!pnpm && !/^(\S*\/)?(ba|da|z|a|k)?sh -c /.test(seen.args)) break;
    above.push({ pid, parent: seen.ppid, pnpm, args: seen.args });
    pid = seen.ppid;
  }
  const top = above.findLastIndex((entry) => entry.pnpm);
  // No pnpm right above: whoever started the script is gone, if what it hangs from now takes in orphans.
  if (top < 0 && pid === adopter()) return null;
  // A pnpm kept under `.tools` (10) or `links` (11), from npm or standalone, was started by another to switch version.
  // Highest and taken in, it has lost that one.
  const switched = /\/(\.tools|links)\/(pnpm|@\/pnpm|@pnpm[+/]exe)\//;
  if (switched.test(above[top]?.args) && above[top].parent === adopter()) return null;
  const chain = above.slice(0, top + 1);
  const now = look([parent, ...chain.map((entry) => entry.pid)]);
  if (process.ppid !== parent || chain.some((entry) => hasLeft(now, entry.pid, entry.parent))) return null;
  return chain.length ? chain.map((entry) => entry.pid) : [parent];
}

/**
 * `kill -9` reaches one process. A global pnpm of another version runs the pinned one as its child, so the `pnpm test`
 * one sees may be several parents up, and killing it leaves all those below alive. A dead one shows as a new parent of
 * its child, reaped or not.
 */
function whenALauncherDies(chain, gone) {
  const links = chain.slice(1).map((parent, i) => [chain[i], parent]);
  return setInterval(() => {
    if (process.ppid !== chain[0]) return gone();
    if (!links.length) return;
    const now = look(links.map(([pid]) => pid));
    if (links.some(([pid, parent]) => hasLeft(now, pid, parent))) gone();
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
      // At most two looks a second, should a holder close each connection after answering.
      await Promise.all([other.closed, sleep(500)]);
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

/** The minutes of a limit, only when written as a plain number above zero: neither a typo nor `Infinity` may lift a limit. */
function limitFrom(text) {
  const value = /^\d+(\.\d+)?$/.test(text) ? Number(text) : 0;
  return value > 0 && Number.isFinite(value) ? value : undefined;
}

/** Calls `over` once the run has had those minutes awake: a machine that slept shows as one long gap between two looks. */
function whenOver(minutes, over) {
  let had = 0;
  let last = Date.now();
  const watch = setInterval(() => {
    const now = Date.now();
    had += Math.min(now - last, 5000);
    last = now;
    if (had < minutes * 60_000) return;
    clearInterval(watch);
    over();
  }, 1000);
}

function writeDown(text) {
  say(text);
  const file = process.env.OPENCOVERS_TEST_TURN_CUTS || join(homedir(), ".cache/test-turn/cuts.log");
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${new Date().toISOString()} ${text}\n`);
  } catch (error) {
    say(`the cut could not be written to ${file}: ${error.message}`);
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
  const limit = limitFrom(process.env.OPENCOVERS_TEST_TURN_LIMIT_MIN) ?? 60;
  whenOver(limit, () => {
    // Read before the group dies: what left it hangs from nothing afterwards.
    const left = below(group);
    killGroup(group);
    for (const pid of left) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It went with the group.
      }
    }
    writeDown(`cut by time at its limit of ${limit} min with the turn, not by a failed test (exit code 124): ${[command, ...args].join(" ")} (${resolve(self, "../..")}, pid ${group})`);
    // Not after the run's `exit`: on macOS a killed process can stay exiting while its terminal is gone, and the turn
    // with it.
    process.exit(124);
  });
  child.on("exit", (code, signal) => {
    // Whatever the run left behind goes too: the next one must find the machine free.
    killGroup(group);
    exitLike(code, signal);
  });
}

function runInTurn(command, args) {
  // Read before the holder can queue the run: a launcher killed while it is read would go unnoticed.
  const chain = launchers();
  if (!chain) {
    say("the pnpm that started this run is gone, so nothing runs and no turn is taken. If you did not kill it: OPENCOVERS_TEST_TURN=off");
    process.exit(1);
  }
  let group;
  const holder = spawn(process.execPath, [self, "--hold", command, ...args], { stdio: ["inherit", "inherit", "inherit", "ipc"], detached: true });
  holder.on("message", (message) => (message.say ? say(message.say) : (group = message.group)));
  for (const signal of SIGNALS) process.on(signal, () => holder.kill(signal));
  const watch = whenALauncherDies(chain, () => holder.connected && holder.disconnect());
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

function kindOf(path) {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}

/**
 * Whether the arguments the caller added name a few test files and nothing wider: one to three `.test.` or `.spec.`
 * files that exist, and no folder, part of a name or other file (a script may hold the whole battery). An argument
 * after an option without `=` may be that option's value (`--bail 1`, `--exclude a.test.ts`), so it names nothing by
 * itself. In doubt, take the turn.
 */
function namesAFewFiles(added) {
  let files = 0;
  let named = false;
  for (const [i, arg] of added.entries()) {
    if (arg.startsWith("-")) continue;
    const kind = kindOf(arg);
    const mayBeAValue = /^-[^=]*$/.test(added[i - 1] ?? "");
    const testFile = kind?.isFile() && /\.(test|spec)\.[cm]?[jt]sx?$/.test(arg);
    if (kind?.isDirectory() || (!testFile && !mayBeAValue)) return false;
    if (kind?.isFile()) files++;
    named ||= Boolean(kind?.isFile()) && !mayBeAValue;
  }
  return named && files <= 3;
}

if (process.argv[2] === "--hold") {
  await hold(process.argv[3], process.argv.slice(4));
} else {
  const limit = process.argv[2].match(/^--limit=(\d+)$/);
  if (limit) {
    if (!limitFrom(process.env.OPENCOVERS_TEST_TURN_LIMIT_MIN)) process.env.OPENCOVERS_TEST_TURN_LIMIT_MIN = limit[1];
    process.argv.splice(2, 1);
  }
  const [command, ...fixed] = process.argv[2].split(" ");
  const added = process.argv.slice(3);
  // Not `CI`, which people and tools also set on a machine that others share. Only GitHub sets this one.
  const github = process.env.GITHUB_ACTIONS === "true";
  // A line that names its test files runs them all: a file added to it comes on top and narrows nothing.
  const listed = fixed.some((arg) => /\.(test|spec)\./.test(arg));
  const free = github || process.env.OPENCOVERS_TEST_TURN === "off" || (!listed && namesAFewFiles(added)) || insideTheTurn();
  (free ? runNow : runInTurn)(command, [...fixed, ...added]);
}
