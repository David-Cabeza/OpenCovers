#!/usr/bin/env node
// Fails when application code brings in a test file. The map of verify-opencovers takes most test files for something
// nobody sees, so a change to one of those asks for no walk of the screens: nothing the product runs may come from a test
// file. Not a lint rule: it resolves each path to the file it names, and reads all of apps/, which `pnpm lint` does not.
//
// `pnpm test:scripts` runs it, through scripts/test-imports.test.mjs, in the `checks` job of ci.yml, and `test`, the
// check main requires, is green only if `checks` succeeds. A `checks` that fails, is skipped or is cancelled leaves
// `test` red.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { globRegExp } from "../.claude/skills/verify-opencovers/scripts/map.mjs";

const vite = createRequire(path.join(import.meta.dirname, "../apps/web/package.json")).resolve("vite");
const { parseSync } = await import(pathToFileURL(vite));

const TEST_FILES = [
  /^apps\/[^/]+\/(test|e2e)\//,
  /^apps\/[^/]+\/src\/(test\/|(test-setup|test-site)\.[cm]?[jt]sx?$)/,
  /\.(test|spec|exhaustive)\.[cm]?[jt]sx?$/,
];
export const isTestFile = (file) => TEST_FILES.some((pattern) => pattern.test(file));
// The configurations of the test runners load what they run with. A build configuration does not.
const RUNNER_CONFIG = /^apps\/[^/]+\/(vitest(\.[a-z]+)?|playwright)\.config\.ts$/;

const CODE = /\.[cm]?[jt]sx?$/;
const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"];

