// Shared by the tests of the scripts that call `docker compose ... exec -T db CMD`. OC_DOCKER points at a shim that
// runs CMD against a local PostgreSQL instead: the one in TEST_DATABASE_URL (CI) or, with BACKUP_TEST_CONTAINER, a
// running postgres container. A temp dir holds the shim, a stand-in compose project and a throwaway age key pair.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const has = (cmd, args = ["--version"]) => spawnSync(cmd, args, { stdio: "ignore" }).status === 0;

export function pgHarness(prefix) {
  const haveAge = has("age") && has("age-keygen");
  const container = process.env.BACKUP_TEST_CONTAINER;
  const url = new URL(process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/opencovers_test");
  const havePg = container ? has("docker", ["version"]) : has("pg_dump") && has("psql") && has("pg_restore");
  const skip = !haveAge
    ? "age is not installed (apt install age); the round trip needs it"
    : !havePg
      ? "no PostgreSQL client tools or BACKUP_TEST_CONTAINER; the round trip needs them"
      : false;
  if (skip) console.log(`# SKIPPED round trip tests: ${skip}`);

  const work = mkdtempSync(join(tmpdir(), prefix));
  const user = decodeURIComponent(url.username);
  const shim = join(work, "docker");
  writeFileSync(
    shim,
    container
      ? `#!/usr/bin/env bash\nshift 5\nshift 3\nexec docker exec -i ${container} "$@"\n`
      : `#!/usr/bin/env bash\nshift 5\nshift 3\nexec env PGHOST=${url.hostname} PGPORT=${url.port || 5432} PGPASSWORD='${decodeURIComponent(url.password)}' "$@"\n`,
  );
  chmodSync(shim, 0o755);

  const composeFile = join(work, "compose.yaml");
  const envFile = join(work, ".env");
  writeFileSync(composeFile, "services: {}\n");
  writeFileSync(envFile, "X=1\n");

  const psql = (db, sql) => {
    const r = spawnSync("bash", [shim, "compose", "-f", "x", "--env-file", "y", "exec", "-T", "db", "psql", "-U", user, "-d", db, "-qAt", "-v", "ON_ERROR_STOP=1", "-c", sql], {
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

  return { skip, work, url, user, shim, composeFile, envFile, pub, priv, psql };
}

/**
 * Stands in for the monitor, which answers 200 unless `reply` says otherwise. The script under test has to run without
 * blocking this process, or nobody answers it.
 */
export async function monitor(reply = {}) {
  const calls = [];
  const server = createServer((req, res) => {
    let bytes = 0;
    req.on("data", (d) => (bytes += d.length));
    req.on("end", () => {
      calls.push({ method: req.method, url: req.url, bytes });
      res.writeHead(reply.status ?? 200, reply.headers);
      res.end();
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const at = `http://127.0.0.1:${server.address().port}`;
  return { calls, ok: `${at}/secret-ok`, fail: `${at}/secret-fail`, close: () => server.close() };
}
