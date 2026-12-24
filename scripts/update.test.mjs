// Tests for scripts/update.sh. Run with `pnpm test:scripts`.
// Each test builds a throw-away git repository that holds a copy of update.sh, a STUB backup.sh and a stub docker, so
// no real stack, database or age key is needed. The stubs append what they were asked to do to a log file, and the
// tests read the log and `git rev-parse HEAD` to see what ran and in which order.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const updateSrc = join(root, "scripts/update.sh");

const sh = (cwd, cmd, args) => {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `${cmd} ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const git = (cwd, ...args) =>
  sh(cwd, "git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args]);

// A stub backup.sh. BACKUP_MODE: ok (default) writes a valid-looking age file, fail exits 1, none exits 0 and writes nothing,
// bad writes a file that is not an age file.
const stubBackup = `#!/usr/bin/env bash
echo "backup $*" >> "$LOG"
while getopts "f:e:r:d:" o; do [ "$o" = d ] && dir=$OPTARG; done
case "\${BACKUP_MODE:-ok}" in
  fail) echo "stub backup failed" >&2; exit 1 ;;
  none) exit 0 ;;
  bad) printf 'not an age file %0300d' 0 > "$dir/opencovers-2026-12-09T0000.dump.age" ;;
  *) { printf 'age-encryption.org/v1\\n'; head -c 400 /dev/zero | tr '\\0' x; } > "$dir/opencovers-2026-12-09T0000.dump.age" ;;
esac
`;

// A stub docker. It logs the call and, for the health probe (compose ... exec), answers HEALTH=fail with a failure.
const stubDocker = `#!/usr/bin/env bash
echo "docker $* | head=$(git -C "$REPO" rev-parse --short HEAD)" >> "$LOG"
case " $* " in
  *" --wait api "*) [ "\${UPWAIT:-ok}" = fail ] && exit 1 ;;
  *" exec -T db psql "*)
    case " $* " in
      *" -d opencovers "*) echo "public.reservations 3" ;;
      *) echo "public.reservations \${COPY_ROWS:-3}" ;;
    esac
    exit 0 ;;
  *" exec "*)
    [ "\${HEALTH:-ok}" = fail ] && exit 1
    # With ROUTES set, the probe itself runs, against the answers in it.
    [ -z "\${ROUTES:-}" ] || NODE_OPTIONS="--import $FETCH_STUB" exec node "\${@: -2}" ;;