/** The paths a source file names, each with where. A part known only when it runs reads as `*`. */
function namedBy(file, code) {
  if (file.endsWith(".css")) return [...code.matchAll(/@import\s+["']([^"']+)["']|url\(\s*["']?([^"')]+)/g)].map((m) => ({ spec: relative(m[1] ?? m[2]), at: m.index }));
  if (file.endsWith(".html")) return [...code.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)\s*=\s*["']([^"']+)["']/g)].map((m) => ({ spec: relative(m[1]), at: m.index }));

  const { program, comments, errors } = parseSync(file, code);
  if (errors.length) throw new Error(`${file} cannot be read: ${errors[0].message}`);
  const found = [];
  const add = (node, extra) => {
    const spec = text(node);
    if (spec !== null && /[^*]/.test(spec)) found.push({ spec, at: node.start, ...extra });
  };
  const isMeta = (node, name) => node?.type === "MemberExpression" && node.object.type === "MetaProperty" && node.property.name === name;
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    if (/^(Import|ExportNamed|ExportAll)Declaration$|^ImportExpression$/.test(node.type) && node.source) add(node.source);
    if (node.type === "TSImportType") add(node.source ?? node.argument?.literal ?? node.argument);
    if (node.type === "TSExternalModuleReference") add(node.expression);
    if (node.type === "NewExpression" && node.callee.name === "URL" && isMeta(node.arguments[1], "url")) add(node.arguments[0], { isUrl: true });
    if (node.type === "CallExpression") {
      const { callee, arguments: args } = node;
      const isRequire = callee.name === "require" || (callee.object?.name === "require" && callee.property.name === "resolve");
      if (isRequire || isMeta(callee, "resolve")) add(args[0]);
      if (isMeta(callee, "glob")) {
        const list = args[0]?.type === "ArrayExpression" ? args[0].elements : [args[0]];
        const patterns = list.map(text).filter((pattern) => pattern !== null);
        const excluded = patterns.filter((pattern) => pattern.startsWith("!")).map((pattern) => pattern.slice(1));
        for (const spec of patterns.filter((pattern) => !pattern.startsWith("!"))) found.push({ spec, at: node.start, glob: true, excluded });
      }
    }
    Object.values(node).forEach(walk);
  };
  walk(program);
  for (const { value, start } of comments) {
    const reference = value.match(/^\/\s*<reference\s+path\s*=\s*["']([^"']+)["']/);
    if (reference) found.push({ spec: relative(reference[1]), at: start });
  }
  return found;
}

// In CSS, HTML, `new URL` and a reference comment, `a/b` is beside the file, not a package.
const relative = (spec) => (/^(\.|\/|[a-z]+:)/i.test(spec) ? spec : `./${spec}`);

function text(node) {
  if (!node) return null;
  if (node.type === "Literal") return typeof node.value === "string" ? node.value : null;
  if (node.type === "TemplateLiteral") return node.quasis.map((quasi) => quasi.value.cooked).join("*");
  if (node.type === "BinaryExpression" && node.operator === "+") return `${text(node.left) ?? "*"}${text(node.right) ?? "*"}`;
  if (node.type === "TSAsExpression" || node.type === "ParenthesizedExpression") return text(node.expression);
  return null;
}

/** The `@/*` kind of names of one application, and the names of the applications themselves. */
function aliases(root) {
  const read = (file) => (existsSync(path.join(root, file)) ? JSON.parse(readFileSync(path.join(root, file), "utf8")) : {});
  const apps = execFileSync("git", ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard", "apps/*/package.json"], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .map((file) => path.posix.dirname(file));
  const packages = apps.map((app) => [read(`${app}/package.json`).name, app]);
  return (file) => {
    const app = file.split("/").slice(0, 2).join("/");
    const paths = Object.entries(read(`${app}/tsconfig.json`).compilerOptions?.paths ?? {}).map(([from, [to]]) => [from.replace(/\*$/, ""), path.posix.join(app, to.replace(/\*$/, ""))]);
    return { app, names: [...paths, ...packages.map(([name, folder]) => [`${name}/`, `${folder}/`])] };
  };
}

/** A specifier as a path from the root of the repository, or null when it names something from outside. */
function locate(spec, file, { app, names }) {
  const bare = spec.replace(/(?<=.)[?#].*$/, "");
  const alias = names.find(([from]) => bare.startsWith(from));
  if (alias) return path.posix.join(alias[1], bare.slice(alias[0].length));
  if (bare.startsWith(".")) return path.posix.join(path.posix.dirname(file), bare);
  // Vite reads `/x` from the root of the application.
  if (bare.startsWith("/")) return path.posix.join(app, bare);
  return null;
}

/** The file that a path loads: as it is, with an extension, a `.js` that is a `.ts`, or a folder's index. */
function resolve(target, files) {
  const stem = target.replace(/\.[cm]?jsx?$/, "");
  const candidates = [target, ...EXTENSIONS.map((ext) => target + ext), ...(stem === target ? [] : EXTENSIONS.map((ext) => stem + ext)), ...EXTENSIONS.map((ext) => `${target.replace(/\/$/, "")}/index${ext}`)];
  return candidates.find((candidate) => files.has(candidate));
}

/** One line for each place where application code names a test file. */
export function violations(root) {
  const files = new Set(
    execFileSync("git", ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
      .split("\0")
      .filter((file) => file && existsSync(path.join(root, file))),
  );
  const namesOf = aliases(root);
  const sources = [...files].filter((file) => file.startsWith("apps/") && (CODE.test(file) || /\.(css|html)$/.test(file)) && !isTestFile(file) && !RUNNER_CONFIG.test(file));
  const found = [];
  for (const file of sources) {
    const code = readFileSync(path.join(root, file), "utf8");
    const names = namesOf(file);
    for (const { spec, at, glob, excluded = [], isUrl } of namedBy(file, code)) {
      const target = locate(isUrl ? relative(spec) : spec, file, names);
      if (target === null) continue;
      let loaded = [];
      if (glob || target.includes("*")) {
        const matches = (pattern) => globRegExp(pattern);
        const out = excluded.map((pattern) => matches(locate(pattern, file, names) ?? pattern));
        // `import(`./dir/${name}`)` may carry the extension or not.
        const wanted = [matches(target), ...(glob ? [] : EXTENSIONS.map((ext) => matches(target + ext)))];
        loaded = [...files].filter((candidate) => wanted.some((re) => re.test(candidate)) && !out.some((re) => re.test(candidate)));
      } else {
        // A URL can name a folder, to read from: that one is a test folder by its path.
        const one = resolve(target, files) ?? (isUrl && `${target.replace(/\/$/, "")}/`);
        loaded = one ? [one] : [];
      }
      const test = loaded.find(isTestFile);
      if (test) found.push(`${file}:${code.slice(0, at).split("\n").length} brings in the test file ${test}`);
    }
  }
  return { found, read: sources.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { found, read } = violations(fileURLToPath(new URL("..", import.meta.url)));
  if (found.length) {
    console.error(`${found.join("\n")}\nApplication code cannot come from a test file: move what it needs out of the test folders and *.test files.`);
    process.exit(1);
  }
  console.log(`test-imports: ok (${read} files of apps/ bring in no test file)`);
}
