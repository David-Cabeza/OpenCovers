// Sorts the API's test files by what stops them from running against a URL (ADR-0054).
// Usage: node scripts/test-inventory.mjs [--files]
//
// It reads text, not types: a test counts for what it, or a helper it imports from test/, mentions. A file lands in the
// first bucket of BUCKETS it matches, so the bucket counts add up to the number of files.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const TEST_DIR = resolve(import.meta.dirname, "../apps/api/test");

const files = readdirSync(TEST_DIR, { recursive: true })
  .map(String)
  .filter((file) => /\.(test|exhaustive)\.ts$/.test(file))
  .sort();

/** The text of a test file and of every helper it imports from test/, directly or not. */
function closure(path, seen = new Set()) {
  if (seen.has(path)) return "";
  seen.add(path);
  const text = readFileSync(path, "utf8");
  let all = text;
  for (const [, spec] of text.matchAll(/(?:from\s+|import\()"(\.{1,2}\/[^"]+)"/g)) {
    const target = resolve(dirname(path), spec.replace(/(\.ts)?$/, ".ts"));
    if (!relative(TEST_DIR, target).startsWith("..") && existsSync(target)) all += closure(target, seen);
  }
  return all;
}

const SRC = /(?:from\s+|import\(\s*|vi\.(?:do)?[mM]ock\(\s*)"(?:\.\.\/)+src\/([^"]+)"/g;

/** What stops a file from running against a URL. A file can have several. */
export const OBSTACLES = {
  "imports src/": (f) => f.modules.length > 0,
  "prepares or reads the database": (f) => f.modules.includes("db/client") || /new pg\.(Client|Pool)/.test(f.text),
  "controls the clock": (f) => /useFakeTimers|setSystemTime|spyOn\(Date\b/.test(f.text),
  "uses doubles": (f) => /vi\.(mock|doMock|spyOn|fn|stubGlobal)\(|\.prototype\.\w+ = /.test(f.text),
  "configures the server": (f) => /vi\.stubEnv\(|process\.env(\.\w+|\[[^\]]+\])\s*=[^=]|delete process\.env/.test(f.text),
  "calls code below HTTP": (f) => f.modules.some((m) => /^(lib|demo)\//.test(m) && m !== "lib/api-keys"),
};

const has = (name) => (f) => OBSTACLES[name](f);

/** In the order the files should be converted, except the last two, which have no URL to run against. */
export const BUCKETS = [
  ["converted (test/contract)", (f) => f.file.startsWith("contract/")],
  ["tests the schema or a migration, not the server", (f) => /^database-|-upgrade\.test\.ts$/.test(f.file)],
  ["no app and no database: a unit or static test", (f) => !f.modules.includes("app") && !OBSTACLES["prepares or reads the database"](f)],
  ["needs a stand-in for an outside service or a module double", has("uses doubles")],
  ["needs a configured server", has("configures the server")],
  ["needs the clock", has("controls the clock")],
  ["calls the engine's functions", has("calls code below HTTP")],
  ["none of the above: most speak HTTP and seed through the database", () => true],
];

/** The order the server-bound buckets are converted in: fewest obstacles first (ADR-0054). */
const ORDER = [
  "none of the above: most speak HTTP and seed through the database",
  "calls the engine's functions",
  "needs the clock",
  "needs a configured server",
  "needs a stand-in for an outside service or a module double",
  "no app and no database: a unit or static test",
  "tests the schema or a migration, not the server",
  "converted (test/contract)",
];

const rows = files.map((file) => {
  const text = closure(join(TEST_DIR, file));
  const f = { file, text, modules: [...new Set([...text.matchAll(SRC)].map((m) => m[1].replace(/\.[jt]s$/, "")))] };
  return {
    file,
    bucket: BUCKETS.find(([, match]) => match(f))[0],
    obstacles: Object.keys(OBSTACLES).filter((name) => OBSTACLES[name](f)),
  };
});

console.log(`${rows.length} test files\n\nBy obstacle (a file can have several):`);
for (const name of Object.keys(OBSTACLES)) console.log(`  ${rows.filter((r) => r.obstacles.includes(name)).length}\t${name}`);
console.log("\nBy conversion bucket (each file once, in conversion order):");
for (const name of ORDER) {
  const inBucket = rows.filter((r) => r.bucket === name);
  console.log(`  ${inBucket.length}\t${name}`);
  if (process.argv.includes("--files")) for (const r of inBucket) console.log(`\t  ${r.file}`);
}
