// Replaces the legal tokens in the pages of a build. The values are never printed.
//   node inject-legal.mjs         the last step of `pnpm build`. A token without a value stays visible.
//   node inject-legal.mjs DIST    how publish-site fills a build in (release.sh legal). A token left in any file fails,
//                                 so the site never goes live with a placeholder where the controller belongs.
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { prerendered } from "./pages.mjs";
import { injectLegal, stripComments } from "./legal.mjs";

const built = process.argv[2];
const dist = path.resolve(built ?? path.join(import.meta.dirname, "../dist"));

async function* files(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(full);
    else yield full;
  }
}

const problems = [];
for await (const file of files(dist)) {
  const name = path.relative(dist, file).split(path.sep).join("/");
  if (name.endsWith(".html")) {
    const before = await readFile(file, "utf8");
    const { html: injected } = injectLegal(before, process.env);
    // Each version takes the comments out as it builds. Pages rendered by React keep their `<!-- -->` markers: they
    // separate adjacent text nodes, and hydration fails without them.
    const html = built || prerendered.some((p) => p.file === name) ? injected : stripComments(injected);
    if (html !== before) await writeFile(file, html);
  }
  const left = new Set((await readFile(file, "latin1")).match(/\{\{\s*LEGAL_\w*/gi));
  if (left.size > 0) problems.push(`${name}: ${[...left].map((token) => `${token}}}`).join(", ")}`);
}

if (problems.length > 0) {
  const message = `inject-legal: no value for ${problems.join("; ")}. Set LEGAL_NAME, LEGAL_TAX_ID and LEGAL_ADDRESS (docs/deploy.md#legal-details).`;
  if (built) throw new Error(message);
  console.warn(message);
}
