// Tests for scripts/backup.sh and scripts/restore.sh. Run with `pnpm test:scripts`.
// The stand-in for docker compose is in test-pg.mjs.
// The tests make their own source database and age key pair in a temp dir and drop them at the end. No secret is read.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pgHarness } from "./test-pg.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const backup = join(root, "scripts/backup.sh");
const restore = join(root, "scripts/restore.sh");

const { skip: skipRoundTrip, work, user: pgUser, shim, composeFile, envFile, pub, priv, psql } = pgHarness("backup-test-");
const suffix = String(process.pid);
const srcDb = `oc_backup_src_${suffix}`;
const newDb = `oc_backup_new_${suffix}`;

const baseEnv = { ...process.env, OC_DOCKER: shim, DB_USER: pgUser, DB_NAME: srcDb };
const run = (script, args, env = {}, input) =>
  spawnSync("bash", [script, ...args], { env: { ...baseEnv, ...env }, encoding: "utf8", input });

const target = join(work, "backups");
const args = (t = target, r = pub) => ["-f", composeFile, "-e", envFile, "-r", r, "-d", t];

test("backup refuses a retention above 30 days without the override", () => {
  const r = run(backup, args(), { BACKUP_RETENTION_DAYS: "31" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /above 30/);
  assert.equal(existsSync(target), false);
});

test("backup exits non-zero when the recipients file is missing", () => {
  const r = run(backup, args(join(work, "none"), join(work, "missing.txt")));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /recipients file not found/);
});

test("backup refuses a recipients file that holds a private key", () => {
  const bad = join(work, "bad-recipients.txt");
  writeFileSync(bad, "AGE-SECRET-KEY-1QQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQ\n");
  const r = run(backup, args(join(work, "none"), bad));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /private key|age is not installed/);
});

test("restore refuses the live database without -L", () => {
  const dump = join(work, "x.dump.age");
  const key = join(work, "x.key");
  writeFileSync(dump, "x");
  writeFileSync(key, "x");
  const r = run(restore, ["-f", composeFile, "-e", envFile, "-k", key, "-i", dump, "-n", srcDb]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /is the live database/);
});

test("round trip: dump, encrypt, decrypt, restore, row counts match", { skip: skipRoundTrip }, () => {
  psql("postgres", `CREATE DATABASE ${srcDb}`);
  try {
    psql(srcDb, "CREATE TABLE guests (id serial PRIMARY KEY, name text); INSERT INTO guests (name) SELECT 'guest ' || g FROM generate_series(1, 137) g");
    psql(srcDb, "CREATE TABLE tables_t (id serial PRIMARY KEY); INSERT INTO tables_t SELECT g FROM generate_series(1, 12) g");

    // Pre-existing files: one old, one recent. Only the old one may go.
    mkdirSync(target, { recursive: true });
    const old = join(target, "opencovers-2020-01-01T0000.dump.age");
    const recent = join(target, "opencovers-2999-01-01T0000.dump.age");
    writeFileSync(old, "old");
    writeFileSync(recent, "recent");
    const longAgo = new Date(Date.now() - 31 * 86400 * 1000);
    utimesSync(old, longAgo, longAgo);

    const b = run(backup, args(), { BACKUP_VERIFY_IDENTITY: priv });
    assert.equal(b.status, 0, b.stderr + b.stdout);
    const files = readdirSync(target);
    const made = files.filter((f) => /^opencovers-\d{4}-\d\d-\d\dT\d{4}\.dump\.age$/.test(f) && !f.includes("2020") && !f.includes("2999"));
    assert.equal(made.length, 1, files.join(","));
    assert.ok(!files.includes(basename(old)), "old dump should be rotated out");
    assert.ok(files.includes(basename(recent)), "recent dump should stay");
    // No plaintext dump and no partial file left behind.
    assert.deepEqual(files.filter((f) => /\.(dump|partial)$/.test(f) || f.startsWith(".")), [".last-good"]);
    assert.match(b.stdout, /deleted 1 local dump/);
    assert.doesNotMatch(b.stdout + b.stderr, /guest \d/);

    const r = run(restore, ["-f", composeFile, "-e", envFile, "-k", priv, "-i", join(target, made[0]), "-n", newDb]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /guests 137/);
    assert.match(r.stdout, /tables_t 12/);
    assert.equal(psql(newDb, "SELECT count(*) FROM guests"), "137");
    assert.match(r.stdout, /replay|erasures/i);

    // The same name again is refused: the target must be new.
    const again = run(restore, ["-f", composeFile, "-e", envFile, "-k", priv, "-i", join(target, made[0]), "-n", newDb]);
    assert.notEqual(again.status, 0);
    assert.match(again.stderr, /already exists/);

    // Key from standard input.
    psql("postgres", `DROP DATABASE ${newDb}`);
    const key = spawnSync("cat", [priv], { encoding: "utf8" }).stdout;
    const viaStdin = run(restore, ["-f", composeFile, "-e", envFile, "-k", "-", "-i", join(target, made[0]), "-n", newDb], {}, key);
    assert.equal(viaStdin.status, 0, viaStdin.stderr);
    assert.equal(psql(newDb, "SELECT count(*) FROM tables_t"), "12");
  } finally {
    psql("postgres", `DROP DATABASE IF EXISTS ${newDb} WITH (FORCE)`);
    psql("postgres", `DROP DATABASE IF EXISTS ${srcDb} WITH (FORCE)`);
  }
});

