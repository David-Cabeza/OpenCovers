// The verification instance of one worktree: its names, and the state file that `verify.mjs` writes and journeys read.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

export const ROOT = execFileSync("git", ["-C", import.meta.dirname, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();

// The hash keeps two folders with the same name apart.
const id = `${path.basename(ROOT).replace(/[^a-zA-Z0-9]/g, "_").slice(0, 30)}_${createHash("sha1").update(ROOT).digest("hex").slice(0, 6)}`;
export const STATE = path.join(tmpdir(), `verify-${id}`);
export const STATE_FILE = path.join(STATE, "instance.json");
export const DB = `opencovers_verify_${id.toLowerCase()}`;

/** `{ owner, apiPort, webPort, pids: { api, web } }`, or null when nothing was started. */
export function readState() {
  try {
    return JSON.parse(readFileSync(STATE_FILE, "utf8"));
  } catch {
    return null;
  }
}

export const DB_PORT = Number(process.env.VERIFY_DB_PORT ?? 5432);
export const dbUrl = (database) => `postgres://postgres:postgres@localhost:${DB_PORT}/${database}`;

// Tells our own connections apart when a teardown asks who else uses the server.
export const APP_NAME = "verify-opencovers";

export async function query(database, sql) {
  const { Client } = createRequire(path.join(ROOT, "apps/api/package.json"))("pg");
  const client = new Client({ connectionString: dbUrl(database), connectionTimeoutMillis: 3000, application_name: APP_NAME });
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
