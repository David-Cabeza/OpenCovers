// Tests for scripts/env-prod-init.sh. Run with `pnpm test:scripts`.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const script = resolve(import.meta.dirname, "env-prod-init.sh");
const work = mkdtempSync(join(tmpdir(), "env-init-test-"));
test.after(() => rmSync(work, { recursive: true, force: true }));

const pub = generateKeyPairSync("x25519").publicKey.export({ type: "spki", format: "der" }).toString("base64");
const run = (out, answers) =>
  spawnSync("bash", [script, "-o", out], { encoding: "utf8", input: answers.map((a) => `${a}\n`).join("") });
const env = (file) =>
  Object.fromEntries(
    readFileSync(file, "utf8")
      .split("\n")
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );

test("writes the addresses and new secrets to a private file, and prints no secret", () => {
  const out = join(work, "a.env");
  const r = run(out, ["app.example.com", "book.example.com", pub, "re_test_123", "Reservas <reservas@example.com>"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(statSync(out).mode & 0o777, 0o600);

  const v = env(out);
  assert.equal(v.SITE_ADDRESS, "app.example.com");
  assert.equal(v.PUBLIC_URL, "https://app.example.com");
  assert.equal(v.WIDGET_ADDRESS, "book.example.com");
  assert.equal(v.BLOCKING_PUBLIC_KEY, pub);
  assert.equal(v.RESEND_FROM_EMAIL, '"Reservas <reservas@example.com>"');
  assert.equal(v.SIGNUP, "first-user");
  const secrets = ["POSTGRES_PASSWORD", "BETTER_AUTH_SECRET", "BLOCKLIST_KEY", "PUBLIC_CHALLENGE_SECRET", "RESEND_KEY_ENCRYPTION_KEY"];
  assert.match(v.POSTGRES_PASSWORD, /^[0-9a-f]{48}$/);
  for (const name of secrets.slice(1)) assert.equal(Buffer.from(v[name], "base64").length, 32, name);
  assert.equal(new Set(secrets.map((n) => v[n])).size, secrets.length);
  for (const name of [...secrets, "RESEND_API_KEY"]) assert.ok(!(r.stdout + r.stderr).includes(v[name]), `${name} was printed`);
});

test("takes a sender with an apostrophe, and says which signs it does not take", () => {
  const out = join(work, "o.env");
  const r = run(out, ["app.example.com", "book.example.com", pub, "re_test_123", "L'Olivo <reservas@example.com>"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(env(out).RESEND_FROM_EMAIL, `"L'Olivo <reservas@example.com>"`);
  const bad = run(join(work, "o2.env"), ["app.example.com", "book.example.com", pub, "re_test_123", "$(id) <reservas@example.com>"]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr + bad.stdout, /" \$ \\ `/);
});

test("leaves email off when no Resend key is given", () => {
  const out = join(work, "b.env");
  const r = run(out, ["app.example.com", "book.example.com", pub, ""]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(env(out).RESEND_API_KEY, "");
});

test("never overwrites an existing file", () => {
  const out = join(work, "c.env");
  writeFileSync(out, "BETTER_AUTH_SECRET=keep-me\n");
  const r = run(out, ["app.example.com", "book.example.com", pub, ""]);
  assert.notEqual(r.status, 0);
  assert.equal(readFileSync(out, "utf8"), "BETTER_AUTH_SECRET=keep-me\n");
});

test("refuses bad answers and writes nothing", () => {
  const cases = {
    "a URL instead of a host name": ["https://app.example.com", "book.example.com", pub, ""],
    "one name for both": ["app.example.com", "app.example.com", pub, ""],
    "a private key": ["app.example.com", "book.example.com", "-----BEGIN PRIVATE KEY-----", ""],
    "no blocking key": ["app.example.com", "book.example.com"],
    "not a Resend key": ["app.example.com", "book.example.com", pub, "sk_live_x", "a@example.com"],
  };
  for (const [name, answers] of Object.entries(cases)) {
    const out = join(work, "bad.env");
    const r = run(out, answers);
    assert.notEqual(r.status, 0, name);
    assert.equal(existsSync(out), false, name);
  }
});
