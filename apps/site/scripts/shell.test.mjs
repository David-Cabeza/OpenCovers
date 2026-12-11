import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { applyShell, shellPages } from "./shell.mjs";

const read = (file) => readFileSync(resolve(process.cwd(), file), "utf8");

describe("static page shell", () => {
  it("fills both markers of every hand-written page, in its language", () => {
    for (const file of shellPages) {
      const out = applyShell(read(`public/${file}`), "https://demo.opencovers.dev", file);
      expect(out, file).toContain('<header class="bar">');
      expect(out, file).toContain('<footer class="foot">');
      expect(out, file).toContain('href="/shell.css"');
      expect(out, file).toContain('href="/chrome.css"');
      expect(out, file).not.toContain("<!--shell:");
      expect(out, file).toContain(file.startsWith("en/") ? "Skip to content" : "Saltar al contenido");
    }
  });
});