test("a failed dump leaves no file behind", { skip: skipRoundTrip }, () => {
  const t = join(work, "fail-target");
  const r = run(backup, args(t), { DB_NAME: "no_such_database_here" });
  assert.notEqual(r.status, 0);
  assert.deepEqual(readdirSync(t), []);
});

// --- The calls that tell a monitor how a run ended ---------------------------------------------------------------

// The monitor runs in this process, so the script has to run without blocking it.
async function watched(env, targetDir, recipients = pub, urls = {}) {
  const calls = [];
  const server = createServer((req, res) => {
    let bytes = 0;
    req.on("data", (d) => (bytes += d.length));
    req.on("end", () => {
      calls.push({ method: req.method, url: req.url, bytes });
      res.end();
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const at = `http://127.0.0.1:${server.address().port}`;
  const child = spawn("bash", [backup, ...args(targetDir, recipients)], {
    env: { ...baseEnv, BACKUP_PING_OK_URL: `${at}/secret-ok`, BACKUP_PING_FAIL_URL: `${at}/secret-fail`, ...urls, ...env },
  });
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  const status = await new Promise((done) => child.on("close", done));
  server.close();
  return { status, output, calls };
}

// A stand-in for docker compose whose "dump" is a few hundred bytes, so these runs need age and no PostgreSQL.
function fakeDump() {
  const fake = join(work, "docker-fake-dump");
  writeFileSync(fake, "#!/usr/bin/env bash\nhead -c 2000 /dev/zero\n");
  chmodSync(fake, 0o755);
  return fake;
}
const noAge = spawnSync("age", ["--version"], { stdio: "ignore" }).status !== 0 && "age is not installed";

test("a run that works calls the success address once, with no data and without printing it", { skip: noAge }, async () => {
  const r = await watched({ OC_DOCKER: fakeDump() }, join(work, "ping-ok"));
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(r.calls, [{ method: "GET", url: "/secret-ok", bytes: 0 }]);
  assert.doesNotMatch(r.output, /secret-|127\.0\.0\.1/);
});

test("only a run that does everything leaves the mark of a good backup", () => {
  const t = join(work, "mark");
  const bin = join(work, "mark-bin");
  mkdirSync(bin);
  const program = (name, body) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  const rclone = (body) => program("rclone", body);
  program("age", '{ echo age-encryption.org/v1; cat; } > "$4"');
  const recipients = join(work, "mark-recipients.txt");
  writeFileSync(recipients, `age1${"q".repeat(58)}\n`);
  const go = (env = {}) => run(backup, args(t, recipients), { OC_DOCKER: fakeDump(), PATH: `${bin}:${process.env.PATH}`, BACKUP_REMOTE: "rclone:box:oc", ...env });
  const dumps = () => readdirSync(t).filter((f) => f.endsWith(".age"));
  const mark = () => readdirSync(t).filter((f) => !f.endsWith(".age"));

  rclone("exit 1");
  assert.equal(go().status, 1);
  assert.equal(dumps().length, 1, "the dump of the failed run is there");
  assert.deepEqual(mark(), [], "and nothing calls it good");
  rclone('[ "$1" != delete ]');
  assert.equal(go().status, 1);
  assert.deepEqual(mark(), [], "nor when only the rotation fails");

  rclone("exit 0");
  assert.equal(go({ BACKUP_MARK: "0" }).status, 0);
  assert.deepEqual(mark(), [], "the dump of an update is not the hourly one");
  const before = dumps();
  const from = Math.floor(Date.now() / 1000);
  assert.equal(go().status, 0);
  assert.deepEqual(mark(), [".last-good"]);
  const good = readFileSync(join(t, ".last-good"), "utf8");
  const [, when, name] = /^(\d+) \d\d-\d\d-\d{4} \d\d:\d\d (\S+)\n$/.exec(good);
  assert.ok(Number(when) >= from && Number(when) <= Date.now() / 1000, good);
  assert.ok(dumps().includes(name) && !before.includes(name), good);

  rclone("exit 1");
  assert.equal(go().status, 1);
  assert.equal(readFileSync(join(t, ".last-good"), "utf8"), good, "a failed run leaves the mark of the last good one");
});

test("a run that fails calls the failure address, and still fails", async () => {
  const r = await watched({}, join(work, "ping-fail"), join(work, "missing.txt"));
  assert.equal(r.status, 1, r.output);
  assert.deepEqual(r.calls, [{ method: "GET", url: "/secret-fail", bytes: 0 }]);
  assert.doesNotMatch(r.output, /secret-|127\.0\.0\.1/);
});

// Unlike an update (ADR-0059), this script adds no key of its own that could hide a missing one.
for (const [how, body] of [["is empty", ""], ["holds only a comment", "# the backup key\n"], ["holds a key with a wrong letter", `age1${"x".repeat(58)}\n`]]) {
  test(`writes no backup and calls the failure address when the recipients file ${how}`, { skip: noAge }, async () => {
    const recipients = join(work, "no-key.txt");
    writeFileSync(recipients, body);
    const target = join(work, "no-key");
    const r = await watched({ OC_DOCKER: fakeDump() }, target, recipients);
    assert.equal(r.status, 1, r.output);
    assert.deepEqual(r.calls, [{ method: "GET", url: "/secret-fail", bytes: 0 }]);
    assert.deepEqual(existsSync(target) ? readdirSync(target) : [], []);
  });
}

test("an address that cannot be reached does not fail the backup, and is not printed", { skip: noAge }, async () => {
  const t = join(work, "ping-down");
  const r = await watched({ OC_DOCKER: fakeDump() }, t, pub, { BACKUP_PING_OK_URL: "http://127.0.0.1:1/secret-ok" });
  assert.equal(r.status, 0, r.output);
  assert.equal(readdirSync(t).filter((f) => f.endsWith(".age")).length, 1);
  assert.match(r.output, /could not call the success address/);
  assert.doesNotMatch(r.output, /secret-|127\.0\.0\.1/);
});

test("in CI the round trip is not skipped", { skip: !process.env.CI }, () => {
  assert.equal(skipRoundTrip, false, `CI must install age and expose the postgres container: ${skipRoundTrip}`);
});

test.after(() => rmSync(work, { recursive: true, force: true }));

function basename(p) {
  return p.slice(p.lastIndexOf("/") + 1);
}
