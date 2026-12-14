// C135: only the operator command `blocked:export` opens sealed rows. Run as the operator runs it, in its own process
// against the test database, with the development pair whose private half is in the source.
import { spawn } from "node:child_process";
import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { beforeAll, beforeEach, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { blockedDataAccess, venues } from "../src/db/schema";
import { blocking, DEV_PRIVATE_KEY, seal } from "../src/lib/blocking";

const API = new URL("..", import.meta.url).pathname;
const A = "export-a";
const B = "export-b";
const REASON = "Juzgado de Primera Instancia 3, oficio 2026/118";

const reservation = {
  name: "Zuleika Marmolejo",
  email: "zuleika.marmolejo@example.com",
  phone: "+34600112233",
  commentary: "mesa junto a la ventana",
  dietary: { allergens: ["peanuts"], diets: [], note: "anafilaxia grave" },
};
const guest = { email: "zuleika.marmolejo@example.com", phone: "+34600112233", name: "Zuleika Marmolejo" };
const otherVenue = { name: "Bartolomé Quintanilla", email: "bartolome.q@example.com" };
const SECRETS = ["Zuleika", "zuleika.marmolejo", "600112233", "ventana", "anafilaxia", "Bartolom", "bartolome.q"];

const dir = mkdtempSync(join(tmpdir(), "blocked-export-"));
const devKeyFile = join(dir, "dev.key");
writeFileSync(devKeyFile, DEV_PRIVATE_KEY);
const devPem = createPrivateKey({ key: Buffer.from(DEV_PRIVATE_KEY, "base64"), format: "der", type: "pkcs8" })
  .export({ type: "pkcs8", format: "pem" })
  .toString();
const otherKeyFile = join(dir, "other.pem");
writeFileSync(otherKeyFile, generateKeyPairSync("x25519").privateKey.export({ type: "pkcs8", format: "pem" }));

function blockedExport(args: string[], stdin?: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, ["--import", "tsx", "src/db/blocked-export.ts", ...args], { cwd: API, env: process.env });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
  child.stdin.end(stdin ?? "");
  return new Promise((resolve) => child.on("close", (code) => resolve({ code, stdout, stderr })));
}

const accessRows = () => db.select().from(blockedDataAccess).orderBy(blockedDataAccess.id);

const expectNoValue = (text: string) => {
  for (const secret of SECRETS) expect(text).not.toContain(secret);
};

