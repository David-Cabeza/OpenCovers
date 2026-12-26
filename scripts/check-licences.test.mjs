// Tests for scripts/check-licences.mjs. Run with `pnpm test:scripts`.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findCopies, findMissing, findOldClaims, findViolations, findWrongLicence } from "./check-licences.mjs";

// The fixtures are assembled so the check does not read this file's own strings as imports.
const up = "..";
const api = ["@opencovers", "api"].join("/");
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("an Apache file that imports FSL code by path is reported", () => {
  const spec = `${up}/${up}/api/src/lib/x`;
  assert.deepEqual(findViolations("apps/widget/test/a.test.ts", `import {\n  a,\n} from "${spec}";`), [spec]);
  assert.deepEqual(findViolations("apps/mcp/src/a.ts", `const x = await import('${spec}');`), [spec]);
  assert.deepEqual(findViolations("apps/widget/src/a.css", `@import "${up}/${up}/web/src/index.css";`), [`${up}/${up}/web/src/index.css`]);
  assert.deepEqual(findViolations("apps/widget/tsconfig.json", `{ "extends": "${up}/api/tsconfig.json" }`), [`${up}/api/tsconfig.json`]);
  assert.deepEqual(findViolations("apps/widget/vite.config.ts", `alias: { "@api": "${up}/api/src" }`), [`${up}/api/src`]);
});

test("an Apache file that imports or depends on an FSL package is reported", () => {
  assert.deepEqual(findViolations("apps/mcp/src/a.ts", `import type { A } from "${api}/types";`), [`${api}/types`]);
  assert.deepEqual(findViolations("apps/mcp/package.json", JSON.stringify({ dependencies: { [api]: "workspace:*" } })), [api]);
});

test("FSL code may import anything, and Apache code may import Apache code", () => {
  assert.deepEqual(findViolations("apps/api/test/a.test.ts", `import a from "${up}/${up}/widget/src/pow";`), []);
  assert.deepEqual(findViolations("apps/web/src/a.ts", `import a from "${api}";`), []);
  assert.deepEqual(findViolations("apps/mcp/src/a.ts", `import a from "./b";`), []);
});

test("naming an FSL package or path without importing it is not reported", () => {
  assert.deepEqual(findViolations("scripts/a.mjs", `spawn("pnpm", ["--filter", "${api}"]); new URL("${up}/apps/api/migrations", import.meta.url);`), []);
  assert.deepEqual(findViolations("apps/widget/src/a.ts", `// see "${up}/${up}/api/src/a"`), []);
});

const lines = (n) => Array.from({ length: n }, (_, i) => `  const value${i} = compute(${i});`);
const pair = (apacheFile, apacheLines) => [
  { file: "apps/api/src/a.ts", text: ["export function a() {", ...lines(8), "}"].join("\n") },
  { file: apacheFile, text: apacheLines.join("\n") },
];

test("eight lines of FSL code in an Apache file are a copy, whatever their indentation and the comments between them", () => {
  const copied = lines(8).flatMap((line) => [`    ${line}`, "", "    // a comment"]);
  assert.deepEqual(findCopies(pair("apps/widget/src/b.ts", ["let x;", ...copied])), ["apps/widget/src/b.ts:2 has the same code as apps/api/src/a.ts:2"]);
  assert.equal(findCopies(pair("scripts/b.mjs", copied)).length, 1);
});

test("a shorter run, or the same code on the FSL side, is not a copy", () => {
  assert.deepEqual(findCopies(pair("apps/widget/src/b.ts", lines(7))), []);
  assert.deepEqual(findCopies(pair("apps/web/src/b.ts", lines(8))), []);
});

test("a folder that declares another licence is reported", () => {
  const manifest = (license) => JSON.stringify({ license });
  assert.equal(findWrongLicence("apps/api/package.json", manifest("AGPL-3.0-only")).length, 1);
  assert.equal(findWrongLicence("apps/web/package.json", manifest("Apache-2.0")).length, 1);
  assert.equal(findWrongLicence("apps/widget/package.json", manifest("FSL-1.1-ALv2")).length, 1);
  assert.equal(findWrongLicence("apps/new/package.json", manifest(undefined)).length, 1);
  assert.deepEqual(findWrongLicence("apps/api/package.json", manifest("FSL-1.1-ALv2")), []);
  assert.equal(findWrongLicence("apps/api/Dockerfile", "FROM node:22-slim\n").length, 1);
  assert.equal(findWrongLicence("apps/api/Dockerfile", 'LABEL org.opencontainers.image.licenses="AGPL-3.0-only AND Apache-2.0"\n').length, 1);
});

