#!/usr/bin/env node
// One source of status: apps/site/status.json. The Spanish roadmap table reads it
// directly; this script writes the English block of /en/ and llms.txt from it.
//   node apps/site/scripts/status.mjs          check: fail if a block is out of date
//   node apps/site/scripts/status.mjs --write  rewrite the blocks
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = resolve(site, "../..");
const status = JSON.parse(readFileSync(resolve(site, "status.json"), "utf8"));
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const [y, m, d] = status.updatedAt.split("-").map(Number);
const longDate = `${d} ${MONTHS[m - 1]} ${y}`;

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const parts = (a) => [["Works today", a.works], ["In testing", a.preview], ["Not built", a.missing]].filter(([, v]) => v);

const asText = () =>
  `Status by area, checked against the repository on ${longDate}:\n` +
  status.areas
    .map(({ en }) => `- ${en.area}. ${parts(en).map(([k, v]) => `${k}: ${v}`).join(" ")}`)
    .join("\n");

const asHtml = () =>
  `<h2>Status by area</h2>\n      <p class="muted">Checked against the repository on ${longDate}. The same data feeds the Spanish roadmap and llms.txt.</p>\n      <ul>\n` +
  status.areas
    .map(({ en }) => `        <li><b>${esc(en.area)}.</b> ${parts(en).map(([k, v]) => `${k}: ${esc(v)}`).join(" ")}</li>`)
    .join("\n") +
  "\n      </ul>";

const targets = [
  { file: "apps/site/public/llms.txt", start: "<!-- status:start -->", end: "<!-- status:end -->", body: asText },
  { file: "apps/site/public/en/index.html", start: "<!-- status:start -->", end: "<!-- status:end -->", body: asHtml },
];

const write = process.argv.includes("--write");
const stale = [];
for (const t of targets) {
  const path = resolve(root, t.file);
  const text = readFileSync(path, "utf8");
  const a = text.indexOf(t.start);
  const b = text.indexOf(t.end);
  if (a < 0 || b < a) {
    stale.push(`${t.file}: markers ${t.start} … ${t.end} not found`);
    continue;
  }
  const next = text.slice(0, a + t.start.length) + "\n" + t.body() + "\n" + text.slice(b);
  if (next === text) continue;
  if (write) writeFileSync(path, next);
  else stale.push(`${t.file}: status block differs from apps/site/status.json (run: node apps/site/scripts/status.mjs --write)`);
}

// The contract version the site names must be the one the contract declares.
const contract = readFileSync(resolve(root, "docs/contract/openapi.yaml"), "utf8").match(/^\s*version:\s*([\d.]+)/m)?.[1];
for (const file of ["apps/site/public/llms.txt", "apps/site/public/en/index.html"]) {
  for (const v of readFileSync(resolve(root, file), "utf8").matchAll(/contract (\d+\.\d+\.\d+)/g)) {
    if (v[1] !== contract) stale.push(`${file}: names contract ${v[1]}, docs/contract/openapi.yaml declares ${contract}`);
  }
}

if (stale.length) {
  console.error("check-status failed:\n" + stale.map((s) => "  " + s).join("\n"));
  process.exit(1);
}
console.log(`check-status ok: ${status.areas.length} areas, contract ${contract}${write ? " (written)" : ""}`);
