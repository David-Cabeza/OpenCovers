// The contract cases alone (test/contract). With OPENCOVERS_TEST_URL they judge the server at that address and touch no
// database; without it the harness starts the server, as in the whole suite. ADR-0054.
import { defineConfig } from "vitest/config";
import base from "./vitest.config.ts";
// The kit refuses a server on another machine as it loads: loading it here says so once, before any file runs.
import "./test/contract/kit.ts";

const remote = Boolean(process.env.OPENCOVERS_TEST_URL);
// A server given by URL has one clock for every file, so with a clock file they run one at a time.
const oneClock = remote && Boolean(process.env.OPENCOVERS_TEST_CLOCK_FILE);

export default defineConfig({
  test: {
    ...base.test,
    reporters: ["default", "./test/skip-reporter.ts"],
    include: ["test/contract/**/*.test.ts"],
    ...(remote ? { globalSetup: [], setupFiles: [], env: {} } : {}),
    ...(oneClock ? { fileParallelism: false } : {}),
  },
});
