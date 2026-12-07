import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 20000,
    hookTimeout: 20000,
    fileParallelism: false,
    setupFiles: ["./test/setup.ts"],
    env: {
      RATE_LIMIT: "off",
      RESEND_API_KEY: "",
      RESEND_FROM_EMAIL: "",
      // An instance without it takes no logo upload (C119). venue-logo-availability.test.ts clears it.
      LOGO_TAKEDOWN_CONTACT: "abuse@example.com",
      DATABASE_URL:
        process.env.TEST_DATABASE_URL ??
        "postgres://postgres:postgres@localhost:5432/opencovers_test",
    },
  },
});
