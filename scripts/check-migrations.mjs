#!/usr/bin/env node
// Keeps apps/api/migrations/meta to the one Drizzle snapshot that drizzle-kit needs: the latest.
// `drizzle-kit generate` diffs the schema against the newest snapshot only, and `drizzle-kit check` only compares
// snapshots with each other, so older ones are dead weight (about 5 000 lines each). When `pnpm db:generate` adds
// a migration it also adds a snapshot: delete the previous snapshot in the same commit. The .sql files and
// _journal.json are never touched. Plain Node, no dependencies.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Returns the list of problems for a migrations folder (empty when fine). */
export function checkMigrations(dir) {
  const meta = join(dir, "meta");
  const journal = JSON.parse(readFileSync(join(meta, "_journal.json"), "utf8"));
  const last = journal.entries.at(-1)?.tag;
  if (!last) return ["_journal.json has no entries"];
  const snapshots = readdirSync(meta).filter((f) => /^\d+_snapshot\.json$/.test(f)).sort();
  const wanted = `${last.slice(0, 4)}_snapshot.json`;
  const errors = [];
  if (!snapshots.includes(wanted)) errors.push(`missing ${wanted}, the snapshot of the latest migration (${last})`);
  const extra = snapshots.filter((f) => f !== wanted);
  if (extra.length) {
    errors.push(
      `${extra.length} old snapshot(s) in migrations/meta (${extra.slice(0, 3).join(", ")}${extra.length > 3 ? ", ..." : ""}); keep only ${wanted}. Delete the older ones in the same commit as the new migration.`,
    );
  }
  return errors;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const errors = checkMigrations(join(root, "apps/api/migrations"));
  if (errors.length) {
    console.error(errors.map((e) => `check-migrations: ${e}`).join("\n"));
    process.exit(1);
  }
  console.log("check-migrations: ok (one snapshot, the latest)");
}
