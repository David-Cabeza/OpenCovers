import { defineConfig } from "vitest/config";
import { BASE_URL, serial, workerCount } from "./test/databases.ts";

// TEST_TIMEOUT_FACTOR stretches the test and hook timeouts, for a run that is slower on purpose (the lock-order job in CI).
const factor = Number(process.env.TEST_TIMEOUT_FACTOR) > 0 ? Number(process.env.TEST_TIMEOUT_FACTOR) : 1;

export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 20000 * factor,
    hookTimeout: 20000 * factor,
    // Files run in parallel, each worker on its own database (test/databases.ts). TEST_SERIAL=1 runs them one by one.
    fileParallelism: !serial(),
    maxWorkers: workerCount(),
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/worker-database.ts", "./test/setup.ts", "./test/harness/setup.ts"],
    env: {
      RATE_LIMIT: "off",
      RESEND_API_KEY: "",
      RESEND_FROM_EMAIL: "",
      // An instance without it takes no logo upload (C119). venue-logo-availability.test.ts clears it.
      LOGO_TAKEDOWN_CONTACT: "abuse@example.com",
      DATABASE_URL: BASE_URL,
    },
  },
});
