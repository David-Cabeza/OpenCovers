// Prints the slowest test files of a vitest JSON report and the wall time of the run.
// Usage: node scripts/test-report.mjs <report.json> [topN]. Appends the same text to $GITHUB_STEP_SUMMARY when set.
// Produce the report with: vitest run --reporter=default --reporter=json --outputFile.json=<report.json>
import { appendFileSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;

export function summarize(report, topN = 10, cwd = process.cwd()) {
  const results = report.testResults ?? [];
  const files = results.map((f) => ({
    name: f.name.startsWith("/") ? relative(cwd, f.name) : f.name,
    ms: Math.max(0, (f.endTime ?? 0) - (f.startTime ?? 0)),
    tests: (f.assertionResults ?? []).length,
  }));
  files.sort((a, b) => b.ms - a.ms);
  const starts = results.map((f) => f.startTime).filter(Number.isFinite);
  const ends = results.map((f) => f.endTime).filter(Number.isFinite);
  const first = Number.isFinite(report.startTime) ? report.startTime : Math.min(...starts);
  const wall = ends.length ? Math.max(...ends) - first : 0;
  const sum = files.reduce((n, f) => n + f.ms, 0);
  const total = report.numTotalTests ?? files.reduce((n, f) => n + f.tests, 0);
  const lines = [
    `Test run: ${files.length} files, ${total} tests, wall time ${seconds(wall)}, sum of file times ${seconds(sum)}`,
    `Slowest ${Math.min(topN, files.length)} test files:`,
  ];
  for (const f of files.slice(0, topN)) {
    const share = sum ? Math.round((f.ms / sum) * 100) : 0;
    lines.push(`${seconds(f.ms).padStart(8)} ${String(share).padStart(3)}%  ${f.name} (${f.tests} tests)`);
  }
  return lines.join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [path, top] = process.argv.slice(2);
  if (!path) {
    console.error("usage: node scripts/test-report.mjs <report.json> [topN]");
    process.exit(2);
  }
  const text = summarize(JSON.parse(readFileSync(path, "utf8")), top ? Number(top) : 10);
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Slowest test files\n\n\`\`\`\n${text}\n\`\`\`\n`);
  }
}
