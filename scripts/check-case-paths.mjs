#!/usr/bin/env node
// Fails when the repository holds two names that a case-insensitive disk (macOS, Windows) takes for one.
// That is two files or folders that differ only in case, and also two modules that do once the extension is
// dropped: `import "./Roadmap"` tries roadmap.ts before Roadmap.tsx, so on such a disk it loads the wrong file.
// It reads the git index, not the disk, which cannot hold both files of a clash. Plain Node, no dependencies.
import { execFileSync } from "node:child_process";

const MODULE_EXTENSION = /\.([cm]?[jt]s|[jt]sx|json)$/i;

// Lower case alone keeps apart names that the macOS disk joins: σ and ς, ß and ss, ſ and s, ﬁ and fi.
const fold = (name) => name.toLowerCase().toUpperCase().toLowerCase();

function caseClashes(files) {
  const names = new Map();
  const add = (name, path) => {
    const key = fold(name);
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

// `:/` with --full-name lists the whole repository from any folder inside it.
const files = execFileSync("git", ["ls-files", "-z", "--full-name", ":/"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  .split("\0")
  .filter(Boolean);
if (!files.length) {
  console.error("check-case-paths: git lists no files, so nothing was checked");
  process.exit(1);
}
const clashes = caseClashes(files);
if (clashes.length) {
  console.error("check-case-paths: these names differ only in case; rename one of each pair:");
  console.error(clashes.map((group) => `  ${group.join("  <->  ")}`).join("\n"));
  process.exit(1);
}
console.log(`check-case-paths: ok (${files.length} files)`);
