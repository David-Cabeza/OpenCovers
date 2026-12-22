#!/usr/bin/env node
// Fails when Apache-2.0 code imports AGPL-3.0 code (ADR-0053, LICENSING.md). Plain Node, no dependencies.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Everything outside these folders is Apache-2.0, so a new folder is checked without being listed.
const AGPL = [
  { dir: "apps/api", name: "@opencovers/api" },
  { dir: "apps/web", name: "@opencovers/web" },
];

const CODE = /\.(?:[cm]?[jt]sx?|json|css|html)$/;
const inside = (path, dir) => path === dir || path.startsWith(`${dir}/`);
const names = AGPL.map((c) => c.name).join("|");
// What follows from, import, require, vi.mock or a CSS directive. Reading a file by its path is not an import.
const IMPORT = /(?:\bfrom|\bimport|\brequire|\bvi\.mock|@source|@reference|\burl)\s*\(?\s*["'`]([^"'`\n]+)["'`]/g;
// In a build configuration any relative path can point the build at a folder: aliases, extends, include.
const CONFIG = /(?:^|\/)(?:tsconfig[^/]*\.json|(?:vite|vitest)[^/]*\.config\.[cm]?[jt]s)$/;
const QUOTED = /["'`](\.\.?\/[^"'`\n]*)["'`]/g;
const PACKAGE = new RegExp(`^(?:${names})(?:/|$)`);

export function findViolations(file, text) {
  if (!CODE.test(file) || AGPL.some((c) => inside(file, c.dir))) return [];
  const code = text.replace(/^\s*(?:\/\/|\/\*|\*).*$/gm, "");
  const specs = [...code.matchAll(IMPORT), ...(CONFIG.test(file) ? code.matchAll(QUOTED) : [])].map((m) => m[1]);
  const found = [...new Set(specs)].filter((spec) => {
    if (PACKAGE.test(spec)) return true;
    if (!spec.startsWith(".")) return false;
    const target = posix.join(posix.dirname(file), spec);
    return AGPL.some((c) => inside(target, c.dir));
  });
  if (posix.basename(file) === "package.json") {
    const manifest = JSON.parse(text);
    for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      for (const name of Object.keys(manifest[field] ?? {})) if (PACKAGE.test(name)) found.push(name);
    }
  }
  return found;
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter((f) => f && existsSync(join(root, f)) && CODE.test(f));
  const problems = files.flatMap((f) => findViolations(f, readFileSync(join(root, f), "utf8")).map((spec) => `${f} imports ${spec}`));
  if (problems.length) {
    console.error(`Apache-2.0 code must not import AGPL-3.0 code (LICENSING.md):\n${problems.map((p) => `  ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log("licence boundary check passed");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
