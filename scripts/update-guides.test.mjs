// A guide that moves a running instance to other code restarts the API before the proxy (ADR-0057). One `up --build`
// for the whole stack stops Caddy while the new API is not started, with the requests it holds.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const GUIDES = ["docs/deploy.md", "docs/showroom.md", "docs/hardening.md", "docs/instalar.md"];
const MOVES_THE_CODE = /git pull|git checkout|checks? out\b/i;

/** Each fenced block, and each line outside one. */
function blocks(text) {
  const found = [];
  let fence;
  for (const [index, line] of text.split("\n").entries()) {
    if (line.trimStart().startsWith("```")) {
      if (fence) found.push(fence);
      fence = fence ? undefined : { line: index + 1, text: "" };
    } else if (fence) fence.text += `${line}\n`;
    else found.push({ line: index + 1, text: line });
  }
  return found;
}

test("every guide that updates a running stack restarts the API first and builds nothing in `up`", () => {
  const updates = GUIDES.flatMap((file) =>
    blocks(readFileSync(resolve(root, file), "utf8"))
      .filter(({ text }) => MOVES_THE_CODE.test(text) && /\bup -d\b/.test(text))
      .map((block) => ({ ...block, at: `${file}:${block.line}` })),
  );
  // Fewer would mean the guides were reworded out of the filter's sight.
  assert.ok(updates.length >= 5, `only ${updates.length} update passages found`);

  const wrong = updates.filter(({ text }) => {
    const ups = [...text.matchAll(/\bup -d\b[^`\n#]*/g)].map((match) => match[0]);
    const built = text.search(/(\$dc|\boc|docker compose[^`\n]*) build\b/);
    return !(built >= 0 && built < text.indexOf(ups[0]) && ups.every((up) => up.includes("--no-build")) && /\bapi\b/.test(ups[0]));
  });
  assert.deepEqual(wrong.map(({ at }) => at), [], "these still update with one `up`");
});
