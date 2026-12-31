// Tests for scripts/drill.sh. Run with `pnpm test:scripts`; the stand-in for docker compose is in test-pg.mjs.
// The source database has the real schema (the API's migrations) and invented data written through the engine
// (apps/api/scripts/drill-seed.ts). Each broken case is a copy of it, damaged, dumped with backup.sh and drilled.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { monitor, pgHarness } from "./test-pg.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const api = join(root, "apps/api");
const backup = join(root, "scripts/backup.sh");
const drill = join(root, "scripts/drill.sh");
const checks = readdirSync(join(root, "scripts/invariants")).filter((f) => f.endsWith(".sql"));

const { skip, work, url, user, shim, composeFile, envFile, pub, priv, psql } = pgHarness("drill-test-");
const srcDb = `oc_drill_src_${process.pid}`;
const made = new Set();
// Empty addresses: a drill run by these tests must never tell a real monitor anything.
const env = { ...process.env, OC_DOCKER: shim, DB_USER: user, DB_NAME: srcDb, DRILL_PING_OK_URL: "", DRILL_PING_FAIL_URL: "" };
const GUEST = /zzdrill|drill\.invalid/i;

const createDb = (name, template) => {
  psql("postgres", `CREATE DATABASE ${name}${template ? ` TEMPLATE ${template}` : ""}`);
  made.add(name);
};

