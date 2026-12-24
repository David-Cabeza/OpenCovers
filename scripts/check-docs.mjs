#!/usr/bin/env node
// Derives the counts that docs restate by hand (conformance status, MCP tools,
// widget languages) from their sources, and fails when a guarded file states
// another number next to its keyword. Plain Node, no dependencies.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(resolve(root, p), "utf8");

// Every PASS case must name at least one test file, and each named file must exist.
// A reference is a path (`apps/api/test/x.test.ts`) or a bare file name (`x.test.ts`),
// which must match a test file somewhere in the repo.
const TEST_REF = /[\w./@-]+\.(?:test|spec)\.(?:ts|tsx|mjs|js)\b/g;
export function checkConformanceTests(statusText, { fileExists, hasBaseName }) {
  const problems = [];
  for (const line of statusText.split("\n")) {
    const m = line.match(/^\| (C\d+[a-z]?) [^|]*\| \*\*PASS\*\*/);
    if (!m) continue;
    const refs = [...new Set(line.match(TEST_REF) ?? [])];
    if (!refs.length) problems.push(`${m[1]} is PASS but names no test file`);
    for (const ref of refs) {
      if (!(ref.includes("/") ? fileExists(ref) : hasBaseName(ref))) problems.push(`${m[1]} names ${ref}, which does not exist`);
    }
  }
  return problems;
}

function testBaseNames() {
  const names = new Set();
  const walk = (dir) => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (!["node_modules", "dist", ".git", ".claude"].includes(e.name)) walk(`${dir}/${e.name}`);
      } else if (/\.(?:test|spec)\.[a-z]+$/.test(e.name)) names.add(e.name);
    }
  };
  for (const d of ["apps", "packages", "scripts"]) if (existsSync(join(root, d))) walk(d);
  return names;
}

