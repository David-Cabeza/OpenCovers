import { describe, expect, it } from "vitest";
import { blocklistKeyringFromEnv } from "../src/lib/blocklist";
import { DEV_AUTH_SECRET } from "../src/lib/mcp-remote";
import { authSecretFromEnv } from "../src/lib/startup-secrets";

describe("startup secrets in production", () => {
  it("falls back to the development secrets outside production", () => {
    expect(authSecretFromEnv({})).toBe(DEV_AUTH_SECRET);
    expect(authSecretFromEnv({ NODE_ENV: "test" })).toBe(DEV_AUTH_SECRET);
    expect(() => blocklistKeyringFromEnv({})).not.toThrow();
  });

  it("refuses a missing or development BETTER_AUTH_SECRET in production", () => {
    expect(() => authSecretFromEnv({ NODE_ENV: "production" })).toThrow(/BETTER_AUTH_SECRET/);
    expect(() => authSecretFromEnv({ NODE_ENV: "production", BETTER_AUTH_SECRET: "" })).toThrow(/BETTER_AUTH_SECRET/);
    expect(() => authSecretFromEnv({ NODE_ENV: "production", BETTER_AUTH_SECRET: DEV_AUTH_SECRET })).toThrow(
      /BETTER_AUTH_SECRET/,
    );
  });

  it("uses a configured BETTER_AUTH_SECRET in production", () => {
    expect(authSecretFromEnv({ NODE_ENV: "production", BETTER_AUTH_SECRET: "x".repeat(44) })).toBe("x".repeat(44));
  });

  it("refuses a missing BLOCKLIST_KEY in production", () => {
    expect(() => blocklistKeyringFromEnv({ NODE_ENV: "production" })).toThrow(/BLOCKLIST_KEY/);
    expect(() => blocklistKeyringFromEnv({ NODE_ENV: "production", BLOCKLIST_KEY: "" })).toThrow(/BLOCKLIST_KEY/);
  });

  it("accepts a real BLOCKLIST_KEY in production", () => {
    const key = Buffer.alloc(32, 5).toString("base64");
    expect(() => blocklistKeyringFromEnv({ NODE_ENV: "production", BLOCKLIST_KEY: key })).not.toThrow();
  });
});
