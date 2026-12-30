// Tests for scripts/backup.sh and scripts/restore.sh. Run with `pnpm test:scripts`.
// The stand-in for docker compose is in test-pg.mjs.
// The tests make their own source database and age key pair in a temp dir and drop them at the end. No secret is read.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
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

test("a wrong path is said before the API stops, and by the script with how to go on", () => {
  const there = join(work, "there");
  const missing = join(work, "missing");
  writeFileSync(there, "x");
  for (const [dump, key, message] of [[missing, there, /ERROR: dump not found/], [there, missing, /ERROR: key file not found/]]) {
    const guide = followGuide(dump, { key, env: { LC_ALL: "C" } });
    assert.notEqual(guide.status, 0);
    assert.match(guide.stderr, /missing.*No such file or directory/);
    assert.deepEqual(guide.ran, []);

    const r = run(restore, ["-f", composeFile, "-e", envFile, "-k", key, "-i", dump, "-L"]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, message);
    const last = r.stderr.trim().split("\n").at(-1);
    assert.match(last, /NOT CHANGED: this run did not touch the live database/);
    assert.ok(last.endsWith(`docker compose -f ${composeFile} --env-file ${envFile} up -d`), last);
  }
});

test("a private key with a letter missing is told apart from a bad dump, before the API stops", { skip: skipRoundTrip }, () => {
  const dump = join(work, "any.dump.age");
  const key = join(work, "short.key");
  writeFileSync(dump, "x");
  writeFileSync(key, readFileSync(priv, "utf8").trimEnd().slice(0, -1));
  const guide = followGuide(dump, { key });
  assert.notEqual(guide.status, 0);
  assert.match(guide.stdout, /private key was not copied whole/);
  assert.deepEqual(guide.ran, []);

  const r = run(restore, ["-f", composeFile, "-e", envFile, "-k", key, "-i", dump, "-L"]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /ERROR: the private key in .*short\.key was not copied whole/);
  assert.match(r.stderr, /NOT CHANGED/);
});