/** Dumps `db` with backup.sh into a directory of its own and returns the directory and the file. */
function dumpOf(db) {
  const dir = join(work, `backups-${db}`);
  const r = spawnSync("bash", [backup, "-f", composeFile, "-e", envFile, "-r", pub, "-d", dir], {
    env: { ...env, DB_NAME: db },
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  const [name] = readdirSync(dir).filter((f) => f.endsWith(".age"));
  return { dir, file: join(dir, name), name };
}

const base = ["-f", composeFile, "-e", envFile];
const dbExists = (name) => psql("postgres", `SELECT count(*) FROM pg_database WHERE datname = '${name}'`) === "1";

/** Reads a finished drill: its report, the database it made, and that neither output nor report holds guest data. */
function read(status, stdout, stderr) {
  assert.doesNotMatch(stdout + stderr, GUEST);
  const report = JSON.parse(stdout.trim().split("\n").at(-1));
  assert.equal(report.result, status === 0 ? "pass" : "fail", stdout + stderr);
  const throwaway = /into (opencovers_drill_\w+)/.exec(stdout)?.[1];
  if (throwaway) assert.equal(dbExists(throwaway), false, `${throwaway} was left behind`);
  return { status, report, stdout, stderr, throwaway };
}

function runDrill(args, extraEnv = {}, input) {
  const r = spawnSync("bash", [drill, ...base, ...args], { env: { ...env, ...extraEnv }, encoding: "utf8", input });
  return read(r.status, r.stdout, r.stderr);
}

function drillBroken(name, ...statements) {
  const db = `oc_drill_${name}_${process.pid}`;
  createDb(db, srcDb);
  for (const sql of statements) psql(db, sql);
  return runDrill(["-k", priv, "-d", dumpOf(db).dir]);
}

let good;
test.before(() => {
  if (skip) return;
  createDb(srcDb);
  const target = new URL(url);
  target.pathname = `/${srcDb}`;
  for (const script of ["src/db/run-migrate.ts", "scripts/drill-seed.ts"]) {
    const r = spawnSync(join(api, "node_modules/.bin/tsx"), [script], {
      cwd: api,
      env: { ...process.env, DATABASE_URL: target.href, NODE_ENV: "test" },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, `${script}: ${r.stderr}${r.stdout}`);
  }
  good = dumpOf(srcDb);
});

test.after(() => {
  if (!skip) for (const name of made) psql("postgres", `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  rmSync(work, { recursive: true, force: true });
});

test("a good dump passes every check, and the report is appended to the file asked for", { skip }, () => {
  const reports = join(work, "reports.jsonl");
  writeFileSync(reports, "earlier\n");
  const { report, throwaway } = runDrill(["-k", priv, "-d", good.dir, "-o", reports]);
  assert.ok(throwaway);
  assert.equal(report.result, "pass");
  assert.equal(report.file, good.name);
  assert.equal(report.checks_run, checks.length);
  assert.deepEqual(report.failed, []);
  assert.deepEqual(report.warnings, {});
  assert.equal(report.venues, 1);
  assert.ok(report.migrations > 60 && report.bytes > 1000 && report.restore_seconds >= 0 && report.age_minutes <= 1);
  const lines = readFileSync(reports, "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  assert.deepEqual(JSON.parse(lines[1]), report);
  assert.doesNotMatch(readFileSync(reports, "utf8"), GUEST);
  // The source is DB_NAME, the live database as far as the script knows: it is as it was.
  assert.equal(psql(srcDb, "SELECT count(*) > 0 FROM reservations"), "t");
});

test("the key can come from standard input", { skip }, () => {
  assert.equal(runDrill(["-k", "-", "-i", good.file], {}, readFileSync(priv, "utf8")).status, 0);
});

test("a truncated dump and a corrupt dump fail at the restore", { skip }, () => {
  const bytes = readFileSync(good.file);
  const corrupt = Buffer.from(bytes);
  corrupt[corrupt.length - 40] ^= 0xff;
  for (const [name, content] of [["truncated", bytes.subarray(0, Math.floor(bytes.length / 2))], ["corrupt", corrupt]]) {
    const file = join(work, `${name}.dump.age`);
    writeFileSync(file, content);
    const { status, report, throwaway } = runDrill(["-k", priv, "-i", file]);
    assert.notEqual(status, 0, name);
    assert.deepEqual(report.failed, ["restore"], name);
    assert.ok(throwaway, name);
  }
});

test("a broken invariant fails the drill and names the check", { skip }, () => {
  const { status, report } = drillBroken("invariant", "DELETE FROM tombstones");
  assert.notEqual(status, 0);
  // The erased reservation of the seed was not cancelled, so only the cancelled one is left without a tombstone.
  assert.deepEqual(report.failed, ["cancelled_without_tombstone"]);
});

test("an event numbered before one with a lower id fails", { skip }, () => {
  const { status, report } = drillBroken("order", "UPDATE events SET id = (SELECT max(id) + 1 FROM events) WHERE seq = 1");
  assert.notEqual(status, 0);
  assert.deepEqual(report.failed, ["event_seq_vs_insert_order"]);
});

test("a dump without the exclusion constraint or a trigger fails", { skip }, () => {
  const { status, report } = drillBroken(
    "schema",
    "ALTER TABLE table_allocations DROP CONSTRAINT table_allocations_no_overlap",
    "DROP TRIGGER reservations_allocations_follow ON reservations",
    "ALTER TABLE table_allocations DISABLE TRIGGER table_allocations_follow_reservation",
    "DROP TRIGGER reservations_contact_key_follows ON reservations",
  );
  assert.notEqual(status, 0);
  assert.deepEqual(report.failed.sort(), [
    "missing_constraint_table_allocations_no_overlap",
    "missing_trigger_reservations_allocations_follow",
    "missing_trigger_reservations_contact_key_follows",
    "missing_trigger_table_allocations_follow_reservation",
  ]);
});

test("a query that errors fails the drill", { skip }, () => {
  const { status, report, stderr } = drillBroken("error", "ALTER TABLE events RENAME COLUMN seq TO was_seq");
  assert.notEqual(status, 0);
  assert.deepEqual(report.failed.sort(), ["event_seq_above_counter:query_error", "event_seq_vs_insert_order:query_error", "event_versions_go_back:query_error"]);
  assert.match(stderr, /ERROR: {2}42703/);
});

test("a row from before the database checks is a warning, not a failure", { skip }, () => {
  const { status, report } = drillBroken(
    "legacy",
    "ALTER TABLE reservations DROP CONSTRAINT reservations_status",
    "UPDATE reservations SET status = 'completed' WHERE status = 'attended'",
    "ALTER TABLE reservations ADD CONSTRAINT reservations_status CHECK (status IN ('booked','seated','attended','no_show','cancelled')) NOT VALID",
  );
  assert.equal(status, 0);
  assert.deepEqual(report.warnings, { res_status_unknown: 1 });
});

test("a mail left behind by an erasure of an earlier release is a warning, not a failure", { skip }, () => {
  const { status, report } = drillBroken(
    "mail",
    `INSERT INTO email_outbox (reservation_id, recipient, venue_id, kind, version, state, mail_key, next_attempt_at, expires_at, finished_at)
     SELECT id, 'guest', venue_id, 'confirmation', 1, 'failed', gen_random_uuid(), now(), now(), now() FROM reservations WHERE status IN ('booked', 'cancelled')`,
  );
  assert.equal(status, 0);
  // The seed erases one booking. The others are owed a mail too, and that is no problem.
  assert.deepEqual(report.warnings, { erased_with_waiting_mail: 1 });
});

test("an empty database fails", { skip }, () => {
  const db = `oc_drill_empty_${process.pid}`;
  createDb(db);
  const { status, report } = runDrill(["-k", priv, "-d", dumpOf(db).dir]);
  assert.notEqual(status, 0);
  for (const name of ["missing_constraint_table_allocations_no_overlap", "no_migrations_recorded", "too_few_venues", "active_overlap:query_error"]) {
    assert.ok(report.failed.includes(name), `${name} not in ${report.failed}`);
  }
});

test("fewer venues than asked for fails", { skip }, () => {
  const { status, report } = runDrill(["-k", priv, "-i", good.file, "-v", "2"]);
  assert.notEqual(status, 0);
  assert.deepEqual(report.failed, ["too_few_venues"]);
});

test("the newest dump by name is judged, and a stale one fails before any restore", { skip }, () => {
  const dir = join(work, "stale");
  mkdirSync(dir);
  const at = (minutesAgo) => `opencovers-${new Date(Date.now() - minutesAgo * 60_000).toISOString().slice(0, 16).replace(":", "")}.dump.age`;
  // Both files are new on disk: the age comes from the name, which survives a copy.
  const [older, newer] = [at(600), at(90)];
  copyFileSync(good.file, join(dir, older));
  copyFileSync(good.file, join(dir, newer));
  const stale = runDrill(["-k", priv, "-d", dir]);
  assert.notEqual(stale.status, 0);
  assert.equal(stale.report.reason, "the dump is older than 65 minutes");
  assert.equal(stale.report.file, newer);
  assert.equal(stale.throwaway, undefined);

  assert.equal(runDrill(["-k", priv, "-d", dir, "-a", "120"]).status, 0);
  assert.equal(runDrill(["-k", priv, "-i", join(dir, older), "-a", "0"]).status, 0);
  const refused = spawnSync("bash", [drill, ...base, "-k", priv, "-d", dir, "-a", "0"], { env, encoding: "utf8" });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /for -i only/);
});

/** OC_DOCKER that waits before pg_restore, as a slow restore does. */
function slowDocker(seconds) {
  const slow = join(work, `slow-docker-${seconds}`);
  writeFileSync(slow, `#!/usr/bin/env bash\ncase " $* " in *" pg_restore "*) sleep ${seconds} ;; esac\nexec "${shim}" "$@"\n`);
  chmodSync(slow, 0o755);
  return slow;
}

test("a restore over the time limit fails", { skip }, () => {
  const { status, report, throwaway } = runDrill(["-k", priv, "-i", good.file, "-s", "2"], { OC_DOCKER: slowDocker(4) });
  assert.notEqual(status, 0);
  assert.deepEqual(report.failed, ["restore_time_limit"]);
  assert.ok(throwaway);
});

test("an interrupted drill drops its database", { skip }, async () => {
  const child = spawn("bash", [drill, ...base, "-k", priv, "-i", good.file], {
    env: { ...env, OC_DOCKER: slowDocker(30) },
    detached: true,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const closed = new Promise((done) => child.on("close", done));
  const deadline = Date.now() + 30_000;
  let throwaway;
  while (!(throwaway && dbExists(throwaway))) {
    assert.ok(Date.now() < deadline, `no database appeared: ${stdout}${stderr}`);
    await new Promise((done) => setTimeout(done, 100));
    throwaway = /into (opencovers_drill_\w+)/.exec(stdout)?.[1];
  }
  // The whole process group, as Ctrl-C or `systemctl stop` does.
  process.kill(-child.pid, "SIGTERM");
  const { report } = read(await closed, stdout, stderr);
  assert.equal(report.reason, "interrupted");
});

// --- The calls that tell a monitor how a drill ended --------------------------------------------------------------

async function watched(args, extraEnv = {}, onStart = () => {}) {
  const at = await monitor();
  const child = spawn("bash", [drill, ...base, ...args], {
    env: { ...env, DRILL_PING_OK_URL: at.ok, DRILL_PING_FAIL_URL: at.fail, ...extraEnv },
    detached: true,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const closed = new Promise((done) => child.on("close", done));
  let status;
  try {
    await onStart(child, () => stdout);
    status = await closed;
  } finally {
    // A check that fails above must not leave the run open: the server would keep the test process alive.
    if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid, "SIGKILL");
    at.close();
  }
  assert.doesNotMatch(stdout + stderr, /secret-|127\.0\.0\.1:\d+\//);
  return { ...read(status, stdout, stderr), calls: at.calls };
}

const called = (url) => [{ method: "GET", url, bytes: 0 }];

test("a drill that passes calls the success address once, with no data and without printing it", { skip }, async () => {
  const r = await watched(["-k", priv, "-i", good.file]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.calls, called("/secret-ok"));
});

test("a drill that fails a check calls the failure address", { skip }, async () => {
  const r = await watched(["-k", priv, "-i", good.file, "-v", "2"]);
  assert.equal(r.status, 1);
  assert.deepEqual(r.calls, called("/secret-fail"));
});

// Needs no database and no age key: it stops before both.
test("a drill that stops before it restores calls the failure address", async () => {
  const r = await watched(["-k", "-", "-d", join(work, "no-such-directory")]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.deepEqual(r.calls, called("/secret-fail"));
});

test("a drill that is stopped half way calls the failure address", { skip }, async () => {
  const r = await watched(["-k", priv, "-i", good.file], { OC_DOCKER: slowDocker(31) }, async (child, output) => {
    const deadline = Date.now() + 30_000;
    let made;
    while (!(made && dbExists(made))) {
      assert.ok(Date.now() < deadline, `no database appeared: ${output()}`);
      await new Promise((done) => setTimeout(done, 100));
      made = /into (opencovers_drill_\w+)/.exec(output())?.[1];
    }
    process.kill(-child.pid, "SIGTERM");
  });
  assert.equal(r.report.reason, "interrupted");
  assert.deepEqual(r.calls, called("/secret-fail"));
});

test("an address that cannot be reached does not change the result, and is not printed", { skip }, async () => {
  const r = await watched(["-k", priv, "-i", good.file], { DRILL_PING_OK_URL: "http://127.0.0.1:1/secret-ok" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stderr, /could not call the success address/);
  assert.equal(r.report.result, "pass");
});

test("in CI the drill tests are not skipped", { skip: !process.env.CI }, () => {
  assert.equal(skip, false, `CI must install age and expose the postgres container: ${skip}`);
});
