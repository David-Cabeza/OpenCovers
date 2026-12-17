import { defineConfig } from "vitest/config";

// The exhaustive checks (test/exhaustive) need no database and run for minutes, so they have their own config: no global
// setup, a long timeout, and an include pattern the default run does not match.
export default defineConfig({
  test: {
    environment: "node",
    include: ["test/exhaustive/**/*.exhaustive.ts"],
    testTimeout: 30 * 60_000,
    hookTimeout: 60_000,
  },
});
