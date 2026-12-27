#!/usr/bin/env node
// Moves the entries of `changes/` to the top of "Unreleased" in CHANGELOG.md (changes/README.md). Plain Node, no dependencies.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function readNotes(root) {
  const dir = join(root, "changes");
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.name !== "README.md" && e.name !== ".DS_Store")
    .map((e) => {
      const file = `changes/${e.name}`;
      const isNote = e.isFile() && e.name.endsWith(".md");
      return { file, lines: isNote ? readFileSync(join(root, file), "utf8").trimEnd().split(/\r?\n/) : null };
    });
}

function noteProblems(root, { file, lines }) {
  if (!lines) return [`${file} is not a .md file, so its entry would be left out`];
  const found = lines.flatMap((line, i) => {
    const ok = i === 0 ? /^- \S/.test(line) : /^(?:- | {2})\s*\S/.test(line);
    return ok ? [] : [`${file}:${i + 1} must start with "- ", or with two spaces when it continues an entry`];
  });
  // The text moves to CHANGELOG.md, so a link is read from the root.
  for (const [, link] of lines.join("\n").replace(/`[^`\n]*`/g, "").matchAll(/\]\(([^)\s]+)/g)) {
    const path = link.split("#")[0];
    if (/^[a-z]+:/i.test(link) || !path) continue;
    if (path.startsWith("/") || !existsSync(resolve(root, path))) found.push(`${file} links to ${link}, which is not a path from the root`);
  }
  return found;
}

export function problems(root) {
  return readNotes(root).flatMap((note) => noteProblems(root, note));
}

function newestFirst(root, notes) {
  const added = execFileSync(
    "git",
    ["-c", "core.quotePath=false", "log", "--first-parent", "--diff-merges=first-parent", "--diff-filter=A", "--no-renames", "--name-only", "--format=", "--", "changes"],
    { cwd: root, encoding: "utf8" },
  ).split("\n");
  // A file that is not committed yet is not in the log: -1 puts it first.
  return [...notes].sort((a, b) => added.indexOf(a.file) - added.indexOf(b.file) || (a.file < b.file ? -1 : 1));
}

export function addToUnreleased(changelog, entries) {
  const lines = changelog.split("\n");
  const heading = lines.indexOf("## Unreleased");
  if (heading === -1) throw new Error('CHANGELOG.md has no "## Unreleased" heading');
  const next = lines.findIndex((line, i) => i > heading && line.startsWith("## "));
  const end = next === -1 ? lines.length : next;
  const first = lines.findIndex((line, i) => i > heading && i < end && line.startsWith("- "));
  if (first !== -1) lines.splice(first, 0, ...entries);
  else {
    let last = end - 1;
    while (!lines[last].trim()) last--;
    lines.splice(last + 1, 0, "", ...entries);
  }
  return lines.join("\n");
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const found = problems(root);
  if (found.length) {
    console.error(`nothing was changed:\n${found.map((p) => `  ${p}`).join("\n")}`);
    process.exit(1);
  }
  const notes = newestFirst(root, readNotes(root));
  if (!notes.length) return console.log("changes/ holds no entry");
  const path = join(root, "CHANGELOG.md");
  writeFileSync(path, addToUnreleased(readFileSync(path, "utf8"), notes.flatMap((note) => note.lines)));
  for (const { file } of notes) unlinkSync(join(root, file));
  console.log(`CHANGELOG.md has the entries of ${notes.map((note) => note.file).join(", ")}`);
}

// The real path: started through a symlink, the plain comparison would end with success and do nothing.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
