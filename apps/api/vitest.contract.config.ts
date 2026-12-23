// The contract cases alone (test/contract). With OPENCOVERS_TEST_URL they judge the server at that address and touch no
// database; without it the harness starts the server, as in the whole suite. ADR-0054.
import { defineConfig } from "vitest/config";
import base from "./vitest.config.ts";

const remote = Boolean(process.env.OPENCOVERS_TEST_URL);

export default defineConfig({
  test: {
    ...base.test,
    include: ["test/contract/**/*.test.ts"],
    ...(remote ? { globalSetup: [], setupFiles: [], env: {} } : {}),
  },
});
