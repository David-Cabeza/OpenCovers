// Tests for what scripts/drill-box.sh tells the monitor. Run with `pnpm test:scripts`.
// The script runs from a copy of the repository whose drill.sh and restore.sh are stand-ins, with stand-ins for id,
// docker, rclone and the box's host key on PATH. drill.test.mjs covers the real drill.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { monitor } from "./test-pg.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const work = mkdtempSync(join(tmpdir(), "drill-box-test-"));
const repo = join(work, "repo");
const bin = join(work, "bin");
for (const dir of [join(repo, "scripts"), bin]) mkdirSync(dir, { recursive: true });
for (const name of ["drill-box.sh", "lib-ping.sh", "lib-storagebox.sh"]) copyFileSync(join(root, "scripts", name), join(repo, "scripts", name));

const program = (path, body) => {
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(path, 0o755);
};
// The addresses the drill itself was given, one line a run: the monitor must hear from drill-box.sh alone.
program(join(repo, "scripts/drill.sh"), 'cat > /dev/null\necho "[${DRILL_PING_OK_URL-}][${DRILL_PING_FAIL_URL-}]" >> "$INNER"\nexit "${DRILL_STATUS:-0}"');
program(join(repo, "scripts/restore.sh"), 'cat > /dev/null\nexit "${RESTORE_STATUS:-0}"');
program(join(bin, "id"), "echo 0");
program(join(bin, "age"), "exit 0");
program(join(bin, "docker"), 'case " $* " in *" down "*) exit "${DOWN_STATUS:-0}" ;; esac');
program(
  join(bin, "rclone"),
  `case $1 in
  lsf) exit "\${BOX_STATUS:-0}" ;;
  copy) mkdir -p "$3"; [ -n "\${NO_DUMPS:-}" ] || touch "$3/opencovers-2026-01-01T0000.dump.age" ;;
esac`,
);
const hostKey = join(work, "host-key");
assert.equal(spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", hostKey]).status, 0);
const [type, key] = readFileSync(`${hostKey}.pub`, "utf8").split(" ");
program(join(bin, "ssh-keyscan"), `echo "box ${type} ${key}"`);
const fingerprint = spawnSync("ssh-keygen", ["-l", "-f", `${hostKey}.pub`], { encoding: "utf8" }).stdout.split(" ")[1];

const DUMP_KEY = "AGE-SECRET-KEY-1TEST";
let run = 0;

/** A drill machine: its own configuration directory, which keeps the addresses from one run to the next. */
function machine() {
  const dir = join(work, `machine-${++run}`);
  const inner = join(work, `inner-${run}`);
  const stored = join(dir, "drill.env");

  async function drill(input, env = {}, { args = [], onStart, reply, signal } = {}) {
    const at = await monitor(reply);
    // Before the script starts: a function here also writes the drill.env that the script reads first.
    const lines = typeof input === "function" ? input(at) : input;
    const child = spawn("bash", [join(repo, "scripts/drill-box.sh"), "-u", "u1", "-c", dir, ...args], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, BOX_FINGERPRINT: fingerprint, INNER: inner, ...env },
      detached: true,
    });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.stdin.on("error", () => {});
    // A test's signal is aborted when it ends, too: by then there is nothing to stop.
    signal?.addEventListener("abort", () => child.exitCode === null && child.signalCode === null && process.kill(-child.pid, "SIGKILL"));
    const closed = new Promise((done) => child.on("close", done));
    let status;
    try {
      if (onStart) {
        child.stdin.write(lines);
        await onStart(child, () => output);
      } else {
        child.stdin.end(lines);
      }
      status = await closed;
    } finally {
      // A check that fails above must not leave the run open: the server would keep the test process alive.
      if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid, "SIGKILL");
      at.close();
    }
    assert.doesNotMatch(output, /secret-|127\.0\.0\.1:\d+\//, "an address is never printed");
    assert.doesNotMatch(output, new RegExp(DUMP_KEY), "nor is the key");
    return { status, output, calls: at.calls };
  }

  /** As a run before left it, with the addresses of the monitor that listens now. */
  const remember = (at) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(stored, `DRILL_PING_OK_URL='${at.ok}'\nDRILL_PING_FAIL_URL='${at.fail}'\n`);
  };
  const known = (env, options) => drill((at) => (remember(at), `${DUMP_KEY}\n`), env, options);
  const inside = () => (existsSync(inner) ? readFileSync(inner, "utf8") : "");
  return { drill, known, remember, stored, inside };
}

