// Tests for scripts/backup.sh and scripts/restore.sh. Run with `pnpm test:scripts`.
// The scripts call `docker compose ... exec -T db CMD`. Here OC_DOCKER points at a shim that runs CMD against a local
// PostgreSQL instead: the CI service (TEST_DATABASE_URL) or, with BACKUP_TEST_CONTAINER, a running postgres container.
// The tests make their own source database and age key pair in a temp dir and drop them at the end. No secret is read.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const backup = join(root, "scripts/backup.sh");
const restore = join(root, "scripts/restore.sh");

const has = (cmd, args = ["--version"]) => spawnSync(cmd, args, { stdio: "ignore" }).status === 0;
const haveAge = has("age") && has("age-keygen");
const container = process.env.BACKUP_TEST_CONTAINER;
const url = new URL(process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/opencovers_test");
const havePg = container ? has("docker", ["version"]) : has("pg_dump") && has("psql") && has("pg_restore");
const skipRoundTrip = !haveAge
  ? "age is not installed (apt install age); the round trip needs it"
  : !havePg
    ? "no PostgreSQL client tools or BACKUP_TEST_CONTAINER; the round trip needs them"
    : false;
if (skipRoundTrip) console.log(`# SKIPPED round trip tests: ${skipRoundTrip}`);

const work = mkdtempSync(join(tmpdir(), "backup-test-"));
const suffix = String(process.pid);
const srcDb = `oc_backup_src_${suffix}`;
const newDb = `oc_backup_new_${suffix}`;
const pgUser = decodeURIComponent(url.username);

// Shim for `docker compose -f F --env-file E exec -T db CMD...`.
const shim = join(work, "docker");
writeFileSync(
  shim,
  container
    ? `#!/usr/bin/env bash\nshift 5\nshift 3\nexec docker exec -i ${container} "$@"\n`
    : `#!/usr/bin/env bash\nshift 5\nshift 3\nexec env PATH=/usr/lib/postgresql/16/bin:$PATH PGHOST=${url.hostname} PGPORT=${url.port || 5432} PGPASSWORD='${decodeURIComponent(url.password)}' "$@"\n`,
);
chmodSync(shim, 0o755);

const composeFile = join(work, "compose.yaml");
const envFile = join(work, ".env");
writeFileSync(composeFile, "services: {}\n");
writeFileSync(envFile, "X=1\n");

const baseEnv = { ...process.env, OC_DOCKER: shim, DB_USER: pgUser, DB_NAME: srcDb };
const run = (script, args, env = {}, input) =>
  spawnSync("bash", [script, ...args], { env: { ...baseEnv, ...env }, encoding: "utf8", input });
const psql = (db, sql) => {
  const r = spawnSync("bash", [shim, "compose", "-f", "x", "--env-file", "y", "exec", "-T", "db", "psql", "-U", pgUser, "-d", db, "-qAt", "-c", sql], {
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

const pub = join(work, "recipients.txt");
const priv = join(work, "dump.key");
if (haveAge) {
  const k = spawnSync("age-keygen", ["-o", priv], { encoding: "utf8" });
  assert.equal(k.status, 0);
  const publicKey = /public key: (age1\S+)/i.exec(k.stderr)?.[1];
  assert.ok(publicKey);
  writeFileSync(pub, `# dump key (test)\n${publicKey}\n`);
}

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
    assert.deepEqual(files.filter((f) => /\.(dump|partial)$/.test(f) || f.startsWith(".")), []);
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

test("in CI the round trip is not skipped", { skip: !process.env.CI }, () => {
  assert.equal(skipRoundTrip, false, `CI must install age and the PostgreSQL client: ${skipRoundTrip}`);
});

test.after(() => rmSync(work, { recursive: true, force: true }));

function basename(p) {
  return p.slice(p.lastIndexOf("/") + 1);
}
