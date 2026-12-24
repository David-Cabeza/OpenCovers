#!/usr/bin/env node
// Fails when the repository holds two names that a case-insensitive disk (macOS, Windows) takes for one.
// That is two files or folders that differ only in case, and also two modules that do once the extension is
// dropped: `import "./Roadmap"` tries roadmap.ts before Roadmap.tsx, so on such a disk it loads the wrong file.
// It reads the git index, not the disk, which cannot hold both files of a clash. Plain Node, no dependencies.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const MODULE_EXTENSION = /\.([cm]?[jt]s|[jt]sx|json)$/i;

/** Returns one group of clashing paths per problem (empty when fine). `files` are the repository's file paths. */
export function caseClashes(files) {
  const names = new Map();
  const add = (name, path) => {
    const key = name.toLowerCase();
    const spellings = names.get(key) ?? new Map();
    names.set(key, spellings.set(name, path));
  };
  for (const file of files) {
    const parts = file.split("/");
    for (let depth = 1; depth <= parts.length; depth++) {
      const path = parts.slice(0, depth).join("/");
      add(path, depth < parts.length ? `${path}/` : path);
    }
    if (MODULE_EXTENSION.test(file)) add(file.replace(MODULE_EXTENSION, ""), file);
  }
  const groups = [...names.values()].filter((s) => s.size > 1).map((s) => [...s.values()].sort());
  // A clash between two folders repeats for everything under them: report the folders only.
  const folders = groups.flat().filter((p) => p.endsWith("/"));
  return groups.filter((group) => !group.every((p) => folders.some((f) => p !== f && p.startsWith(f))));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter(Boolean);
  const clashes = caseClashes(files);
  if (clashes.length) {
    console.error("check-case-paths: these names differ only in case; rename one of each pair:");
    console.error(clashes.map((group) => `  ${group.join("  <->  ")}`).join("\n"));
    process.exit(1);
  }
  console.log(`check-case-paths: ok (${files.length} files)`);
}