test("the guide takes only the private key from a pasted note, and leaves nothing for the shell", { skip: skipRoundTrip }, () => {
  const command = /^```sh\n(\( umask 077; [\s\S]*?)^```$/m.exec(readFileSync(join(root, "docs/hardening.md"), "utf8"))?.[1];
  const [publicLine, privateLine] = [/^# public key.*$/m, /^AGE-SECRET-KEY-1.*$/m].map((line) => line.exec(readFileSync(priv, "utf8"))[0]);
  for (const note of [privateLine, `${publicLine}\n${privateLine}`, `${privateLine}\n${publicLine}`, `Clave: ${privateLine} \r`]) {
    const taken = join(work, "taken.key");
    const r = spawnSync("bash", ["-c", `${command.replace("/dev/shm/dump-private.key", taken)}\ncat`], { input: `${note}\n`, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(taken, "utf8"), `${privateLine}\n`);
    assert.equal(statSync(taken).mode & 0o777, 0o600);
    assert.equal(r.stdout, "", "what is left is what the shell would run and keep");
    assert.doesNotMatch(r.stderr, /AGE-SECRET-KEY/);
    rmSync(taken);
  }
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
async function withDump(name, fill, check) {
  const dir = join(work, `mail-${name}`);
  psql("postgres", `CREATE DATABASE ${srcDb}`);
  try {
    fill();
    const b = run(backup, args(dir));
    assert.equal(b.status, 0, b.stderr);
    const dumps = readdirSync(dir).filter((f) => f.endsWith(".dump.age"));
    assert.equal(dumps.length, 1, dumps.join(","));
    await check(join(dir, dumps[0]));
  } finally {
    for (const db of ours().split(" ").filter(Boolean)) psql("postgres", `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
  }
}
const restoreTo = (dump, ...target) => run(restore, ["-f", composeFile, "-e", envFile, "-k", priv, "-i", dump, ...target]);

const ours = () => psql("postgres", `SELECT coalesce(string_agg(datname, ' ' ORDER BY datname), '') FROM pg_database WHERE datname ~ '^(${srcDb}|${newDb})'`);

/**
 * The block of docs/hardening.md that puts a copy in the place of the live database, run whole in one shell, as when it
 * is pasted. Only the files are other ones, and the live database is the source. `stop` and `up` only say that they ran.
 */
function followGuide(dump, { key = priv, env = {}, input } = {}) {
  const guide = readFileSync(join(root, "docs/hardening.md"), "utf8");
  const block = /^```sh\n(copy=[\s\S]*?)^```$/m.exec(guide)?.[1];
  assert.match(block ?? "", /^oc stop api web &&$/m, "docs/hardening.md has no block that sets `copy=` and stops the API");
  const here = (key === "-" ? block.replace(/^\{ age-keygen .*\n/m, "").replace(" /dev/shm/dump-private.key >", " >") : block)
    .replaceAll("scripts/restore.sh", restore)
    .replace("compose.prod.yaml", composeFile)
    .replace(".env.prod", envFile)
    .replaceAll("/dev/shm/dump-private.key", key)
    .replace(/^copy=.*$/m, `copy=${dump}`);
  const r = spawnSync("bash", ["-c", `oc() { echo "RAN oc $*"; }\n${here}`], { env: { ...baseEnv, ...env }, encoding: "utf8", input });
  return { ...r, ran: r.stdout.split("\n").filter((line) => line.startsWith("RAN ")).map((line) => line.slice(4)) };
}

test("a restored dump with waiting mails has none left to send, in a new database and in the place of the live one", { skip: skipRoundTrip }, () =>
  withDump("waiting", () => { migrate(srcDb); psql(srcDb, BOOKINGS); psql(srcDb, MAILS); }, (dump) => {
    const beside = restoreTo(dump, "-n", newDb);
    assert.equal(beside.status, 0, beside.stderr);
    assert.deepEqual(mails(newDb), [...STOPPED, ...GIVEN_UP]);
    assert.deepEqual(mails(srcDb), [...WAITING, ...GIVEN_UP]);

    const live = followGuide(dump);
    assert.equal(live.status, 0, live.stderr);
    assert.deepEqual(live.ran, ["oc stop api web", "oc up -d"]);
    assert.deepEqual(mails(srcDb), [...STOPPED, ...GIVEN_UP]);
  }));

test("a dump from before the table restores as before, and the new release then adds the table", { skip: skipRoundTrip }, () =>
  withDump("before", () => { migrate(srcDb, { beforeOutbox: true }); psql(srcDb, BOOKINGS); }, (dump) => {
    assert.equal(psql(srcDb, "SELECT to_regclass('public.email_outbox') IS NULL"), "t");
    const live = followGuide(dump);
    assert.equal(live.status, 0, live.stderr);
    assert.equal(psql(srcDb, "SELECT count(*) FROM reservations"), "2");

    const r = restoreTo(dump, "-n", newDb);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /reservations 2/);
    migrate(newDb);
    assert.equal(psql(newDb, "SELECT (SELECT count(*) FROM reservations), (SELECT count(*) FROM email_outbox)"), "2|0");
  }));

test("a restore that cannot stop the waiting mails fails, leaves no copy and does not start the API", { skip: skipRoundTrip }, () => {
  const refuse = `CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''no''; END';
    CREATE TRIGGER refuse BEFORE UPDATE ON email_outbox FOR EACH ROW EXECUTE FUNCTION refuse()`;
  return withDump("refused", () => { migrate(srcDb); psql(srcDb, BOOKINGS); psql(srcDb, MAILS); psql(srcDb, refuse); }, (dump) => {
    for (const r of [restoreTo(dump, "-n", newDb), followGuide(dump)]) {
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /mails that were waiting in the dump could not be stopped/);
      assert.doesNotMatch(r.stdout, /restored in|oc up/);
      assert.equal(ours(), srcDb);
    }
  });
});

// --- The live database until the copy is known to be good ----------------------------------------------------------

const BOOKED_LATER = `INSERT INTO reservations (id, venue_id, date, starts_at, ends_at, party_size, status)
  VALUES ('later', 'v', '2030-01-02', '2030-01-02T20:00Z', '2030-01-02T22:00Z', 2, 'booked')`;
/** The live database: which one it is, and what it holds. */
const liveIs = () =>
  psql(srcDb, "SELECT (SELECT oid FROM pg_database WHERE datname = current_database()), (SELECT string_agg(id, ' ' ORDER BY id) FROM reservations)");
/** A live database with a booking that the dump does not have. */
const withLive = (name, check) =>
  withDump(name, () => { migrate(srcDb); psql(srcDb, BOOKINGS); }, (dump) => {
    psql(srcDb, BOOKED_LATER);
    return check(dump);
  });
/** OC_DOCKER that runs `before` when the command it is given matches `pattern`. */
function dockerWith(name, pattern, before) {
  const file = join(work, `docker-${name}`);
  writeFileSync(file, `#!/usr/bin/env bash\ncase " $* " in ${pattern}) ${before} ;; esac\nexec "${shim}" "$@"\n`);
  chmodSync(file, 0o755);
  return file;
}

test("no bad copy touches the live database, and each one says what happened", { skip: skipRoundTrip }, () =>
  withLive("bad", (dump) => {
    const file = (name, content) => {
      const path = join(work, `${name}.dump.age`);
      writeFileSync(path, content);
      return path;
    };
    const dumpOf = (name, ...statements) => {
      psql("postgres", `CREATE DATABASE ${newDb}`);
      for (const sql of statements) typeof sql === "string" ? psql(newDb, sql) : sql(newDb);
      const dir = join(work, `bad-${name}`);
      assert.equal(run(backup, args(dir), { DB_NAME: newDb }).status, 0);
      psql("postgres", `DROP DATABASE ${newDb}`);
      return join(dir, readdirSync(dir).find((f) => f.endsWith(".age")));
    };
    const whole = readFileSync(dump);
    const cut = file("cut", whole.subarray(0, Math.floor(whole.length / 2)));
    const lastByte = Buffer.from(whole);
    lastByte[lastByte.length - 1] ^= 0xff;
    const otherKey = join(work, "other.key");
    assert.equal(spawnSync("age-keygen", ["-o", otherKey]).status, 0);
    const noise = spawnSync("age", ["-R", pub], { input: Buffer.alloc(1 << 20, "not a dump ") }).stdout;

    const before = liveIs();
    assert.match(before, /\|later r1 r2$/);
    for (const [name, bad, message, options] of [
      ["cut", cut, /not copied whole\. Otherwise the file is cut or damaged/],
      ["damaged at the end", file("damaged", lastByte), /the file is cut or damaged/],
      ["the wrong key", dump, /no identity matched[\s\S]*it is the wrong key/, { key: otherKey }],
      ["the wrong key, typed", dump, /it is the wrong key/, { key: "-", input: readFileSync(otherKey) }],
      ["not a dump", file("noise", noise), /PostgreSQL could not restore it whole/],
      ["another program's", dumpOf("foreign", "CREATE TABLE invoices (n int)"), /not of an OpenCovers database/],
      ["with no venue", dumpOf("empty", migrate), /holds no venue/],
      ["another instance's", dumpOf("instance", migrate, BOOKINGS.replaceAll("'v'", "'w'")), /of another instance/],
    ]) {
      const r = followGuide(bad, options);
      assert.notEqual(r.status, 0, name);
      assert.match(r.stderr, message, name);
      assert.match(r.stderr, /did not touch the live database/, name);
      assert.deepEqual(r.ran, ["oc stop api web"], name);
      assert.equal(liveIs(), before, name);
      assert.equal(ours(), srcDb, `${name}: a database was left behind`);
    }

    // Into a new database: a failure leaves none, so the same command works with a good file.
    assert.notEqual(restoreTo(cut, "-n", newDb).status, 0);
    assert.equal(ours(), srcDb);
    assert.equal(restoreTo(dump, "-n", newDb).status, 0);
  }));

test("a restore cut half way leaves the live database, and running it again works", { skip: skipRoundTrip }, () =>
  withLive("interrupted", async (dump) => {
    const before = liveIs();
    const slow = dockerWith("slow", '*" pg_restore "*', "sleep 20");
    for (const signal of ["SIGTERM", "SIGKILL"]) {
      const child = spawn("bash", [restore, "-f", composeFile, "-e", envFile, "-k", priv, "-i", dump, "-L"], {
        env: { ...baseEnv, OC_DOCKER: slow }, detached: true, stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stderr.on("data", (d) => (output += d));
      const closed = new Promise((done) => child.on("close", done));
      // The line that the script writes once the database of the copy is there.
      await new Promise((done) => child.stdout.on("data", (d) => String(d).includes("restoring ") && done()));
      process.kill(-child.pid, signal);
      await closed;
      assert.equal(liveIs(), before, signal);
      // Nobody can tidy up after a SIGKILL or a power cut. The next run does.
      assert.equal(ours(), signal === "SIGKILL" ? `${srcDb} ${srcDb}_restoring` : srcDb, signal);
      if (signal === "SIGTERM") assert.match(output, /did not touch the live database/);
    }
    const again = followGuide(dump);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(ours(), srcDb);
    assert.match(liveIs(), /\|r1 r2$/);
  }));

/** A file of the process `pid` in /proc, or nothing once the process is gone. */
const procOf = (pid, file) => {
  try {
    return readFileSync(`/proc/${pid}/${file}`, "utf8");
  } catch {
    return "";
  }
};
/**
 * Runs a restore with -L and sends SIGTERM to its group when `age` runs and the script has not started pg_restore yet.
 * That lasts under a millisecond, so the script is stopped once its database is there and let go in steps, looking at its
 * children between them. Gives nothing if the script went past that point in one step.
 */
async function cutBeforePgRestore(dump) {
  const stops = dockerWith("stops", '*" CREATE DATABASE "*', `"${shim}" "$@"; read -ra stat < /proc/$$/stat; kill -STOP "\${stat[4]}"; exit 0`);
  // The key is never typed, so `age` waits for it.
  const child = spawn("bash", [restore, "-f", composeFile, "-e", envFile, "-k", "-", "-i", dump, "-L"], {
    env: { ...baseEnv, OC_DOCKER: stops }, detached: true, stdio: ["pipe", "ignore", "pipe"],
  });
  let output = "";
  child.stderr.on("data", (d) => (output += d));
  const closed = new Promise((done) => child.on("close", done));
  const { pid } = child;
  for (;;) {
    while (!/^State:\tT/m.test(procOf(pid, "status"))) {
      if (child.exitCode !== null) assert.fail(`the script ended before the cut:\n${output}`);
      await new Promise((done) => setTimeout(done, 1));
    }
    const children = procOf(pid, `task/${pid}/children`).split(" ").filter(Boolean).map((id) => procOf(id, "cmdline"));
    const isAge = (command) => /\bage\0-d\0/.test(command);
    if (children.length > 1) {
      process.kill(-pid, "SIGKILL");
      await closed;
      return undefined;
    }
    if (children.some(isAge)) break;
    // One that has not become its command yet does so while the script is stopped.
    if (children.some(Boolean)) await new Promise((done) => setTimeout(done, 1));
    else {
      process.kill(pid, "SIGCONT");
      for (const until = performance.now() + Math.random() * 0.05; performance.now() < until; );
      process.kill(pid, "SIGSTOP");
    }
  }
  process.kill(-pid, "SIGTERM");
  process.kill(-pid, "SIGCONT");
  await closed;
  return output;
}

test("a restore cut before pg_restore starts leaves no copy behind", { skip: skipRoundTrip || (!existsSync("/proc/self/stat") && "it needs /proc") }, () =>
  withLive("half-a-pipe", async (dump) => {
    const before = liveIs();
    let output;
    for (let tries = 0; output === undefined; tries++) {
      assert.ok(tries < 100, "the script was never seen between age and pg_restore");
      output = await cutBeforePgRestore(dump);
    }
    assert.equal(liveIs(), before);
    assert.equal(ours(), srcDb);
    assert.match(output, /did not touch the live database/);
  }));

test("a live database in use is not replaced, whoever uses it was there before or came while the copy was restored", { skip: skipRoundTrip }, () =>
  withLive("in-use", (dump) => {
    const before = liveIs();
    const use = `"${shim}" compose -f x --env-file y exec -T db psql -U ${pgUser} -d ${srcDb} -qc "SELECT pg_sleep(600)" < /dev/null > /dev/null 2>&1 &`;
    const connected = `SELECT count(*) FROM pg_stat_activity WHERE datname = '${srcDb}'`;
    const seen = `until [ "$("${shim}" compose -f x --env-file y exec -T db psql -U ${pgUser} -d postgres -qAtc "${connected}" < /dev/null)" = 1 ]; do sleep 0.1; done`;
    const leave = () => psql("postgres", `SELECT pg_terminate_backend(pid, 10000) FROM pg_stat_activity WHERE datname = '${srcDb}'`);

    assert.equal(spawnSync("bash", ["-c", `${use}\n${seen}`], { stdio: "ignore" }).status, 0);
    const there = followGuide(dump);
    assert.equal(psql("postgres", connected), "1", "whoever uses it is not thrown out");
    leave();
    assert.notEqual(there.status, 0);
    assert.match(there.stderr, /something is connected to \S+\. Stop the API first/);
    assert.doesNotMatch(there.stdout, /restoring /);

    const came = followGuide(dump, { env: { OC_DOCKER: dockerWith("came", '*" pg_restore "*', `${use}\n${seen}`) } });
    assert.equal(psql("postgres", connected), "1", "whoever uses it is not thrown out");
    leave();
    assert.notEqual(came.status, 0);
    assert.match(came.stderr, /did not take the place of \S+: .*something is still connected to it/);

    for (const r of [there, came]) {
      assert.match(r.stderr, /restore: NOT CHANGED: /);
      assert.doesNotMatch(r.stdout, /ACCESS IS CLOSED/);
      assert.deepEqual(r.ran, ["oc stop api web"]);
    }
    assert.equal(liveIs(), before);
    assert.equal(ours(), srcDb);
    assert.equal(followGuide(dump).status, 0);
    assert.match(liveIs(), /\|r1 r2$/);
  }));

test("a good copy takes the place of a live database, or of none, and leaves nothing else", { skip: skipRoundTrip }, () =>
  withLive("good", async (dump) => {
    const before = liveIs();
    const seen = join(work, "live-meanwhile");
    const look = `"${shim}" compose -f x --env-file y exec -T db psql -U ${pgUser} -d ${srcDb} -qAtc "SELECT string_agg(id, ' ' ORDER BY id) FROM reservations" < /dev/null > ${seen}`;
    const r = followGuide(dump, { env: { OC_DOCKER: dockerWith("look", '*" pg_restore "*', look) } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(seen, "utf8"), "later r1 r2\n", "the live database answers while the copy is restored");
    assert.deepEqual(r.ran, ["oc stop api web", "oc up -d"]);
    assert.match(r.stdout, /reservations 2\n[\s\S]*restored in \d+s into/);
    assert.match(liveIs(), /\|r1 r2$/);
    assert.notEqual(liveIs().split("|")[0], before.split("|")[0]);
    assert.equal(ours(), srcDb);

    psql("postgres", `DROP DATABASE ${srcDb}`);
    assert.equal(followGuide(dump).status, 0);
    assert.match(liveIs(), /\|r1 r2$/);
  }));

test("a database that another run put under the copy's name does not go live", { skip: skipRoundTrip }, () =>
  withLive("two-runs", (dump) => {
    const before = liveIs();
    const other = ["DROP DATABASE", "CREATE DATABASE"].map((sql) => `"${shim}" compose -f x --env-file y exec -T db psql -U ${pgUser} -d postgres -qc "${sql} ${srcDb}_restoring" < /dev/null`).join("; ");
    const r = followGuide(dump, { env: { OC_DOCKER: dockerWith("two-runs", '*" RENAME TO "*', other) } });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /did not take the place/);
    assert.equal(liveIs(), before);
  }));

/** What the script says, against what there is: `later` is the booking that only the database from before has. */
function endingOf(output) {
  const names = ours().split(" ");
  const before = names.filter((db) => psql(db, "SELECT count(*) FROM reservations WHERE id = 'later'") === "1");
  const said = /restored in \d+s/.test(output) ? "RESTORED" : /restore: (NOT CHANGED|CHANGED|NOT KNOWN)/.exec(output)?.[1];
  for (const db of before) if (db !== srcDb && said !== "RESTORED") assert.ok(output.includes(db), `${said} without naming ${db}:\n${output}`);
  const liveIsBefore = before.includes(srcDb);
  if (said === "NOT CHANGED") assert.ok(liveIsBefore, output);
  if (said === "CHANGED" || said === "RESTORED") assert.ok(!liveIsBefore, output);
  assert.equal(psql(srcDb, "SELECT count(*) FROM reservations WHERE id IN ('r1', 'r2')"), "2", "the live database is whole");
  return { said, before, names };
}
/** After any ending, a second run with a bad copy loses nothing, and one with a good copy leaves only that copy. */
function runAgain(dump, name) {
  const { before } = endingOf("restore: NOT KNOWN " + ours());
  const cut = join(work, "again-cut.dump.age");
  writeFileSync(cut, readFileSync(dump).subarray(0, 4000));
  const bad = restoreTo(cut, "-L");
  assert.notEqual(bad.status, 0, name);
  const after = before.includes(srcDb) ? "NOT CHANGED" : "CHANGED";
  for (const db of before) {
    assert.equal(psql(db, "SELECT count(*) FROM reservations WHERE id = 'later'"), "1", `${name}: ${db} lost the booking`);
    assert.ok(after === "NOT CHANGED" || bad.stderr.includes(db), `${name}: the second run does not say where ${db} is`);
  }
  assert.equal(restoreTo(dump, "-L").status, 0, name);
  assert.equal(ours(), srcDb, name);
}

const CHANGE = '*" RENAME TO "*';
const DELETION = `*'EXISTS "${srcDb}_replaced'*`;
const GONE = join(work, "server-gone");
const ONCE = join(work, "cut-once");
for (const [name, ending, pattern, does] of [
  ["the change is made, and its answer and the next one are lost, as with a Ctrl-C", "RESTORED", CHANGE, `"${shim}" "$@" >/dev/null; touch ${ONCE}; exit 130`],
  ["the change is made and its answer comes empty", "RESTORED", CHANGE, `"${shim}" "$@" >/dev/null; exit 0`],
  ["the client is cut before it asks", "NOT CHANGED", CHANGE, "exit 130"],
  ["the client is cut and the change arrives a second later", "NOT CHANGED", CHANGE, `( exec </dev/null >/dev/null 2>&1; command -p sleep 1; "${shim}" "$@" ) & exit 130`],
  ["the server goes before the change", "NOT KNOWN", CHANGE, `touch ${GONE}; exit 1`],
  ["the server goes after the change, with its answer", "NOT KNOWN", CHANGE, `"${shim}" "$@" >/dev/null; touch ${GONE}; exit 1`],
  ["the server goes once the change is confirmed", "CHANGED", CHANGE, `"${shim}" "$@"; touch ${GONE}; exit 0`],
  ["the client is cut while the old database is deleted", "RESTORED", DELETION, `[ -e ${ONCE}-was ] || { touch ${ONCE}-was; exit 130; }`],
]) {
  test(`a cut in the change of names: ${name}, and running it again loses nothing`, { skip: skipRoundTrip }, () =>
    withLive(`step-${name.replaceAll(/\W+/g, "-")}`, async (dump) => {
      // The script waits for a server that comes back. Here it does not, so the waits are nothing.
      const bin = join(work, "no-wait");
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, "sleep"), "#!/bin/sh\n");
      chmodSync(join(bin, "sleep"), 0o755);
      const docker = join(work, "docker-steps");
      writeFileSync(docker, `#!/usr/bin/env bash\n[ ! -e ${GONE} ] || exit 1\n[ ! -e ${ONCE} ] || { rm ${ONCE}; exit 130; }\ncase " $* " in ${pattern}) ${does} ;; esac\nexec "${shim}" "$@"\n`);
      chmodSync(docker, 0o755);
      const r = followGuide(dump, { env: { OC_DOCKER: docker, PATH: `${bin}:${process.env.PATH}` } });
      rmSync(GONE, { force: true });
      if (name.includes("later")) await new Promise((done) => setTimeout(done, 2500));
      const { said, names } = endingOf(r.stdout + r.stderr);
      assert.equal(said, ending, r.stderr);
      // Only of a database that is known to be the copy.
      assert.equal(r.stdout.includes("ACCESS IS CLOSED"), ["RESTORED", "CHANGED"].includes(ending), r.stdout);
      assert.deepEqual(r.ran, ending === "RESTORED" ? ["oc stop api web", "oc up -d"] : ["oc stop api web"]);
      if (ending === "RESTORED" || ending === "NOT CHANGED") assert.deepEqual(names, [srcDb]);
      runAgain(dump, name);
    }));
}

test("each database from before has a name of its own, and stays until a copy is in place", { skip: skipRoundTrip }, () =>
  withLive("own-name", (dump) => {
    const bin = join(work, "fixed-clock");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "sleep"), "#!/bin/sh\n");
    writeFileSync(join(bin, "date"), '#!/bin/sh\ncommand -p date -d @1798405200 "$@"\n');
    for (const name of ["sleep", "date"]) chmodSync(join(bin, name), 0o755);
    const PATH = `${bin}:${process.env.PATH}`;
    const restoreAt = (file, env = {}) => run(restore, ["-f", composeFile, "-e", envFile, "-k", priv, "-i", file, "-L"], { PATH, ...env });
    // The name that an earlier version of the script gave, with no number.
    const old = `${srcDb}_replaced_20261226_210000`;
    psql("postgres", `CREATE DATABASE ${old} TEMPLATE ${srcDb}`);

    const first = restoreAt(dump, { OC_DOCKER: dockerWith("keeps", DELETION, "exit 1") });
    assert.match(first.stderr, /restore: CHANGED: /);
    const names = ours().split(" ");
    assert.equal(names.length, 3, names.join(" "));
    assert.ok(names.includes(old));
    const cut = join(work, "own-name-cut.dump.age");
    writeFileSync(cut, readFileSync(dump).subarray(0, 4000));
    assert.match(restoreAt(cut).stderr, /restore: NOT CHANGED: /);
    assert.deepEqual(ours().split(" "), names);
    for (const db of names) if (db !== srcDb) assert.equal(psql(db, "SELECT count(*) FROM reservations WHERE id = 'later'"), "1", db);

    const second = restoreAt(dump);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(ours(), srcDb);
    assert.match(liveIs(), /\|r1 r2$/);
  }));

test("a disk with no room for both databases is said before anything starts", { skip: skipRoundTrip }, () =>
  withLive("disk", (dump) => {
    const before = liveIs();
    const full = dockerWith("full", '*" df "*', "printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\n/dev/x 100000 95000 5000 95%% /\\n'; exit 0");
    const r = followGuide(dump, { env: { OC_DOCKER: full } });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /not enough disk: the copy needs about \d+ MB beside what there is now, and 4 MB are free/);
    assert.doesNotMatch(r.stdout, /restoring /);
    assert.equal(liveIs(), before);
  }));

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
