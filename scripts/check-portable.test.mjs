// The scripts people run day to day work on macOS and on Linux. This fails on a command that only Linux has.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

const LINUX_ONLY = {
  setsid: /\bsetsid\b/,
  flock: /\bflock\b/,
  ss: /(?:^|[;&|({]\s*)ss\s+-|["'`]ss["'`]/,
  "sed -i": /\bsed\s+(?:-\w+\s+)*-i(?![.\w])/,
  "date -d": /\bdate\s+(?:-u\s+)?(?:-d\b|--date\b)/,
  "stat -c": /\bstat\s+(?:-c\b|--format\b)/,
  "/proc": /\/proc\//,
};

// They run only on the server that hosts an instance, which is Linux. An entry can go; a new one needs that reason.
const SERVER_ONLY = ["scripts/drill.sh", "scripts/server-setup.sh"];

const found = (text) => {
  const code = text.replace(/^\s*(?:#|\/\/|\/\*|\*).*$/gm, "");
  return Object.keys(LINUX_ONLY).filter((name) => new RegExp(LINUX_ONLY[name], "m").test(code));
};

test("each rule finds its command, and leaves the portable ones alone", () => {
  for (const [line, name] of [
    ['setsid node server.js &', "setsid"],
    ['flock /tmp/lock true', "flock"],
    ['busy() { ss -ltn "sport = :$1"; }', "ss"],
    ['spawn("ss", ["-ltn"])', "ss"],
    ['sed -i "s/a/b/" file', "sed -i"],
    ['made=$(date -u -d "$day" +%s)', "date -d"],
    ['made=$(stat -c %Y "$dump")', "stat -c"],
    ['cat /proc/1/status', "/proc"],
  ]) {
    assert.deepEqual(found(line), [name], line);
  }
  assert.deepEqual(found('sed -i.bak s/a/b/ f; date -u +%F; npm run dev -- -d; class ss;'), []);
  assert.deepEqual(found("  // flock is not on macOS"), []);
});

test("no day-to-day script uses a command that only Linux has", () => {
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "*.sh", "*.mjs", "package.json", "**/package.json"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter((file) => file && !file.endsWith(".test.mjs"));
  const problems = files.filter((file) => !SERVER_ONLY.includes(file)).flatMap((file) => found(readFileSync(resolve(root, file), "utf8")).map((name) => `${file}: ${name}`));
  assert.deepEqual(problems, []);
  assert.deepEqual(SERVER_ONLY.filter((file) => found(readFileSync(resolve(root, file), "utf8")).length === 0), [], "no longer needs its exemption");
});
