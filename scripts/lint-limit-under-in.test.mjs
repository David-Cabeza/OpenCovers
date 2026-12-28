// Proves the rule of tools/lint/no-limit-under-in.grit through the repository's own biome.json. The cases live here as
// text and are written to a temporary copy, so `pnpm lint` never reads them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const ROOT = path.join(import.meta.dirname, "..");
const BIOME = createRequire(import.meta.url).resolve("@biomejs/biome/bin/biome");

const fn = (body) => `export async function f(db, n) {\n${body}\n}\n`;
const sql = (text) => fn(`await db.execute(sql\`${text}\`);`);
const due = (tail) => `db.select({ id: jobs.id }).from(jobs).where(eq(jobs.done, false))${tail}`;

const FLAGGED = {
  "delete, inArray, query inside": fn(`await db.delete(jobs).where(inArray(jobs.id, ${due(".limit(n)")}));`),
  "update, inArray inside and(), skip locked": fn(
    `await db.update(jobs).set({ done: true }).where(and(eq(jobs.kind, 1), inArray(jobs.id, ${due('.limit(n).for("update", { skipLocked: true })')})));`,
  ),
  "delete, query in a const, for update": fn(
    `const due = ${due('.limit(n).for("update")')};\nawait db.delete(jobs).where(inArray(jobs.id, due)).returning();`,
  ),
  "update, query in a let, several lines, in a transaction": fn(`await db.transaction(async (tx) => {
  let due = tx
    .select({ id: jobs.id })
    .from(jobs)
    .limit(1)
    .for("update", { skipLocked: true });
  await tx
    .update(jobs)
    .set({ done: true })
    .where(
      inArray(jobs.id, due),
    );
});`),
  "delete, sql fragment in a builder": fn("await db.delete(jobs).where(sql`${jobs.id} in (select id from jobs limit ${n})`);"),
  "raw delete, lower case": sql("delete from ${jobs} where id in (select id from ${jobs} limit ${n})"),
  "raw update, upper case, several lines, skip locked": sql(`
    UPDATE jobs AS j SET done = true
    WHERE j.id IN (
      SELECT id FROM jobs WHERE kind = lower(coalesce(\${n}, 'a'))
      ORDER BY id LIMIT 10 FOR UPDATE SKIP LOCKED
    )`),
  "raw delete, = any": sql("delete from jobs where id = any (select id from jobs limit 3 for update)"),
  "raw query in a plain string": fn('await db.query("delete from jobs where id in (select id from jobs limit $1)", [n]);'),
};

const PASSED = {
  "one row with eq": fn(`const due = ${due(".limit(1)")};\nawait db.update(jobs).set({ done: true }).where(eq(jobs.id, due));`),
  "one row, raw =": sql("delete from jobs where id = (select id from jobs limit 1 for update skip locked)"),
  "materialized cte": sql(`with due as materialized (select id from jobs limit \${n} for update skip locked)
    delete from jobs where id in (select id from due)`),
  "ids read first": fn(
    `const due = await ${due(".limit(n)")};\nawait db.delete(jobs).where(inArray(jobs.id, due));\nconst ids = (await ${due(".limit(n)")}).map((row) => row.id);\nawait db.delete(jobs).where(inArray(jobs.id, ids));`,
  ),
  "read with inArray": fn(`const due = ${due(".limit(n)")};\nawait db.select().from(jobs).where(inArray(jobs.id, due)).for("update");`),
  "read, raw": sql("select * from jobs where id in (select id from jobs limit 5) for update"),
  "in without limit": fn(
    `await db.delete(jobs).where(inArray(jobs.id, ${due("")}));\nawait db.execute(sql\`delete from jobs where id in (select id from jobs)\`);`,
  ),
  "not in": fn(
    `await db.delete(jobs).where(notInArray(jobs.id, ${due(".limit(n)")}));\nawait db.execute(sql\`delete from jobs where id not in (select id from jobs limit \${n})\`);`,
  ),
  "limit outside the in": sql("delete from jobs where id in (select id from old) and kind = (select kind from kinds limit 1)"),
  "limit nested deeper": sql("delete from jobs where id in (select id from old where k = (select k from kinds limit 1))"),
  "only in a comment": fn("// delete from jobs where id in (select id from jobs limit 1)\nawait db.delete(jobs);"),
};

const fileOf = (name) => `apps/api/src/${name.replaceAll(/[^a-z]+/gi, "-")}.ts`;
const found = new Map();
let dir;

before(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "oc-lint-")));
  for (const file of ["biome.json", ".gitignore", "tools/lint"]) cpSync(path.join(ROOT, file), path.join(dir, file), { recursive: true });
  mkdirSync(path.join(dir, "apps/api/src"), { recursive: true });
  for (const [name, source] of Object.entries({ ...FLAGGED, ...PASSED })) writeFileSync(path.join(dir, fileOf(name)), source);
  const run = spawnSync(process.execPath, [BIOME, "lint", "--reporter=github", "--max-diagnostics=none"], { cwd: dir, encoding: "utf8" });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  for (const [, file] of run.stdout.matchAll(/^::error title=plugin,file=([^,]+),/gm)) {
    const key = path.relative(dir, file);
    found.set(key, (found.get(key) ?? 0) + 1);
  }
});

after(() => rmSync(dir, { recursive: true, force: true }));

for (const name of Object.keys(FLAGGED)) test(`flags: ${name}`, () => assert.equal(found.get(fileOf(name)), 1));
for (const name of Object.keys(PASSED)) test(`passes: ${name}`, () => assert.equal(found.get(fileOf(name)), undefined));
