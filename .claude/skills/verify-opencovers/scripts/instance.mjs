// The verification instance of one worktree: its names, and the state file that `verify.mjs` writes and journeys read.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

export const ROOT = execFileSync("git", ["-C", import.meta.dirname, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();

// The folder by its number on disk, not by the text of its path, which can be written in more than one way.
export const FOLDER = statSync(ROOT).ino;
export const STATE = path.join(tmpdir(), `verify-${FOLDER}`);
export const STATE_FILE = path.join(STATE, "instance.json");
export const DB = `opencovers_verify_${FOLDER}`;
// Its ports, all under 32768: neither system gives one of those out by itself.
const slot = FOLDER % 4000;
export const PORTS = { owner: 16000 + slot, api: Number(process.env.API_PORT ?? 20000 + slot), web: Number(process.env.WEB_PORT ?? 24000 + slot), site: 28000 + slot };

/** `{ apiPort, webPort }`, or null when no servers are up. */
export function readState() {
  try {
    return JSON.parse(readFileSync(STATE_FILE, "utf8"));
  } catch {
    return null;
  }
}

/** The `up` or `run` of this folder, `{ pid, socket, closed }`, or null when none answers. */
export function findOwner() {
  let said = "";
  const socket = connect(PORTS.owner, "127.0.0.1");
  socket.on("error", () => {});
  // A live one answers in milliseconds, also on a loaded machine. Whatever else holds the port gets 5 s in all.
  const limit = setTimeout(() => socket.destroy(), 5000).unref();
  return new Promise((resolve) => {
    const closed = new Promise((ended) => socket.on("close", () => ended(said.slice(said.indexOf("\n") + 1))));
    closed.then(() => resolve(null));
    socket.on("data", (data) => {
      const pid = (said += data).match(`^verify ${FOLDER} (\\d+)\n`)?.[1];
      if (pid) {
        clearTimeout(limit);
        resolve({ pid, socket, closed });
      } else if (said.length > 100) socket.destroy();
    });
  });
}

export const DB_PORT = Number(process.env.VERIFY_DB_PORT ?? 5432);
export const dbUrl = (database) => `postgres://postgres:postgres@localhost:${DB_PORT}/${database}`;

export async function query(database, sql) {
  const { Client } = createRequire(path.join(ROOT, "apps/api/package.json"))("pg");
  const client = new Client({ connectionString: dbUrl(database), connectionTimeoutMillis: 3000 });
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

export const listening = (port) =>
  Promise.any(
    ["127.0.0.1", "::1"].map(
      (host) =>
        new Promise((resolve, reject) => {
          const socket = connect({ port, host }, () => {
            socket.destroy();
            resolve(true);
          });
          socket.on("error", reject);
        }),
    ),
  ).catch(() => false);
