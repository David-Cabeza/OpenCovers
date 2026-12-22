// runRetention logs a step that throws and carries on, so a deadlock in it rejects nothing and a test stays green.
// test/setup.ts wraps the function and fails the test that left a failure here. A test that breaks a step on purpose
// reads it with drainRetentionFailures and says which one it expected.
import type * as retention from "../src/lib/retention";

const failures: retention.RetentionFailure[] = [];

export function drainRetentionFailures(): retention.RetentionFailure[] {
  return failures.splice(0);
}

export function recordingFailures(real: typeof retention): typeof retention {
  return {
    ...real,
    runRetention: async (...args) => {
      const result = await real.runRetention(...args);
      failures.push(...result.failures);
      return result;
    },
  };
}