test("an image needs exactly its own label, and the root package points at LICENSING.md", () => {
  const image = (label) => `FROM node:22-slim\nLABEL org.opencontainers.image.licenses="${label}"\n`;
  for (const file of ["apps/api/Dockerfile", "apps/web/Dockerfile"]) {
    assert.deepEqual(findWrongLicence(file, image("FSL-1.1-ALv2 AND Apache-2.0")), []);
    assert.equal(findWrongLicence(file, image("FSL-1.1-ALv2")).length, 1);
    assert.equal(findWrongLicence(file, image("FSL-1.1-ALv2 AND Apache-2.0 AND GPL-3.0-only")).length, 1);
  }
  assert.deepEqual(findWrongLicence("package.json", JSON.stringify({ license: "SEE LICENSE IN LICENSING.md" })), []);
  assert.equal(findWrongLicence("package.json", JSON.stringify({ license: "Apache-2.0" })).length, 1);
});

test("a licence text or a notice that is not in the repository is reported", () => {
  const all = ["LICENSE", "LICENSE-APACHE", "NOTICE", "apps/api/LICENSE", "apps/web/LICENSE", "apps/web/NOTICE", "apps/widget/LICENSE", "apps/mcp/LICENSE", "docs/contract/LICENSE"];
  assert.deepEqual(findMissing(all), []);
  for (const file of all) assert.deepEqual(findMissing(all.filter((f) => f !== file)), [`${file} is missing`]);
});

test("a NOTICE that is empty or has lost one of its notices is reported", () => {
  for (const file of ["NOTICE", "apps/web/NOTICE"]) {
    const notice = read(file);
    assert.deepEqual(findWrongLicence(file, notice), []);
    assert.equal(findWrongLicence(file, "").length, 4);
    assert.equal(findWrongLicence(file, notice.replace(/^- Commit 7cbad69.*$/m, "")).length, 1);
    assert.equal(findWrongLicence(file, notice.slice(0, notice.indexOf("The components in"))).length, 2);
  }
});

test("a licence text with one word changed is reported, and a new copyright year is not", () => {
  const fsl = read("LICENSE");
  const apache = read("LICENSE-APACHE");
  assert.deepEqual(findWrongLicence("apps/api/LICENSE", fsl.replace(/Copyright \d{4}/, "Copyright 2030")), []);
  assert.equal(findWrongLicence("apps/api/LICENSE", fsl.replace("second anniversary", "fourth anniversary")).length, 1);
  assert.equal(findWrongLicence("LICENSE", apache).length, 1);
  assert.equal(findWrongLicence("apps/widget/LICENSE", fsl).length, 1);
  assert.deepEqual(findWrongLicence("apps/widget/LICENSE", apache), []);
});

test("a live text that says AGPL or open source is reported with its line", () => {
  assert.deepEqual(findOldClaims("apps/api/src/a.ts", "x\n// AGPL-3.0-only"), ['apps/api/src/a.ts:2 says "AGPL"']);
  assert.deepEqual(findOldClaims("README.md", "An open-source engine"), ['README.md:1 says "open-source"']);
  assert.deepEqual(findOldClaims("apps/site/a.html", "<p>\n es de código\n abierto"), ['apps/site/a.html:2 says "código abierto"']);
  assert.equal(findOldClaims("apps/site/a.tsx", "El código es abierto y gratis").length, 1);
  assert.deepEqual(findOldClaims("apps/site/a.ts", "que un motor abierto no debería"), ['apps/site/a.ts:1 says "motor abierto"']);
  assert.deepEqual(findOldClaims("README.md", "#OpenSource"), ['README.md:1 says "OpenSource"']);
});

test("history and the sentences that stay true about the AGPL are not reported", () => {
  assert.deepEqual(findOldClaims("CHANGELOG.md", "now AGPL-3.0-only"), []);
  assert.deepEqual(findOldClaims("README.md", "and what we published under AGPL-3.0 stays under\nAGPL-3.0."), []);
  assert.deepEqual(findOldClaims("README.md", "what we published under AGPL-3.0 stays under AGPL-3.0. The API is AGPL-3.0."), ['README.md:1 says "AGPL"']);
});
