import { serve } from "@hono/node-server";
import app from "./app";
import { db } from "./db/client";
import { mcpRemote } from "./lib/auth";
import { blocking, describeBlocking } from "./lib/blocking";
import { blocklistKeys } from "./lib/blocklist";
import { countStoredDietary, dietaryEnabled } from "./lib/dietary";
import { loggable } from "./lib/loggable";
import { runRetention } from "./lib/retention";
import { resendKeyring, sealStoredResendKeys } from "./lib/resend-key";
import { challengeConfigFromEnv, describeChallenge } from "./lib/public-challenge";
import { describeRateLimit, rateLimitConfigFromEnv } from "./lib/rate-limit";
import { assertDemoDatabase } from "./demo/guard";
import { describeDemo, demoSettings } from "./demo/settings";
import { signupMode } from "./lib/signup";
import { runWebhookDeliveries, webhookDepsFromEnv } from "./lib/webhooks";
import { describeWidgetServing, widgetServingFromEnv } from "./lib/widget-page";

const signup = signupMode();
const dietary = dietaryEnabled();
const demo = demoSettings();
// ADR-0022 decision 10: the demo never runs over a real instance, and a real instance never inherits sandboxes.
await assertDemoDatabase(db, demo.enabled);
// ADR-0027: with the switch off the stored values stay, hidden, and the operator is told how many, never which.
const dietaryLine = dietary
  ? "dietary: on"
  : `dietary: off (reservations holding a stored value: ${await countStoredDietary(db)})`;
const resendKeys = await sealStoredResendKeys(db, resendKeyring);
const rateLimit = rateLimitConfigFromEnv();
const challenge = describeChallenge(challengeConfigFromEnv());
const port = Number(process.env.PORT ?? 3000);
serve({ fetch: app.fetch, port }, (info) => {
  console.log(`opencovers api listening on port ${info.port} (sign-up: ${signup}, trust proxy: ${rateLimit.trustProxy}, remote MCP: ${mcpRemote ? "on" : "off"})`);
  console.log(describeDemo(demo));
  console.log(dietaryLine);
  console.log(describeBlocking(blocking));
  console.log(`venue Resend keys: ${resendKeyring ? `encrypted (${resendKeys.sealed} rewritten at startup)` : "stored as typed"}`);
  if (resendKeys.unreadable > 0) {
    console.error(`${resendKeys.unreadable} venue Resend keys cannot be decrypted, so those venues send no email. Check RESEND_KEY_ENCRYPTION_KEY.`);
  }
  console.log(describeRateLimit(rateLimit));
  console.log(describeWidgetServing(widgetServingFromEnv()));
  console.log(challenge.line);
  for (const warning of challenge.warnings) console.warn(warning);
  console.log(`blocklist key: ${blocklistKeys.current.id}${blocklistKeys.previous ? `, previous: ${blocklistKeys.previous.id}` : ""}`);
});

const RETENTION_INTERVAL_MS = 60 * 60 * 1000;
setInterval(() => {
  runRetention(db)
    .then(({ venues, failures }) => {
      // Each failed step has its own log line; this one says the run left work for the next.
      if (failures.length > 0) console.error(`retention finished with ${failures.length} failed steps over ${venues} venues`);
    })
    .catch((err) => console.error("retention failed", loggable(err)));
}, RETENTION_INTERVAL_MS);

const WEBHOOK_INTERVAL_MS = 5_000;
const webhookDeps = webhookDepsFromEnv();
if (webhookDeps.allowInsecure) {
  console.warn("WEBHOOK_ALLOW_INSECURE is on. Webhooks may target http and private addresses.");
}
// A pass starts on every tick, even while an earlier one still runs, so one slow
// receiver cannot hold back the others. Endpoint leases and the shared lane cap in
// webhookDeps keep overlapping passes safe.
setInterval(() => {
  runWebhookDeliveries(db, webhookDeps).catch((err) => console.error("webhook delivery failed", loggable(err)));
}, WEBHOOK_INTERVAL_MS);
