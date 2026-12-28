// Proves scripts/test-imports.mjs: that the repository passes it, and on a throwaway one that each way of bringing in a
// file, of each kind of test file, from each application, does not.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { violations } from "./test-imports.mjs";

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "oc-imports-")));
after(() => rmSync(dir, { recursive: true, force: true }));
execFileSync("git", ["init", "-q", dir]);
const write = (file, content) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), content);
};

const APPS = ["api", "mcp", "site", "web", "widget"];
/** Each kind of test file, as a path inside an application and its extension. */
const KINDS = [
  ["test/helper", ".ts"],
  ["test/nested/fake", ".mjs"],
  ["e2e/fixtures", ".ts"],
  ["src/test/mock", ".tsx"],
  ["src/deep/thing.test", ".ts"],
  ["src/deep/view.test", ".tsx"],
  ["src/deep/flow.spec", ".ts"],
  ["src/deep/clock.exhaustive", ".ts"],
  ["src/test-setup", ".ts"],
  ["src/test-site", ".ts"],
];

const lines = (code) => ({ ext: ".ts", code });
/** Each way of naming a file, given the path from the importer to it, without and with its extension. */
const FORMS = {
  import: ({ bare }) => lines(`import x from "${bare}";`),
  "import with extension": ({ full }) => lines(`import "${full}";`),
  "a .js that is a .ts": ({ bare, ext }) => lines(`import x from "${bare}${ext === ".mjs" ? ".mjs" : ".js"}";`),
  "export from": ({ bare }) => lines(`export { x } from "${bare}";`),
  "export all": ({ bare }) => lines(`export * from "${bare}";`),
  "import()": ({ bare }) => lines(`await import("${bare}");`),
  "import() of a template": ({ full }) => lines(`await import(\`${full.slice(0, -4)}\${end}\`);`),
  "import() of a sum": ({ full }) => lines(`await import("${full.slice(0, -4)}" + end);`),
  require: ({ bare }) => ({ ext: ".cjs", code: `require("${bare}");` }),
  "require.resolve": ({ bare }) => lines(`require.resolve("${bare}");`),
  "import type": ({ bare }) => lines(`import type { X } from "${bare}";`),
  "a type from import()": ({ bare }) => lines(`let x: import("${bare}").X;`),
  "import = require": ({ bare }) => lines(`import x = require("${bare}");`),
  "a query after the path": ({ full }) => lines(`import x from "${full}?raw";`),
  "new URL": ({ full }) => lines(`new Worker(new URL("${full}", import.meta.url));`),
  "new URL of the folder": ({ full }) => lines(`readFileSync(new URL("data.json", new URL("${path.posix.dirname(full)}/", import.meta.url)));`),
  "import.meta.resolve": ({ full }) => lines(`import.meta.resolve("${full}");`),
  "import.meta.glob": ({ full }) => lines(`import.meta.glob("${path.posix.dirname(full)}/*");`),
  "import.meta.glob of a list": ({ full }) => lines(`import.meta.glob(["./nothing/*", "${full}"], { eager: true });`),
  "a reference comment": ({ full }) => lines(`/// <reference path="${full}" />`),
  "CSS @import": ({ full }) => ({ ext: ".css", code: `@import "${full}";` }),
  "CSS url()": ({ full }) => ({ ext: ".css", code: `a { background: url(${full}) }` }),
  "an HTML script": ({ full }) => ({ ext: ".html", code: `<script type="module" src="${full}"></script>` }),
};
// A folder that the project keeps beside its sources is not a test folder by itself.
const NOT_BY_FOLDER = (kind) => !/^(test|e2e|src\/test)\//.test(kind);

const expected = [];
for (const app of APPS) {
  write(`apps/${app}/package.json`, JSON.stringify({ name: `@opencovers/${app}` }));
  write(`apps/${app}/tsconfig.json`, JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }));
  KINDS.forEach(([kind, ext], k) => {
    const target = `apps/${app}/${kind}${ext}`;
    write(target, "export const x = 1;\n");
    Object.entries(FORMS).forEach(([name, form], f) => {
      if (name === "new URL of the folder" && NOT_BY_FOLDER(kind)) return;
      const from = `apps/${app}/src/zz/${k}-${f}`;
      let full = path.posix.relative(path.posix.dirname(from), target);
      full = full.startsWith(".") ? full : `./${full}`;
      const made = form({ full, bare: full.slice(0, -ext.length), ext });
      write(from + made.ext, made.code);
      expected.push([from + made.ext, `${app}: ${name} of ${kind}${ext}`]);
    });
  });
  // The other names of a test file: the alias, the root of the application, and the application by its package name.
  for (const [name, spec] of [["the @ alias", "@/test/mock"], ["from the root", "/src/test/mock.tsx"], ["its package", `@opencovers/${app}/test/helper`]]) {
    const file = `apps/${app}/src/zz/${name.replace(/\W+/g, "-")}.ts`;
    write(file, `import x from "${spec}";`);
    expected.push([file, `${app}: ${name}`]);
  }
}
write("apps/web/src/across.ts", 'import "../../api/test/helper";\n');
expected.push(["apps/web/src/across.ts", "a test file of another application"]);
write("apps/web/vite.config.ts", 'import "./test/helper";\n');
expected.push(["apps/web/vite.config.ts", "a build configuration"]);
write("apps/web/scripts/seed.mjs", 'import "../test/helper.ts";\n');
expected.push(["apps/web/scripts/seed.mjs", "a script of an application"]);

const ALLOWED = {
  "apps/web/test/other.test.ts": 'import "./helper";\nimport "../src/test/mock";\n',
  "apps/web/src/test-setup.ts": 'import "./test/mock";\n',
  "apps/web/e2e/run.ts": 'import "../test/helper";\n',
  "apps/api/vitest.config.ts": 'import "./test/helper";\n',
  "apps/api/vitest.contract.config.ts": 'import "./test/helper";\n',
  "apps/widget/playwright.config.ts": 'import "./e2e/fixtures";\n',
  "apps/api/src/testing/contest.ts": 'export const testId = 1;\n',
  "apps/api/src/fine.ts": `import "vitest";
import "node:test";
import "./testing/contest";
import.meta.glob(["./testing/*.ts", "!./**/*.test.ts"]);
new URL("./testing/", import.meta.url);
await import(\`./testing/\${name}.ts\`);
// import "../test/helper";
const said = 'import "../test/helper"';
`,
};
for (const [file, code] of Object.entries(ALLOWED)) write(file, code);

const found = violations(dir).found;
const flagged = new Set(found.map((line) => line.split(":")[0]));

test("the repository brings in no test file", () => assert.deepEqual(violations(path.join(import.meta.dirname, "..")).found, []));

test(`each way of bringing in a test file is found (${expected.length} of them)`, () => {
  assert.deepEqual(expected.filter(([file]) => !flagged.has(file)).map(([, what]) => what), []);
});

test("test files, the configurations of the runners and names that only look alike pass", () => {
  assert.deepEqual([...flagged].filter((file) => file in ALLOWED), []);
  assert.equal(found.length, expected.length);
});

test("the line says where and which file", () => {
  assert.ok(found.includes("apps/web/src/across.ts:1 brings in the test file apps/api/test/helper.ts"), found.join("\n"));
});