beforeAll(async () => {
  await migrateDb();
  expect(blocking.on && blocking.development, "the tests seal with the development pair").toBe(true);
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE TABLE idempotency_keys, blocked_data, blocked_data_access, venues RESTART IDENTITY CASCADE`);
  await db.insert(venues).values([
    { id: A, timezone: "Europe/Madrid" },
    { id: B, timezone: "Europe/Madrid" },
  ]);
  await db.transaction(async (tx) => {
    await seal(tx, { venueId: A, subjectKind: "reservation", reason: "erasure" }, [{ subjectId: "r-1", values: reservation }]);
    await seal(tx, { venueId: A, subjectKind: "guest", reason: "retention" }, [{ subjectId: "g-1", values: guest }]);
    await seal(tx, { venueId: B, subjectKind: "reservation", reason: "erasure" }, [{ subjectId: "r-b", values: otherVenue }]);
  });
});

it("opens exactly the venue's values and records one access row with none of them", async () => {
  const run = await blockedExport(["--", "--key-file", devKeyFile, "--venue", A, "--reason", REASON]);
  expect(run.code, run.stderr).toBe(0);
  const rows = JSON.parse(run.stdout) as Array<Record<string, unknown>>;
  expect(rows.map(({ blockedAt, destroyAfter, ...rest }) => rest)).toEqual([
    { subjectKind: "guest", subjectId: "g-1", reason: "retention", values: guest },
    { subjectKind: "reservation", subjectId: "r-1", reason: "erasure", values: reservation },
  ]);
  for (const row of rows) {
    // Three years by default (C133).
    const years = new Date(row.destroyAfter as string).getUTCFullYear() - new Date(row.blockedAt as string).getUTCFullYear();
    expect(years).toBe(3);
  }
  expect(run.stdout).not.toContain("Bartolom");
  expectNoValue(run.stderr);

  const access = await accessRows();
  expect(access).toMatchObject([{ venueId: A, reason: REASON, subjectId: null, rowsOpened: 2 }]);
  expectNoValue(JSON.stringify(access));
});

it("narrows to one subject and takes a PEM key from standard input", async () => {
  const run = await blockedExport(["--key-file", "-", "--venue", A, "--reason", REASON, "--subject", "g-1"], devPem);
  expect(run.code, run.stderr).toBe(0);
  expect((JSON.parse(run.stdout) as unknown[]).length).toBe(1);
  expect(JSON.parse(run.stdout)).toMatchObject([{ subjectKind: "guest", subjectId: "g-1", values: guest }]);
  expect(await accessRows()).toMatchObject([{ venueId: A, subjectId: "g-1", rowsOpened: 1 }]);
});

it("never opens another venue's row, also when --subject names it", async () => {
  const run = await blockedExport(["--key-file", devKeyFile, "--venue", A, "--reason", REASON, "--subject", "r-b"]);
  expect(run.code, run.stderr).toBe(0);
  expect(JSON.parse(run.stdout)).toEqual([]);
  expectNoValue(run.stdout + run.stderr);
  expect(await accessRows()).toEqual([]);
});

it("refuses a run without a venue, a reason or a key, with an empty reason, or for an unknown venue", async () => {
  const runs = [
    { args: ["--key-file", devKeyFile, "--venue", A], code: 2 },
    { args: ["--key-file", devKeyFile, "--venue", A, "--reason", "   "], code: 2 },
    { args: ["--key-file", devKeyFile, "--venue", A, "--reason", "x".repeat(501)], code: 2 },
    { args: ["--key-file", devKeyFile, "--reason", REASON], code: 2 },
    { args: ["--venue", A, "--reason", REASON], code: 2 },
    { args: ["--key-file", join(dir, "missing.pem"), "--venue", A, "--reason", REASON], code: 2 },
    { args: ["--key-file", devKeyFile, "--venue", A, "--reason", REASON, "--subject", ""], code: 2 },
    { args: ["--key-file", devKeyFile, "--venue", A, "--reason", REASON, "extra"], code: 2 },
    { args: ["--key-file", devKeyFile, "--venue", "no-such-venue", "--reason", REASON], code: 1 },
  ];
  const results = await Promise.all(runs.map(({ args }) => blockedExport(args)));
  for (const [i, run] of results.entries()) {
    expect(run.code, runs[i]!.args.join(" ")).toBe(runs[i]!.code);
    expect(run.stdout).toBe("");
    expectNoValue(run.stderr);
  }
  // A key file that holds no X25519 private key, the public half included.
  const notAKey = join(dir, "not-a-key");
  writeFileSync(notAKey, "MCowBQYDK2VuAyEAuvgjC3HPMV5A++lwvchrWqctLVJlreIL10nKEUwO+jk=");
  const bad = await blockedExport(["--key-file", notAKey, "--venue", A, "--reason", REASON]);
  expect(bad.code).toBe(2);
  expect(bad.stdout).toBe("");
  expect(await accessRows()).toEqual([]);
});

it("fails with a key that does not open the rows, prints no value and records nothing", async () => {
  const run = await blockedExport(["--key-file", otherKeyFile, "--venue", A, "--reason", REASON]);
  expect(run.code).toBe(1);
  expect(run.stdout).toBe("");
  expect(run.stderr).toContain("not opened reservation r-1");
  expect(run.stderr).toContain(`sealed with key ${blocking.on ? blocking.key.id : ""}`);
  expectNoValue(run.stderr);
  expect(await accessRows()).toEqual([]);
});

it("reports a row moved from another venue without opening it, exports the rest, and skips rows past their date", async () => {
  await db.execute(sql`update blocked_data set venue_id = ${A} where subject_id = 'r-b'`);
  await db.execute(
    sql`update blocked_data set blocked_at = now() - interval '4 years', destroy_after = now() - interval '1 year' where subject_id = 'g-1'`,
  );
  const run = await blockedExport(["--key-file", devKeyFile, "--venue", A, "--reason", REASON]);
  expect(run.code, run.stderr).toBe(0);
  expect(JSON.parse(run.stdout)).toMatchObject([{ subjectId: "r-1", values: reservation }]);
  expect((JSON.parse(run.stdout) as unknown[]).length).toBe(1);
  expect(run.stderr).toContain("not opened reservation r-b");
  expect(run.stdout + run.stderr).not.toContain("Bartolom");
  expect(await accessRows()).toMatchObject([{ venueId: A, rowsOpened: 1 }]);
});

it("writes an access row per run", async () => {
  await blockedExport(["--key-file", devKeyFile, "--venue", A, "--reason", "first request"]);
  await blockedExport(["--key-file", devKeyFile, "--venue", B, "--reason", "second request"]);
  const access = await accessRows();
  expect(access.map((a) => [a.venueId, a.reason, a.rowsOpened])).toEqual([
    [A, "first request", 2],
    [B, "second request", 1],
  ]);
  expect(access.every((a) => a.accessedAt instanceof Date)).toBe(true);
});
