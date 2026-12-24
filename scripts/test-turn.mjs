#!/usr/bin/env node
// Usage: node scripts/test-turn.mjs "<command>" [arguments the caller added]
// One test run at a time per machine, across every copy of the repository. The turn is a port on 127.0.0.1: the system
// frees it when its holder dies, so there is nothing stale to clean. A pg_advisory_lock would be per database server,
// not per machine, and would be dropped by a database restart while the tests went on.
// Two processes: the runner stays in the caller's process group; the holder has the port and runs the tests in a process
// group of their own. Each kills that group if the other dies, so the turn is never free while the tests still run.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { connect, createServer } from "node:net";
import { basename, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const APP = "opencovers-test-turn";
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
const self = fileURLToPath(import.meta.url);
const port = Number(process.env.OPENCOVERS_TEST_TURN_PORT) || 27433;
const say = (text) => console.error(`test turn: ${text}`);

function killGroup(group, signal = "SIGKILL") {
  try {
    process.kill(-group, signal);
  } catch {
    // Nothing is left in the group.
  }
}

function exitLike(code, signal) {
  if (!signal) process.exit(code);
  process.removeAllListeners(signal);
  process.kill(process.pid, signal);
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
  let waited = false;
  let silentSince;
  for (;;) {
    const greeting = { app: APP, token: randomUUID(), folder: basename(resolve(self, "../..")), pid: process.ppid, since: Date.now() };
    if (await listen(greeting)) {
      if (waited) say(`waited ${elapsed(arrived)}, starting now`);
      return greeting.token;
    }
    const other = await meet();
    if (!other) {
      silentSince ??= Date.now();
      if (Date.now() - silentSince > 3000) {
        say(
          `port ${port} is taken and whoever has it does not answer as a test turn. Still waiting. To run without a turn: OPENCOVERS_TEST_TURN=off. If another program owns the port, give every copy the same OPENCOVERS_TEST_TURN_PORT.`,
        );
        silentSince = Number.POSITIVE_INFINITY;
      }
      await sleep(500);
      continue;
    }
    silentSince = undefined;
    waited = true;
    const { folder, pid, since } = other.holder;
    const who = () => `the run in ${folder} (pid ${pid}), going since ${new Date(since).toTimeString().slice(0, 8)} (${elapsed(since)})`;
    say(`waiting for ${who()}. To run without a turn: OPENCOVERS_TEST_TURN=off`);
    const reminder = setInterval(() => say(`still waiting for ${who()}`), 60_000);
    await other.closed;
    clearInterval(reminder);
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

  const token = await waitForTurn();
  const child = spawn(command, args, { stdio: "inherit", detached: true, env: { ...process.env, OPENCOVERS_TEST_TURN_TOKEN: token } });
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
  const parent = process.ppid;
  let group;
  const holder = spawn(process.execPath, [self, "--hold", command, ...args], { stdio: ["inherit", "inherit", "inherit", "ipc"], detached: true });
  holder.on("message", (message) => (group = message.group));
  for (const signal of SIGNALS) process.on(signal, () => holder.kill(signal));
  // `kill -9` on `pnpm test` reaches only pnpm and would leave the run going, with the turn taken. The scripts in
  // package.json `exec` this file so that pnpm is its parent: dash, unlike bash, can stay in between.
  const watch = setInterval(() => {
    if (process.ppid !== parent && holder.connected) holder.disconnect();
  }, 200);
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
async function insideTheTurn() {
  const token = process.env.OPENCOVERS_TEST_TURN_TOKEN;
  if (!token) return false;
  const other = await meet();
  other?.socket.destroy();
  return other?.holder.token === token;
}

if (process.argv[2] === "--hold") {
  await hold(process.argv[3], process.argv.slice(4));
} else {
  const [command, ...fixed] = process.argv[2].split(" ");
  const added = process.argv.slice(3);
  // An argument that is not an option picks test files, and a run of a few files takes no turn.
  const free = process.env.CI || process.env.OPENCOVERS_TEST_TURN === "off" || added.some((arg) => !arg.startsWith("-"));
  const run = free || (await insideTheTurn()) ? runNow : runInTurn;
  run(command, [...fixed, ...added]);
}