esac
exit 0
`;

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "update-test-"));
  const repo = join(dir, "repo");
  mkdirSync(join(repo, "scripts"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  copyFileSync(updateSrc, join(repo, "scripts/update.sh"));
  writeFileSync(join(repo, "scripts/backup.sh"), stubBackup);
  writeFileSync(join(repo, "scripts/restore.sh"), '#!/usr/bin/env bash\necho "restore $*" >> "$LOG"\n[ "${RESTORE:-ok}" = ok ]\n');
  writeFileSync(join(repo, ".gitignore"), "\n");
  writeFileSync(join(repo, "version.txt"), "1\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "one");
  git(repo, "tag", "v0.1.0");
  writeFileSync(join(repo, "version.txt"), "2\n");
  git(repo, "commit", "-q", "-am", "two");
  git(repo, "tag", "v0.2.0");
  git(repo, "checkout", "-q", "--detach", "v0.1.0");

  const fetchStub = join(dir, "fetch.mjs");
  writeFileSync(
    fetchStub,
    "globalThis.fetch = async (url) => new Response(...(JSON.parse(process.env.ROUTES)[new URL(url).pathname] ?? ['no such route', 404]).map((v, i) => (i ? { status: v } : v)));\n",
  );
  const docker = join(dir, "docker");
  writeFileSync(docker, stubDocker);
  chmodSync(docker, 0o755);
  const compose = join(dir, "compose.yaml");
  const envFile = join(dir, ".env");
  const recipients = join(dir, "recipients.txt");
  const backups = join(dir, "backups");
  writeFileSync(compose, "services: {}\n");
  writeFileSync(envFile, "X=1\n");
  writeFileSync(recipients, "age1xxx\n");
  const log = join(dir, "log.txt");
  writeFileSync(log, "");
  const run = (extra = [], env = {}, opts = {}) =>
    spawnSync("bash", [join(repo, "scripts/update.sh"), "-f", compose, "-e", envFile, "-r", recipients, "-d", backups, ...extra], {
      env: { ...process.env, OC_DOCKER: docker, LOG: log, REPO: repo, FETCH_STUB: fetchStub, UPDATE_HEALTH_TRIES: "3", UPDATE_HEALTH_INTERVAL: "0", ...env },
      encoding: "utf8",
      ...opts,
    });
  const lines = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
  const head = () => git(repo, "rev-parse", "HEAD");
  const key = join(dir, "key");
  writeFileSync(key, "AGE-SECRET-KEY-TEST\n");
  return { repo, run, lines, head, backups, dir, key };
}

test("update refuses a dirty working tree before anything runs", () => {
  const t = makeRepo();
  writeFileSync(join(t.repo, "version.txt"), "dirty\n");
  const before = t.head();
  const r = t.run(["v0.2.0"]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /uncommitted changes/);
  assert.deepEqual(t.lines(), []);
  assert.equal(t.head(), before);
});

test("update refuses a tag that does not exist, and a ref that is not vX.Y.Z", () => {
  const t = makeRepo();
  const before = t.head();
  const missing = t.run(["v9.9.9"]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /does not exist/);
  const branch = t.run(["main"]);
  assert.notEqual(branch.status, 0);
  assert.match(branch.stderr, /not a release tag/);
  assert.deepEqual(t.lines(), []);
  assert.equal(t.head(), before);
});

for (const mode of ["fail", "none", "bad"]) {
  test(`update aborts before any checkout when the backup is "${mode}"`, () => {
    const t = makeRepo();
    const before = t.head();
    const r = t.run(["v0.2.0"], { BACKUP_MODE: mode });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /nothing was changed/);
    assert.equal(t.head(), before, "the checkout must not have happened");
    assert.equal(t.lines().filter((l) => l.startsWith("docker")).length, 0, "docker must not have run");
  });
}

test("update on success runs backup, checkout, up and the health probe in that order", () => {
  const t = makeRepo();
  const v1 = t.head();
  const r = t.run(["v0.2.0"]);
  assert.equal(r.status, 0, r.stderr);
  const v2 = git(t.repo, "rev-parse", "v0.2.0^{commit}");
  assert.notEqual(v1, v2);
  assert.equal(t.head(), v2);
  const lines = t.lines();
  assert.match(lines[0], /^backup -f .*-d .*backups$/);
  assert.match(lines[1], /^docker compose -f .* --env-file .* build \| head=/);
  // The stack was started on the new code, after the checkout.
  assert.ok(lines[1].endsWith(`head=${v2.slice(0, 7)}`) || lines[1].includes(`head=${v2.slice(0, 7)}`));
  // The API before the rest, so the proxy is not stopped while it waits for an API that has not started.
  assert.match(lines[2], / up -d --no-build --wait api \|/);
  assert.match(lines[3], / up -d --no-build \|/);
  assert.match(lines[4], / exec -T api node -e /);
  assert.equal(lines.length, 5);
  assert.match(r.stdout, /Previous ref:\s+v0\.1\.0/);
  assert.match(r.stdout, /New ref:\s+v0\.2\.0/);
  assert.match(r.stdout, /Backup:\s+\S+opencovers-2026-12-09T0000\.dump\.age/);
  assert.match(r.stdout, /scripts\/update\.sh .* v0\.1\.0/);
  assert.match(r.stdout, /NEW database/);
  assert.ok(existsSync(join(t.backups, "opencovers-2026-12-09T0000.dump.age")));
});

test("update exits non-zero and prints rollback instructions when the API never answers", () => {
  const t = makeRepo();
  const v1 = t.head();
  const r = t.run(["v0.2.0"], { HEALTH: "fail" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /was not ready after 3 tries/);
  assert.match(r.stderr, /Previous ref:\s+v0\.1\.0/);
  assert.match(r.stderr, new RegExp(`checkout --detach ${v1}`));
  assert.match(r.stderr, /NEW database with scripts\/restore\.sh/);
  assert.match(r.stderr, /never restores and never deletes/);
  assert.equal(t.lines().filter((l) => / exec -T api /.test(l)).length, 3);
});

test("update leaves the proxy running when the API does not become healthy", () => {
  const t = makeRepo();
  const r = t.run(["v0.2.0"], { UPWAIT: "fail" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /did not become healthy/);
  assert.match(r.stderr, /Previous ref:\s+v0\.1\.0/);
  assert.equal(t.lines().filter((l) => / up -d --no-build \|/.test(l)).length, 0);
});

test("update has no way to skip the backup", () => {
  const t = makeRepo();
  const script = readFileSync(updateSrc, "utf8");
  assert.doesNotMatch(script, /SKIP_BACKUP|NO_BACKUP|skip.backup|--force|--no-backup/i);
  const before = t.head();
  // Unknown flags are a usage error, and variables that sound like a skip change nothing.
  for (const flag of ["-s", "-n", "-y", "--skip-backup", "--no-backup"]) {
    const r = t.run([flag, "v0.2.0"]);
    assert.notEqual(r.status, 0, flag);
    assert.equal(t.head(), before);
  }
  const r = t.run(["v0.2.0"], { SKIP_BACKUP: "1", UPDATE_SKIP_BACKUP: "1", BACKUP_MODE: "fail" });
  assert.notEqual(r.status, 0);
  assert.equal(t.head(), before);
});

const up = '{"ok":true}';
const probed = (routes) => makeRepo().run(["v0.2.0"], { ROUTES: JSON.stringify(routes) });

test("update waits for readiness, not for a process that only answers /health", () => {
  assert.equal(probed({ "/health": [up, 200], "/health/ready": [up, 200] }).status, 0);
  const notReady = probed({ "/health": [up, 200], "/health/ready": ['{"ok":false}', 503] });
  assert.notEqual(notReady.status, 0);
  assert.match(notReady.stderr, /was not ready/);
});

test("update to a release without /health/ready asks its /health", () => {
  const r = probed({ "/health": [up, 200] });
  assert.equal(r.status, 0, r.stderr);
});

// scripts/instalar.sh moves an instance to a commit of main, not to a release (ADR-0059).
test("update takes a full commit id that is in origin/main, and refuses one that is not", () => {
  const t = makeRepo();
  const v2 = git(t.repo, "rev-parse", "v0.2.0^{commit}");
  git(t.repo, "update-ref", "refs/remotes/origin/main", v2);
  git(t.repo, "checkout", "-q", "-b", "side", "v0.2.0");
  git(t.repo, "commit", "-q", "--allow-empty", "-m", "not in main");
  const outside = git(t.repo, "rev-parse", "HEAD");
  git(t.repo, "checkout", "-q", "--detach", "v0.1.0");
  const refused = t.run([outside]);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /is not in origin\/main/);
  const short = t.run([v2.slice(0, 12)]);
  assert.match(short.stderr, /full commit id/);
  assert.deepEqual(t.lines(), []);
  const r = t.run([v2]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(t.head(), v2);
});

test("update -k stops the API, restores the backup it just took, and only then checks out", () => {
  const t = makeRepo();
  const r = t.run(["-k", t.key, "v0.2.0"]);
  assert.equal(r.status, 0, r.stderr);
  const calls = t.lines().filter((l) => /^(docker|backup|restore)/.test(l));
  const steps = calls.map((l) => (/^(backup|restore)/.exec(l) ?? /(stop api|psql|build|up -d)/.exec(l))?.[0]);
  assert.deepEqual(steps.slice(0, 6), ["stop api", "backup", "restore", "psql", "psql", "build"]);
  assert.match(calls[2], /-i .*opencovers-2026-12-09T0000\.dump\.age -n opencovers_previous/);
});

for (const [name, env] of [["does not restore", { RESTORE: "fail" }], ["restores with other row counts", { COPY_ROWS: "2" }]]) {
  test(`update -k changes nothing and starts the API again when the backup ${name}`, () => {
    const t = makeRepo();
    const before = t.head();
    const r = t.run(["-k", t.key, "v0.2.0"], env);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /nothing was changed/);
    assert.equal(t.head(), before);
    assert.match(t.lines().filter((l) => l.startsWith("docker")).at(-1), / start api \|/);
    assert.equal(t.lines().filter((l) => / build \|/.test(l)).length, 0);
  });
}
