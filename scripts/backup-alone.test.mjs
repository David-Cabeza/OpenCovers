// The hourly copy comes first: scripts/backup.sh makes it whatever has happened to the files beside it, and a monitor
// never keeps it waiting. Run with `pnpm test:scripts`. Needs git and curl, no database and no age.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { monitor } from "./test-pg.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const work = mkdtempSync(join(tmpdir(), "backup-alone-test-"));
const bin = join(work, "bin");
mkdirSync(bin);
const program = (name, body, dir = bin) => {
  writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
};
program("docker", "head -c 2000 /dev/zero");
program("age", '{ echo age-encryption.org/v1; cat; } > "$4"');
const recipients = join(work, "recipients.txt");
writeFileSync(recipients, `age1${"q".repeat(58)}\n`);
for (const name of ["compose.yaml", "env"]) writeFileSync(join(work, name), "");

let run = 0;

/** Runs `script` as the timer does, with a monitor that answers as `reply` says, and gives it `limit` seconds. */
async function backup(script, reply, { limit = 60, path = bin } = {}) {
  const at = await monitor(reply);
  const target = join(work, `copies-${++run}`);
  const args = [script, "-f", join(work, "compose.yaml"), "-e", join(work, "env"), "-r", recipients, "-d", target];
  const child = spawn("bash", args, {
    env: { ...process.env, PATH: `${path}:${process.env.PATH}`, OC_DOCKER: join(bin, "docker"), BACKUP_REMOTE: "", BACKUP_PING_OK_URL: at.ok, BACKUP_PING_FAIL_URL: at.fail },
    detached: true,
  });
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  let late = false;
  const clock = setTimeout(() => ((late = true), process.kill(-child.pid, "SIGKILL")), limit * 1000);
  const status = await new Promise((done) => child.on("close", done));
  clearTimeout(clock);
  at.close();
  assert.ok(!late, `still running after ${limit} s: ${output}`);
  assert.doesNotMatch(output, /secret-|127\.0\.0\.1/);
  const copies = existsSync(target) ? readdirSync(target).filter((f) => f.endsWith(".age")) : [];
  return { status, output, copies, calls: at.calls.map((call) => call.url) };
}

const git = (dir, ...args) =>
  spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "checkout.workers=1", ...args], { encoding: "utf8" });

test("makes the copy and calls the monitor in a checkout that an update left half written", async () => {
  const repo = join(work, "repo");
  const scripts = join(repo, "scripts");
  mkdirSync(scripts, { recursive: true });
  const ok = (...args) => assert.equal(git(repo, ...args).status, 0, args.join(" "));
  ok("init", "-q");
  writeFileSync(join(scripts, "backup.sh"), "exit 99\n");
  ok("add", "-A");
  ok("commit", "-q", "-m", "the release before");
  const before = git(repo, "rev-parse", "HEAD").stdout.trim();
  for (const name of readdirSync(join(root, "scripts")).filter((f) => f.endsWith(".sh"))) copyFileSync(join(root, "scripts", name), join(scripts, name));
  ok("add", "-A");
  ok("commit", "-q", "-m", "this release");
  const release = git(repo, "rev-parse", "HEAD").stdout.trim();
  ok("checkout", "-q", before);

  // git is killed as it writes lib-ping.sh, after backup.sh: files are written in the order of their names.
  ok("config", "filter.cut.smudge", "kill -9 $PPID");
  mkdirSync(join(repo, ".git/info"), { recursive: true });
  writeFileSync(join(repo, ".git/info/attributes"), "scripts/lib-ping.sh filter=cut\n");
  assert.notEqual(git(repo, "checkout", "-q", release).status, 0, "the checkout was cut");
  assert.ok(existsSync(join(repo, ".git/index.lock")));
  assert.ok(!existsSync(join(scripts, "lib-ping.sh")), "the file was not written");
  assert.equal(readFileSync(join(scripts, "backup.sh"), "utf8"), readFileSync(join(root, "scripts/backup.sh"), "utf8"), "but backup.sh was");

  const r = await backup(join(scripts, "backup.sh"));
  assert.equal(r.status, 0, r.output);
  assert.equal(r.copies.length, 1);
  assert.deepEqual(r.calls, ["/secret-ok"]);
});

test("makes the copy and calls the monitor through a link from another directory", async () => {
  const link = join(work, "hourly-backup");
  symlinkSync(join(root, "scripts/backup.sh"), link);
  const r = await backup(link);
  assert.equal(r.status, 0, r.output);
  assert.equal(r.copies.length, 1);
  assert.deepEqual(r.calls, ["/secret-ok"]);
});

test("a monitor that asks it to come back in an hour does not keep the copy waiting", async () => {
  const r = await backup(join(root, "scripts/backup.sh"), { status: 429, headers: { "Retry-After": "3600" } });
  assert.equal(r.status, 0, r.output);
  assert.equal(r.copies.length, 1);
  assert.deepEqual(r.calls, ["/secret-ok"]);
  assert.match(r.output, /could not call the success address/);
});

// curl 8.14 does this with a 429 or a 503 whose Retry-After is too long to wait for.
test("says in the log that the monitor refused the call, also when curl ends as if it had worked", async () => {
  const path = join(work, "bin-curl");
  mkdirSync(path);
  program("curl", "cat > /dev/null\nprintf 429", path);
  const r = await backup(join(root, "scripts/backup.sh"), undefined, { path: `${path}:${bin}` });
  assert.equal(r.status, 0, r.output);
  assert.equal(r.copies.length, 1);
  assert.match(r.output, /could not call the success address \(curl exit 0, answer 429\)/);
});

// backup.sh has its own notify() so that the copy needs no other file.
test("backup.sh and lib-ping.sh call the monitor with the same function", () => {
  const notify = (name) => /^notify\(\) \{\n[\s\S]*?^\}$/m.exec(readFileSync(join(root, "scripts", name), "utf8"))?.[0];
  assert.ok(notify("backup.sh"), "backup.sh has no notify()");
  assert.equal(notify("lib-ping.sh"), notify("backup.sh"));
});

test.after(() => rmSync(work, { recursive: true, force: true }));
