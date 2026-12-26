#!/usr/bin/env node
// Keeps the licence boundary of LICENSING.md (ADR-0062). Plain Node, no dependencies.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Everything outside these folders is Apache-2.0, so a new folder is checked without being listed.
const FSL = [
  { dir: "apps/api", name: "@opencovers/api" },
  { dir: "apps/web", name: "@opencovers/web" },
];
const FSL_ID = "FSL-1.1-ALv2";
const APACHE_ID = "Apache-2.0";
// Both images carry Apache-2.0 files too: the widget in one, Caddy and a contribution in the other.
const IMAGE_ID = `${FSL_ID} AND ${APACHE_ID}`;
const ROOT_ID = "SEE LICENSE IN LICENSING.md";

// SHA-256 of the texts as their authors publish them. In the FSL only the copyright line is filled in.
const FSL_TEXT = "36b6082235c0a2105174927fc57cc6ae9c41f45a08af2bdcaee18a8dace56177";
const APACHE_TEXT = "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30";

const CODE = /\.(?:[cm]?[jt]sx?|json|css|html)$/;
const inside = (path, dir) => path === dir || path.startsWith(`${dir}/`);
const isFsl = (path) => FSL.some((c) => inside(path, c.dir));
const names = FSL.map((c) => c.name).join("|");
// What follows from, import, require, vi.mock or a CSS directive. Reading a file by its path is not an import.
const IMPORT = /(?:\bfrom|\bimport|\brequire|\bvi\.mock|@source|@reference|\burl)\s*\(?\s*["'`]([^"'`\n]+)["'`]/g;
// In a build configuration any relative path can point the build at a folder: aliases, extends, include.
const CONFIG = /(?:^|\/)(?:tsconfig[^/]*\.json|(?:vite|vitest)[^/]*\.config\.[cm]?[jt]s)$/;
const QUOTED = /["'`](\.\.?\/[^"'`\n]*)["'`]/g;
const PACKAGE = new RegExp(`^(?:${names})(?:/|$)`);

/** The specifiers with which an Apache-2.0 file imports FSL code. */
export function findViolations(file, text) {
  if (!CODE.test(file) || isFsl(file)) return [];
  const code = text.replace(/^\s*(?:\/\/|\/\*|\*).*$/gm, "");
  const specs = [...code.matchAll(IMPORT), ...(CONFIG.test(file) ? code.matchAll(QUOTED) : [])].map((m) => m[1]);
  const found = [...new Set(specs)].filter((spec) => {
    if (PACKAGE.test(spec)) return true;
    if (!spec.startsWith(".")) return false;
    return isFsl(posix.join(posix.dirname(file), spec));
  });
  if (posix.basename(file) === "package.json") {
    const manifest = JSON.parse(text);
    for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      for (const name of Object.keys(manifest[field] ?? {})) if (PACKAGE.test(name)) found.push(name);
    }
  }
  return found;
}

const COPYABLE = /\.(?:[cm]?[jt]sx?|css|html|sql|sh|grit)$/;
const COPY_LINES = 8;
// Pairs that share lines and are not FSL code copied into an Apache-2.0 file.
const SHARED = new Map([
  ["apps/widget/src/pow.ts apps/web/src/lib/demo-pow.ts", "the staff app copies the widget"],
  ["apps/widget/src/theme.ts apps/web/src/components/setup/online-booking-card.test.tsx", "the test repeats the widget's names"],
  ["apps/site/public/fonts/fonts.css apps/web/public/fonts/fonts.css", "both declare the same third-party fonts"],
]);

function runsOfLines(text) {
  const lines = text
    .split("\n")
    .map((line, i) => ({ at: i + 1, code: line.replace(/\s+/g, "") }))
    .filter(({ code }) => code.length > 3 && !/^(?:import\b|\/\/|\/\*|\*|#|--)/.test(code));
  return lines.slice(0, Math.max(0, lines.length - COPY_LINES + 1)).map(({ at }, i) => ({
    at,
    run: lines.slice(i, i + COPY_LINES).map(({ code }) => code).join("\n"),
  }));
}

/** Pairs of files in which an Apache-2.0 file and an FSL one have the same COPY_LINES lines of code in a row. */
export function findCopies(files) {
  const code = files.filter(({ file }) => COPYABLE.test(file));
  const origin = new Map();
  for (const { file, text } of code.filter((f) => isFsl(f.file))) {
    for (const { at, run } of runsOfLines(text)) origin.set(run, [...(origin.get(run) ?? []), { file, at }]);
  }
  const found = new Map();
  for (const { file, text } of code.filter((f) => !isFsl(f.file))) {
    for (const { at, run } of runsOfLines(text)) {
      for (const from of origin.get(run) ?? []) {
        const pair = `${file} ${from.file}`;
        if (!SHARED.has(pair) && !found.has(pair)) found.set(pair, `${file}:${at} has the same code as ${from.file}:${from.at}`);
      }
    }
  }
  return [...found.values()];
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

const NOTICES = ["NOTICE", "apps/web/NOTICE"];
const REQUIRED = [
  "LICENSE",
  "LICENSE-APACHE",
  "apps/api/LICENSE",
  "apps/web/LICENSE",
  "apps/widget/LICENSE",
  "apps/mcp/LICENSE",
  "docs/contract/LICENSE",
  ...NOTICES,
];
// The contribution under Apache-2.0 and the MIT notice of shadcn/ui, which ask for their notice to be kept.
const NOTICE_LINES = [
  "Commit 7cbad69",
  "under the Apache License, Version 2.0",
  "Copyright (c) 2023 shadcn",
  "The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.",
];

/** Licence texts and notices that are not in the repository. */
export function findMissing(paths) {
  const present = new Set(paths);
  return REQUIRED.filter((file) => !present.has(file)).map((file) => `${file} is missing`);
}

/** Licence texts, notices, `license` fields and image labels that do not say what their folder needs. */
export function findWrongLicence(file, text) {
  const name = posix.basename(file);
  const fsl = isFsl(file) || file === "LICENSE";
  const id = fsl ? FSL_ID : APACHE_ID;
  if (name === "LICENSE" || name === "LICENSE-APACHE") {
    const official = fsl ? sha256(text.replace(/^Copyright \d{4} .+$/m, "Copyright ${year} ${licensor name}")) === FSL_TEXT : sha256(text) === APACHE_TEXT;
    return official ? [] : [`${file} is not the text of ${id}`];
  }
  if (NOTICES.includes(file)) {
    const flat = text.replace(/\s+/g, " ");
    return NOTICE_LINES.filter((line) => !flat.includes(line)).map((line) => `${file} has lost "${line}"`);
  }
  if (name === "package.json") {
    const { license } = JSON.parse(text);
    const own = file === "package.json" ? ROOT_ID : id;
    return license === own ? [] : [`${file} says "license": ${JSON.stringify(license)}, and it should be ${own}`];
  }
  if (name === "Dockerfile" && fsl) {
    const label = text.match(/^LABEL org\.opencontainers\.image\.licenses="([^"]*)"$/m)?.[1];
    return label === IMAGE_ID ? [] : [`${file} needs the label org.opencontainers.image.licenses="${IMAGE_ID}"`];
  }
  return [];
}

const CLAIM = /open(?:-|\s)*source|open\s+code|(?:c[óo]digo|motor)\s+(?:es\s+)?abierto|software\s+libre|free\s+software|\bAGPL|\bAffero\b/gi;
// Records of what was decided or published before. They are not rewritten.
const HISTORY = [
  /^CHANGELOG\.md$/,
  /^docs\/decisions\/2026-11-08-publication\.md$/,
  /^docs\/adr\/(?:0001|0020|0053)-/,
  // The decision itself, which explains what it replaces.
  /^docs\/adr\/0062-/,
  // Drafts nobody can sign yet. Their "open source commitment" waits for the lawyer.
  /^docs\/legal\/cla-/,
  /^scripts\/check-licences(?:\.test)?\.mjs$/,
];
// Sentences that name the AGPL and stay true.
const TRUE_SENTENCES = [
  "what we published under AGPL-3.0 stays under AGPL-3.0",
  "lo que se publicó con AGPL-3.0 sigue con AGPL-3.0",
  "- **AGPL-3.0-only.** `apps/api` and `apps/web` in the commits of `main` after `f1130db`",
  "published while apps/web was under AGPL-3.0-only keep that licence",
  "GPL, AGPL and LGPL need an ADR",
  "GPL-family and AGPL licenses are left out",
].map((sentence) => new RegExp(sentence.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+"), "g"));

/** Lines that call the project open source, or say that something in it is under the AGPL today. */
export function findOldClaims(file, text) {
  if (HISTORY.some((re) => re.test(file))) return [];
  // A sentence can break at any space, and what is removed keeps its line breaks, so the line numbers stay right.
  const live = TRUE_SENTENCES.reduce((rest, re) => rest.replace(re, (s) => s.replace(/[^\n]/g, " ")), text);
  return [...live.matchAll(CLAIM)].map((m) => `${file}:${live.slice(0, m.index).split("\n").length} says "${m[0].replace(/\s+/g, " ")}"`);
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter((f) => f && f !== "pnpm-lock.yaml" && existsSync(join(root, f)))
    .map((file) => ({ file, bytes: readFileSync(join(root, file)) }))
    .filter(({ bytes }) => !bytes.subarray(0, 8000).includes(0))
    .map(({ file, bytes }) => ({ file, text: bytes.toString("utf8") }));
  const checks = [
    ["Apache-2.0 code must not import FSL code", files.flatMap(({ file, text }) => findViolations(file, text).map((spec) => `${file} imports ${spec}`))],
    ["Apache-2.0 code must not copy FSL code", findCopies(files)],
    ["The licence texts and the notices are in the repository", findMissing(files.map(({ file }) => file))],
    ["Each folder says its own licence", files.flatMap(({ file, text }) => findWrongLicence(file, text))],
    ["The project is not open source and nothing in it is under the AGPL today", files.flatMap(({ file, text }) => findOldClaims(file, text))],
  ];
  const failed = checks.filter(([, problems]) => problems.length);
  for (const [rule, problems] of failed) console.error(`${rule} (LICENSING.md):\n${problems.map((p) => `  ${p}`).join("\n")}`);
  if (failed.length) process.exit(1);
  console.log("licence checks passed");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