// Branches written in parallel have claimed the same number more than once.
export function duplicates(ids) {
  return [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
}

// ---- Sources ----
const status = read("docs/contract/conformance-status.md");
const count = { PASS: 0, PARTIAL: 0, GAP: 0, BLOCKED: 0 };
for (const m of status.matchAll(/^\| C\d+[a-z]? [^|]*\| \*\*([A-Z]+)\*\*/gm)) {
  if (m[1] in count) count[m[1]]++;
}
const cases = Object.values(count).reduce((a, b) => a + b, 0);

const mcpSrc = read("apps/mcp/src/index.ts");
const tools = (mcpSrc.match(/\.registerTool\(/g) ?? []).length;

const locSrc = read("apps/api/src/lib/online-booking.ts");
const locMatch = locSrc.match(/export const LOCALES = \[([^\]]*)\]/);
if (!locMatch) throw new Error("check-docs: LOCALES array not found in apps/api/src/lib/online-booking.ts");
const locales = (locMatch[1].match(/"[a-z-]+"/gi) ?? []).length;

const errors = [];
if (!cases || !tools || !locales) {
  errors.push(`sources gave a zero count (cases ${cases}, tools ${tools}, locales ${locales}); the source format changed, update scripts/check-docs.mjs`);
}
{
  const names = testBaseNames();
  for (const p of checkConformanceTests(status, { fileExists: (f) => existsSync(resolve(root, f)), hasBaseName: (n) => names.has(n) })) {
    errors.push(`docs/contract/conformance-status.md: ${p}`);
  }
}
// The MCP catalog table must agree with the registered tools.
{
  const mcpDoc = read("docs/contract/mcp.md");
  const table = mcpDoc.split(/^## /m)[0];
  const rows = (table.match(/^\| `[A-Za-z_.]+` \|/gm) ?? []).length;
  if (rows !== tools) errors.push(`docs/contract/mcp.md: catalog table lists ${rows} tools, apps/mcp/src/index.ts registers ${tools}`);
}

// ---- Number words (en, es) ----
const WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7,
  ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12,
};
const NUM = `(\\d+|${Object.keys(WORDS).join("|")})`;
const DIGITS = "(\\d+)";
const toNum = (s) => (/^\d+$/.test(s) ? Number(s) : WORDS[s.toLowerCase()]);

// Each rule: a regex whose capture groups are numbers, and the expected values.
const rules = [
  { name: "MCP tools", re: new RegExp(`\\b${DIGITS}[ -](?:tools?|herramientas)\\b`, "gi"), expect: [tools], source: "apps/mcp/src/index.ts" },
  { name: "languages", re: new RegExp(`\\b${NUM} (?:languages|idiomas)\\b`, "gi"), expect: [locales], source: "LOCALES in apps/api/src/lib/online-booking.ts" },
  { name: "conformance total", re: /\b(\d+) conformance cases\b/gi, expect: [cases], source: "conformance-status.md" },
  { name: "pass and partial", re: /\b(\d+) conformance cases, (\d+) pass and (\d+) are partial/gi, expect: [cases, count.PASS, count.PARTIAL], source: "conformance-status.md" },
  { name: "pass and partial", re: /\bof the (\d+) conformance cases, (\d+) pass, (\d+) are partial/gi, expect: [cases, count.PASS, count.PARTIAL], source: "conformance-status.md" },
  { name: "pass and partial", re: /\b(\d+) of the (\d+) conformance cases pass and (\d+) are partial/gi, expect: [count.PASS, cases, count.PARTIAL], source: "conformance-status.md" },
  { name: "pass and partial", re: /\b(\d+) de los (\d+) casos de conformidad pasan y (\d+) están a medias/gi, expect: [count.PASS, cases, count.PARTIAL], source: "conformance-status.md" },
];

// The facts the site shows as numbers (apps/site/status.json) come from the same sources.
{
  const f = JSON.parse(read("apps/site/status.json")).facts;
  const want = { conformancePass: count.PASS, conformanceTotal: cases, conformancePartial: count.PARTIAL, mcpTools: tools };
  for (const [k, v] of Object.entries(want)) {
    if (f?.[k] !== v) errors.push(`apps/site/status.json: facts.${k} is ${f?.[k]}, the sources give ${v}`);
  }
}

const files = [
  "README.md",
  "apps/site/public/llms.txt",
  "apps/site/public/en/index.html",
  "docs/contract/mcp.md",
  "ROADMAP.md",
  "apps/site/src/roadmap-data.ts",
  "apps/site/status.json",
  "apps/site/PRODUCT.md",
  "apps/site/src/faqs.json",
  "apps/mcp/README.md",
  "CLAUDE.md",
];

let checked = 0;
for (const file of files) {
  const lines = read(file).split("\n");
  lines.forEach((line, i) => {
    for (const rule of rules) {
      for (const m of line.matchAll(rule.re)) {
        const got = m.slice(1).map(toNum);
        checked++;
        if (got.some((g, k) => g !== rule.expect[k])) {
          errors.push(`${file}:${i + 1}: "${m[0]}" states ${got.join("/")} for ${rule.name}, ${rule.source} gives ${rule.expect.join("/")}`);
        }
      }
    }
  });
}

// ADR rule: an ADR whose Status is Accepted must not still say nothing is built.
for (const name of readdirSync(join(root, "docs/adr")).filter((f) => f.endsWith(".md") && f !== "TEMPLATE.md")) {
  const file = `docs/adr/${name}`;
  const lines = read(file).split("\n");
  const status = lines.find((l) => l.startsWith("- Status:"));
  if (!status || status.slice(9).trim().split(/\s+/)[0].replace(/[^A-Za-z]/g, "") !== "Accepted") continue;
  lines.forEach((line, i) => {
    checked++;
    if (line.includes("Nothing in this record is built")) {
      errors.push(`${file}:${i + 1}: Status is Accepted but the text says "Nothing in this record is built"; replace it with what was built`);
    }
  });
}

// One number per ADR, requirement and conformance case.
{
  const captures = (file, re) => [...read(file).matchAll(re)].map((m) => m[1]);
  const numbered = [
    ["docs/adr", "ADR number", readdirSync(join(root, "docs/adr")).flatMap((f) => f.match(/^(\d{4})-/)?.[1] ?? [])],
    ["docs/contract/conformance-status.md", "case row", captures("docs/contract/conformance-status.md", /^\| (C\d+[a-z]?) /gm)],
    ["docs/contract/conformance.md", "case heading", captures("docs/contract/conformance.md", /^#{2,4} (C\d+[a-z]?)\b/gm)],
    ["docs/requirements.md", "requirement id", captures("docs/requirements.md", /^(?:\| |#{2,4} |- \*\*)(REQ-[A-Z]+\d+[a-z]?)\b/gm)],
  ];
  for (const [file, what, ids] of numbered) {
    checked++;
    if (!ids.length) errors.push(`${file}: found no ${what}; the format changed, update scripts/check-docs.mjs`);
    for (const id of duplicates(ids)) errors.push(`${file}: ${what} ${id} is used more than once`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (errors.length) {
    console.error("check-docs failed:\n" + errors.map((e) => "  " + e).join("\n"));
    process.exit(1);
  }
  console.log(`check-docs ok: ${checked} statements match (${cases} cases: ${count.PASS} pass, ${count.PARTIAL} partial, ${count.GAP} gap; ${tools} tools; ${locales} languages)`);
}
