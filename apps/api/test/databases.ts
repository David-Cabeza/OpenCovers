// One database per test worker, so test files run in parallel without truncating each other's rows.
// TEST_DATABASE_URL names the base database. Worker n uses `<base>_w<n>`; TEST_SERIAL=1 runs one file at a time on the
// base database itself, which is how to debug a test with a debugger or compare against the old behaviour.
// Without it, the base lives on the test server (`db-test` in compose.yaml) and is named after the checkout, so two
// worktrees never wipe each other's rows.
import { createHash } from "node:crypto";
import { availableParallelism } from "node:os";
import { basename, resolve } from "node:path";

/** The default base database of the checkout at `root`. Short enough to stay under PostgreSQL's 63 bytes with `_w<n>`. */
function databaseOf(root: string): string {
  const folder = basename(root).toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 24);
  return `opencovers_test_${folder}_${createHash("sha256").update(root).digest("hex").slice(0, 6)}`;
}

export const BASE_URL =
  process.env.TEST_DATABASE_URL ??
  `postgres://postgres:postgres@localhost:5433/${databaseOf(resolve(import.meta.dirname, "../../.."))}`;

export const serial = (): boolean => process.env.TEST_SERIAL === "1";

/** How many files run at once: TEST_WORKERS, else the cores up to 8. A sandboxed run on a small box sets TEST_WORKERS. */
export function workerCount(): number {
  if (serial()) return 1;
  const wanted = Number(process.env.TEST_WORKERS);
  if (Number.isInteger(wanted) && wanted >= 1) return wanted;
  return Math.min(8, availableParallelism());
}

/** The URL of worker `id`'s database (the base URL's database name with `_w<id>` appended). */
export function workerUrl(id: number | string, base = BASE_URL): string {
  if (serial()) return base;
  const url = new URL(base);
  url.pathname = `${url.pathname}_w${id}`;
  return url.href;
}

export const databaseName = (url: string): string => new URL(url).pathname.slice(1);