const called = (url) => [{ method: "GET", url, bytes: 0 }];

test("the first drill asks for the two addresses, keeps them for root only and calls the success one once", async () => {
  const m = machine();
  let typed;
  const r = await m.drill((at) => ((typed = at), `${at.ok}\n${at.fail}\n${DUMP_KEY}\n`));
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(r.calls, called("/secret-ok"));
  assert.equal(readFileSync(m.stored, "utf8"), `DRILL_PING_OK_URL='${typed.ok}'\nDRILL_PING_FAIL_URL='${typed.fail}'\n`);
  assert.equal(statSync(m.stored).mode & 0o777, 0o600);
  assert.equal(m.inside(), "[][]\n");
});

test("the next drill asks for nothing but the key", async () => {
  const r = await machine().known();
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(r.calls, called("/secret-ok"));
});

for (const [how, env] of [
  ["the drill does not pass", { DRILL_STATUS: "1" }],
  ["no dump is arriving", { NO_DUMPS: "1" }],
  ["the Storage Box cannot be read", { BOX_STATUS: "1" }],
  ["the throwaway database cannot be removed", { DOWN_STATUS: "1" }],
]) {
  test(`calls the failure address, once, when ${how}`, async () => {
    const r = await machine().known(env);
    assert.equal(r.status, 1, r.output);
    assert.deepEqual(r.calls, called("/secret-fail"));
  });
}

test("a key that is not one calls the failure address", async () => {
  const m = machine();
  const r = await m.drill((at) => (m.remember(at), "\n"));
  assert.equal(r.status, 1, r.output);
  assert.deepEqual(r.calls, called("/secret-fail"));
});

test("a drill that passes and then cannot open the blocked data calls the failure address alone", async () => {
  const m = machine();
  const r = await m.known({ RESTORE_STATUS: "1" }, { args: ["-b", "venue-1"] });
  assert.equal(r.status, 1, r.output);
  assert.deepEqual(r.calls, called("/secret-fail"));
  assert.equal(m.inside(), "[][]\n", "the drill had passed");
});

test("a window closed while it waits for the key calls the failure address", async () => {
  const m = machine();
  const r = await m.drill(
    (at) => (m.remember(at), ""),
    {},
    {
      onStart: async (child, output) => {
        const deadline = Date.now() + 20_000;
        while (!output().includes("Mitad PRIVADA")) {
          assert.ok(Date.now() < deadline, output());
          await new Promise((done) => setTimeout(done, 50));
        }
        process.kill(-child.pid, "SIGHUP");
      },
    },
  );
  assert.notEqual(r.status, 0);
  assert.deepEqual(r.calls, called("/secret-fail"));
});

test("with no addresses it says nobody will hear, calls nothing and asks again the next time", async () => {
  const m = machine();
  for (let i = 0; i < 2; i++) {
    const r = await m.drill(`\n\n${DUMP_KEY}\n`);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /nadie se entera/);
    assert.deepEqual(r.calls, []);
  }
});

test("a monitor that asks it to come back in an hour does not keep the drill waiting", { timeout: 60_000 }, async (t) => {
  const r = await machine().known({}, { reply: { status: 429, headers: { "Retry-After": "3600" } }, signal: t.signal });
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(r.calls, called("/secret-ok"));
  assert.match(r.output, /could not call the success address/);
});

test("an address that is not one is refused and not printed", async () => {
  const r = await machine().drill("secret-not-a-url\n\n");
  assert.equal(r.status, 1);
  assert.match(r.output, /no es una dirección/);
});

test.after(() => rmSync(work, { recursive: true, force: true }));
