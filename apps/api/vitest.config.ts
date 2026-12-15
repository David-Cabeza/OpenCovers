import { defineConfig } from "vitest/config";
import { BASE_URL, serial, workerCount } from "./test/databases.ts";

export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 20000,
    hookTimeout: 20000,
    // Files run in parallel, each worker on its own database (test/databases.ts). TEST_SERIAL=1 runs them one by one.
    fileParallelism: !serial(),
    maxWorkers: workerCount(),
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/worker-database.ts", "./test/setup.ts"],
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
