// The guest journeys in real browsers: `pnpm --filter @opencovers/widget test:browsers` (docs/widget-browsers.md).
// `pnpm test` does not run them.
import { tmpdir } from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? 3475);
const origin = `http://localhost:${port}`;
const database = process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/opencovers_e2e";
const databaseName = new URL(database).pathname.slice(1);
// The tests add venues and bookings and never remove them, so they get a database nothing else reads.
if (databaseName === "opencovers" || databaseName.startsWith("opencovers_test")) {
  throw new Error(`E2E_DATABASE_URL names "${databaseName}". Give the browser tests a database of their own.`);
}
// The main process picks the file, and the workers and the API inherit the name.
process.env.E2E_MAILBOX ??= path.join(tmpdir(), `opencovers-e2e-mail-${process.pid}.jsonl`);
// A browser server elsewhere, such as the Playwright Docker image on a machine that cannot launch WebKit.
const wsEndpoint = process.env.E2E_BROWSER_WS;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  // A test that passes only on a second try is a finding, so none gets one.
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL: origin,
    locale: "es-ES",
    timezoneId: "Europe/Madrid",
    trace: "retain-on-failure",
    ...(wsEndpoint ? { connectOptions: { wsEndpoint } } : {}),
  },
  webServer: {
    // The widget build, then the real API that serves it, as a process of its own.
    // NODE_ENV is set on each part: the widget is the production build that ships, and the API a development
    // instance, which serves the widget on any host, whatever the shell holds.
    command:
      "NODE_ENV=production pnpm run build && pnpm --filter @opencovers/api db:migrate && " +
      "cd ../api && NODE_ENV=development node --import tsx --import ../widget/e2e/fake-resend.mjs src/index.ts",
    url: `${origin}/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      DATABASE_URL: database,
      PORT: String(port),
      BETTER_AUTH_URL: origin,
      E2E_MAILBOX: process.env.E2E_MAILBOX,
      // Made up: fake-resend.mjs answers for Resend, so no message leaves the machine.
      RESEND_API_KEY: "re_e2e_not_a_key",
      RESEND_FROM_EMAIL: "reservas@example.invalid",
      WIDGET_ADDRESS: "",
      SIGNUP: "open",
      RATE_LIMIT: "off",
      PUBLIC_POW_DIFFICULTY: "",
    },
  },
  projects: [
    { name: "desktop-chromium", use: devices["Desktop Chrome"] },
    { name: "desktop-firefox", use: devices["Desktop Firefox"] },
    { name: "desktop-webkit", use: devices["Desktop Safari"] },
    { name: "mobile-chromium", use: devices["Pixel 7"], testIgnore: /(pow|keyboard)\.spec/ },
    { name: "mobile-webkit", use: devices["iPhone SE"], testIgnore: /(pow|keyboard)\.spec/ },
    // Firefox has no `isMobile`: this is desktop Firefox in a phone-sized window that takes touch.
    {
      name: "mobile-firefox",
      use: { ...devices["Desktop Firefox"], viewport: { width: 375, height: 667 }, hasTouch: true },
      testIgnore: /(pow|keyboard)\.spec/,
    },
  ],
});
