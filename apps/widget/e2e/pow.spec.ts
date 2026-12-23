// The proof of work of ADR-0017 section 3 in each engine, timed on the widget's own built worker. It asserts that
// the answers are right and records the times. It sets no limit on them: a shared CI runner is not a guest's phone.
import { createHash } from "node:crypto";
import { expect, test, type PowRun } from "./fixtures";

const SOLVES = Number(process.env.E2E_POW_SOLVES ?? 10);
const DIFFICULTY = 12;
// The widget hashes in batches this size (src/pow.ts), so this is the work a solution took.
const BATCH = 256;

const zeroBits = (text: string) => createHash("sha256").update(text).digest().readUInt32BE(0);

test("proof-of-work time", async ({ page, browser, guest, newVenue }, testInfo) => {
  const venue = await newVenue();
  await page.goto(`/w/${venue.bookingKey}`);
  // The widget solves its first challenge as soon as the page loads.
  await page.waitForFunction(() => (window as any).ocPow[0]?.end);
  const first: PowRun = await page.evaluate(() => (window as any).ocPow[0]);

  // Fixed nonces, so every engine hashes the same counters and only the engine differs between projects.
  const nonces = Array.from({ length: SOLVES }, (_, i) => `oc-e2e-fixed-nonce-${String(i).padStart(3, "0")}`);
  const solves = await page.evaluate(
    async ({ url, nonces, difficulty }) => {
      const results: { solution: string; ms: number; firstMs: number }[] = [];
      for (const nonce of nonces) {
        const worker: Worker = new (window as any).ocRealWorker(url, { type: "module" });
        results.push(
          await new Promise((resolve, reject) => {
            const start = performance.now();
            let firstMs = 0;
            worker.onerror = () => reject(new Error("the worker did not start"));
            worker.onmessage = ({ data }) => {
              firstMs ||= performance.now() - start;
              if (data.kind === "failed") reject(new Error("the worker failed"));
              if (data.kind === "done") resolve({ solution: data.solution, ms: performance.now() - start, firstMs });
            };
            worker.postMessage({ nonce, difficulty });
          }),
        );
        worker.terminate();
      }
      return results;
    },
    { url: first.url, nonces, difficulty: DIFFICULTY },
  );

  solves.forEach(({ solution }, i) => {
    expect(zeroBits(`${nonces[i]}:${solution}`), "leading zero bits of the answer").toBeLessThan(2 ** (32 - DIFFICULTY));
  });
  const hashes = solves.map((s) => (Math.floor(Number(s.solution) / BATCH) + 1) * BATCH);
  const times = solves.map((s) => s.ms).sort((a, b) => a - b);
  const median = (times[Math.floor((SOLVES - 1) / 2)]! + times[Math.ceil((SOLVES - 1) / 2)]!) / 2;
  // The rate leaves out each worker's start and first batch.
  const hashing = solves.reduce((sum, s) => sum + s.ms - s.firstMs, 0);
  const rate = (hashes.reduce((sum, n) => sum + n - BATCH, 0) / hashing) * 1000;
  const report = {
    project: testInfo.project.name,
    browser: browser.version(),
    difficulty: DIFFICULTY,
    solves: SOLVES,
    hashes: hashes.reduce((a, b) => a + b, 0),
    medianMs: Math.round(median),
    minMs: Math.round(times[0]!),
    maxMs: Math.round(times[SOLVES - 1]!),
    hashesPerSecond: Math.round(rate),
    pageLoadSolveMs: Math.round(first.end! - first.start!),
  };
  console.log(`proof of work: ${JSON.stringify(report)}`);
  await testInfo.attach("proof-of-work.json", { body: JSON.stringify({ ...report, runs: solves }, null, 2), contentType: "application/json" });
});
