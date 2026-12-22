// Tests for scripts/check-licences.mjs. Run with `pnpm test:scripts`.
import test from "node:test";
import assert from "node:assert/strict";
import { findViolations } from "./check-licences.mjs";

// The fixtures are assembled so the check does not read this file's own strings as imports.
const up = "..";
const api = ["@opencovers", "api"].join("/");

test("an Apache file that imports AGPL code by path is reported", () => {
  const spec = `${up}/${up}/api/src/lib/x`;
  assert.deepEqual(findViolations("apps/widget/test/a.test.ts", `import {\n  a,\n} from "${spec}";`), [spec]);
  assert.deepEqual(findViolations("apps/mcp/src/a.ts", `const x = await import('${spec}');`), [spec]);
  assert.deepEqual(findViolations("apps/widget/src/a.css", `@import "${up}/${up}/web/src/index.css";`), [`${up}/${up}/web/src/index.css`]);
  assert.deepEqual(findViolations("apps/widget/tsconfig.json", `{ "extends": "${up}/api/tsconfig.json" }`), [`${up}/api/tsconfig.json`]);
  assert.deepEqual(findViolations("apps/widget/vite.config.ts", `alias: { "@api": "${up}/api/src" }`), [`${up}/api/src`]);
});

test("an Apache file that imports or depends on an AGPL package is reported", () => {
  assert.deepEqual(findViolations("apps/mcp/src/a.ts", `import type { A } from "${api}/types";`), [`${api}/types`]);
  assert.deepEqual(findViolations("apps/mcp/package.json", JSON.stringify({ dependencies: { [api]: "workspace:*" } })), [api]);
});

test("AGPL code may import anything, and Apache code may import Apache code", () => {
  assert.deepEqual(findViolations("apps/api/test/a.test.ts", `import a from "${up}/${up}/widget/src/pow";`), []);
  assert.deepEqual(findViolations("apps/web/src/a.ts", `import a from "${api}";`), []);
  assert.deepEqual(findViolations("apps/mcp/src/a.ts", `import a from "./b";`), []);
});

test("naming an AGPL package or path without importing it is not reported", () => {
  assert.deepEqual(findViolations("scripts/a.mjs", `spawn("pnpm", ["--filter", "${api}"]); new URL("${up}/apps/api/migrations", import.meta.url);`), []);
  assert.deepEqual(findViolations("apps/widget/src/a.ts", `// see "${up}/${up}/api/src/a"`), []);
});
