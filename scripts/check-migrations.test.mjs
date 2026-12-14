// Tests for scripts/check-migrations.mjs. Run with `pnpm test:scripts`.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkMigrations } from "./check-migrations.mjs";

function fixture(tags, snapshots) {
  const dir = mkdtempSync(join(tmpdir(), "check-migrations-"));
  mkdirSync(join(dir, "meta"));
  writeFileSync(join(dir, "meta/_journal.json"), JSON.stringify({ entries: tags.map((tag, idx) => ({ idx, tag })) }));
  for (const s of snapshots) writeFileSync(join(dir, "meta", s), "{}");
  return dir;
}

test("one snapshot for the latest migration passes", () => {
  const dir = fixture(["0000_a", "0001_b"], ["0001_snapshot.json"]);
  assert.deepEqual(checkMigrations(dir), []);
  rmSync(dir, { recursive: true });
});

test("an old snapshot piling up fails", () => {
  const dir = fixture(["0000_a", "0001_b"], ["0000_snapshot.json", "0001_snapshot.json"]);
  const errors = checkMigrations(dir);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /1 old snapshot.*0000_snapshot\.json/);
  rmSync(dir, { recursive: true });
});

test("a missing latest snapshot fails", () => {
  const dir = fixture(["0000_a", "0001_b"], ["0000_snapshot.json"]);
  const errors = checkMigrations(dir);
  assert.match(errors[0], /missing 0001_snapshot\.json/);
  rmSync(dir, { recursive: true });
});

test("the real migrations folder passes", () => {
  assert.deepEqual(checkMigrations(new URL("../apps/api/migrations", import.meta.url).pathname), []);
});
