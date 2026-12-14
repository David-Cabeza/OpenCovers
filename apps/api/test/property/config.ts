// Run settings shared by the property tests (plan 4.4).
//
// By default a property runs a small fixed number of times from a fixed seed, so a pull request is reproducible and
// the whole directory stays inside the CI budget (60 s). The nightly job turns the knobs through the environment:
//   PROPERTY_RUNS=<n>       runs per property, instead of the default each test gives
//   PROPERTY_SEED=<n>       a seed to replay; PROPERTY_SEED=random draws a fresh one
// A failing property prints its seed and path on one line; to pin the counterexample as a regression, pass them in
// `examples`-style form to `check` (`{ seed, path }`) in that test.
import fc from "fast-check";

const FIXED_SEED = 20261214;

function seedOf(): number {
  const wanted = process.env.PROPERTY_SEED;
  if (wanted === undefined || wanted === "") return FIXED_SEED;
  if (wanted === "random") return Math.floor(Math.random() * 2 ** 31);
  const n = Number(wanted);
  if (!Number.isInteger(n)) throw new Error(`PROPERTY_SEED must be an integer or "random", got "${wanted}"`);
  return n;
}

export const SEED = seedOf();

export function runsOf(defaultRuns: number): number {
  const wanted = process.env.PROPERTY_RUNS;
  if (wanted === undefined || wanted === "") return defaultRuns;
  const n = Number(wanted);
  if (!Number.isInteger(n) || n < 1) throw new Error(`PROPERTY_RUNS must be a positive integer, got "${wanted}"`);
  return n;
}

export type Pin = { seed: number; path: string };

/**
 * Runs a property: `defaultRuns` times from the fixed seed (or the environment's), or once from each pin first. A
 * failure prints the seed and path to pin and throws fast-check's report, which holds the shrunk counterexample.
 */
export async function check<T>(property: fc.IAsyncPropertyWithHooks<T> | fc.IPropertyWithHooks<T>, defaultRuns: number, pins: Pin[] = []) {
  const runs = [...pins.map((pin) => ({ numRuns: 1, ...pin })), { numRuns: runsOf(defaultRuns), seed: SEED }];
  for (const params of runs) {
    const details = await fc.check(property as fc.IAsyncProperty<T>, params);
    if (details.failed) {
      console.error(`property failed: pin it with { seed: ${details.seed}, path: "${details.counterexamplePath}" }`);
      throw new Error(`${fc.defaultReportMessage(details)}\n\nFailure: ${String((details.errorInstance as Error | null)?.message ?? details.errorInstance)}`);
    }
  }
}
