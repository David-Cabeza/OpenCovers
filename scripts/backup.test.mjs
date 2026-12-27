// Tests for scripts/backup.sh and scripts/restore.sh. Run with `pnpm test:scripts`.
// The stand-in for docker compose is in test-pg.mjs.
// The tests make their own source database and age key pair in a temp dir and drop them at the end. No secret is read.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pgHarness } from "./test-pg.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const backup = join(root, "scripts/backup.sh");
const restore = join(root, "scripts/restore.sh");

const { skip: skipRoundTrip, work, url, user: pgUser, shim, composeFile, envFile, pub, priv, psql } = pgHarness("backup-test-");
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

// --- The mails that were waiting when the dump was made (ADR-0060) ------------------------------------------------

const api = join(root, "apps/api");
const OUTBOX = "0073_email_outbox";

/** The API's migrations on `db`: all of them, or those of the release from before the table of waiting mails. */
function migrate(db, { beforeOutbox = false } = {}) {
  let cwd = api;
  if (beforeOutbox) {
    cwd = join(work, "release-before");
    cpSync(join(api, "migrations"), join(cwd, "migrations"), { recursive: true });
    const journal = join(cwd, "migrations/meta/_journal.json");
    const { entries, ...rest } = JSON.parse(readFileSync(journal, "utf8"));
    const at = entries.findIndex((e) => e.tag === OUTBOX);
    assert.ok(at > 0);
    writeFileSync(journal, JSON.stringify({ ...rest, entries: entries.slice(0, at) }));
  }
  const target = new URL(url);
  target.pathname = `/${db}`;
  const r = spawnSync(join(api, "node_modules/.bin/tsx"), [join(api, "src/db/run-migrate.ts")], {
    cwd,
    env: { ...process.env, DATABASE_URL: target.href, NODE_ENV: "test" },
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr + r.stdout);
}

const BOOKINGS = `INSERT INTO venues (id, timezone) VALUES ('v', 'UTC');
  INSERT INTO reservations (id, venue_id, date, starts_at, ends_at, party_size, status)
    SELECT 'r' || g, 'v', '2030-01-01', '2030-01-01T20:00Z', '2030-01-01T22:00Z', 2, 'booked' FROM generate_series(1, 2) g`;
const MAILS = `INSERT INTO email_outbox (reservation_id, recipient, venue_id, kind, version, state, mail_key, in_doubt, last_error, next_attempt_at, expires_at, finished_at) VALUES
  ('r1', 'guest', 'v', 'confirmation', 1, 'pending', gen_random_uuid(), true, 'no_answer', now(), now() + interval '20 hours', null),
  ('r1', 'venue', 'v', 'notice', 1, 'pending', gen_random_uuid(), false, null, now(), now() + interval '20 hours', null),
  ('r2', 'guest', 'v', 'cancellation', 2, 'failed', gen_random_uuid(), false, '422 validation_error', now(), now() + interval '20 hours', '2029-01-01T00:00Z'),
  ('r2', 'venue', 'v', 'cancellation_notice', 2, 'uncertain', gen_random_uuid(), true, 'no_answer', now(), now() + interval '20 hours', '2029-01-01T00:00Z')`;
const mails = (db) =>
  psql(db, "SELECT reservation_id, recipient, state, last_error, finished_at = '2029-01-01T00:00Z' FROM email_outbox ORDER BY 1, 2").split("\n");
const WAITING = ["r1|guest|pending|no_answer|", "r1|venue|pending||"];
const STOPPED = ["r1|guest|uncertain|restored|f", "r1|venue|uncertain|restored|f"];
const GIVEN_UP = ["r2|guest|failed|422 validation_error|t", "r2|venue|uncertain|no_answer|t"];

/** Makes the source database with `fill`, dumps it and calls `check` with the encrypted dump. */
function withDump(name, fill, check) {
  const dir = join(work, `mail-${name}`);
  psql("postgres", `CREATE DATABASE ${srcDb}`);
  try {
    fill();
    const b = run(backup, args(dir));
    assert.equal(b.status, 0, b.stderr);
    const dumps = readdirSync(dir).filter((f) => f.endsWith(".dump.age"));
    assert.equal(dumps.length, 1, dumps.join(","));
    check(join(dir, dumps[0]));
  } finally {
    for (const db of [newDb, srcDb]) psql("postgres", `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
  }
}
const restoreTo = (dump, ...target) => run(restore, ["-f", composeFile, "-e", envFile, "-k", priv, "-i", dump, ...target]);

/**
 * The block of docs/hardening.md for a restore by hand, run whole in one shell, as when it is pasted. Only the names of
 * the user, the database and the files are other ones. `stop` and `up` do nothing here but say that they ran.
 */
function restoreByHand(dump) {
  const guide = readFileSync(join(root, "docs/hardening.md"), "utf8");
  const block = /^Manual fallback:\n[\s\S]*?^```sh\n([\s\S]*?)^```$/m.exec(guide)?.[1];
  assert.ok(block, "docs/hardening.md has no block after `Manual fallback:`");
  const here = block
    .replace("dump-private.key", priv)
    .replace(/opencovers-\S+\.dump\.age/, dump)
    .replaceAll("-U opencovers", `-U ${pgUser}`)
    .replaceAll("OWNER opencovers", `OWNER ${pgUser}`)
    .replaceAll("-d opencovers", `-d ${newDb}`)
    .replace(/(DATABASE (IF EXISTS )?)opencovers/g, `$1${newDb}`);
  const oc = `oc() {
    if [ "$1" != exec ]; then echo "RAN oc $*"; return; fi
    shift; [ "$1" != -T ] || shift
    '${shim}' compose -f x --env-file y exec -T "$@"
  }`;
  const r = spawnSync("bash", ["-c", `${oc}\n${here}`], { encoding: "utf8" });
  return { ...r, ran: r.stdout.split("\n").filter((line) => line.startsWith("RAN ")).map((line) => line.slice(4)) };
}

test("a restored dump with waiting mails has none left to send, by script, over the live database and by hand", { skip: skipRoundTrip }, () => {
  withDump("waiting", () => { migrate(srcDb); psql(srcDb, BOOKINGS); psql(srcDb, MAILS); }, (dump) => {
    const byHand = restoreByHand(dump);
    assert.equal(byHand.status, 0, byHand.stderr);
    assert.deepEqual(byHand.ran, ["oc stop api web", "oc up -d"]);
    assert.deepEqual(mails(newDb), [...STOPPED, ...GIVEN_UP]);
    psql("postgres", `DROP DATABASE ${newDb}`);

    const beside = restoreTo(dump, "-n", newDb);
    assert.equal(beside.status, 0, beside.stderr);
    assert.deepEqual(mails(newDb), [...STOPPED, ...GIVEN_UP]);
    assert.deepEqual(mails(srcDb), [...WAITING, ...GIVEN_UP]);

    const live = restoreTo(dump, "-L");
    assert.equal(live.status, 0, live.stderr);
    assert.deepEqual(mails(srcDb), [...STOPPED, ...GIVEN_UP]);
  });
});

test("a dump from before the table restores as before, and the new release then adds the table", { skip: skipRoundTrip }, () => {
  withDump("before", () => { migrate(srcDb, { beforeOutbox: true }); psql(srcDb, BOOKINGS); }, (dump) => {
    assert.equal(psql(srcDb, "SELECT to_regclass('public.email_outbox') IS NULL"), "t");
    const byHand = restoreByHand(dump);
    assert.equal(byHand.status, 0, byHand.stderr);
    assert.deepEqual(byHand.ran, ["oc stop api web", "oc up -d"]);
    assert.equal(psql(newDb, "SELECT count(*) FROM reservations"), "2");
    psql("postgres", `DROP DATABASE ${newDb}`);

    const r = restoreTo(dump, "-n", newDb);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /reservations 2/);
    migrate(newDb);
    assert.equal(psql(newDb, "SELECT (SELECT count(*) FROM reservations), (SELECT count(*) FROM email_outbox)"), "2|0");
  });
});

test("a restore that cannot stop the waiting mails fails, by script saying not to start the API, by hand without starting it", { skip: skipRoundTrip }, () => {
  const refuse = `CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''no''; END';
    CREATE TRIGGER refuse BEFORE UPDATE ON email_outbox FOR EACH ROW EXECUTE FUNCTION refuse()`;
  withDump("refused", () => { migrate(srcDb); psql(srcDb, BOOKINGS); psql(srcDb, MAILS); psql(srcDb, refuse); }, (dump) => {
    const r = restoreTo(dump, "-n", newDb);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Do not start the API/);
    assert.doesNotMatch(r.stdout, /restored in/);
    assert.deepEqual(mails(newDb), [...WAITING, ...GIVEN_UP]);

    // Twice: the second run starts from the database that the first one left.
    for (const attempt of ["first", "second"]) {
      const byHand = restoreByHand(dump);
      assert.notEqual(byHand.status, 0, attempt);
      assert.match(byHand.stderr, /ERROR: {2}no\n/, attempt);
      assert.deepEqual(byHand.ran, ["oc stop api web"], attempt);
      assert.deepEqual(mails(newDb), [...WAITING, ...GIVEN_UP], attempt);
    }
  });
});

test("a restore by hand that cannot read the dump does not start the API", { skip: skipRoundTrip }, () => {
  const broken = join(work, "broken.dump.age");
  writeFileSync(broken, "not a dump");
  try {
    const r = restoreByHand(broken);
    assert.notEqual(r.status, 0);
    assert.deepEqual(r.ran, ["oc stop api web"]);
  } finally {
    psql("postgres", `DROP DATABASE IF EXISTS ${newDb} WITH (FORCE)`);
  }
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
