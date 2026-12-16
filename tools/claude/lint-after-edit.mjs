// Claude Code PostToolUse hook (ADR-0050): lint the file an agent just edited.
// Exit 2 sends the linter output back to the agent so it fixes the code itself.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const input = JSON.parse(readFileSync(0, "utf8"));
const file = input.tool_input?.file_path ?? "";
const inScope = /(^|\/)apps\/(web|widget)\/src\/.+\.tsx?$/.test(file);
if (!inScope) process.exit(0);

try {
  execFileSync("pnpm", ["exec", "biome", "lint", "--error-on-warnings", file], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
} catch (err) {
  process.stderr.write(`${err.stdout ?? ""}${err.stderr ?? ""}`);
  process.stderr.write(
    "\nBiome rejected this edit (ADR-0050). Fix the code; do not add biome-ignore.\n",
  );
  process.exit(2);
}
