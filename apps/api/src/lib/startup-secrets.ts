import { DEV_AUTH_SECRET } from "./mcp-remote";

type Env = Record<string, string | undefined>;

/**
 * The secret that signs sessions. Outside production a missing value falls back to a fixed development value that is
 * public in the source. In production (NODE_ENV=production, which the API image sets) an unset, empty or development
 * value stops the API at startup, because anyone could forge a session with it.
 */
export function authSecretFromEnv(env: Env = process.env): string {
  const value = env.BETTER_AUTH_SECRET;
  if (env.NODE_ENV === "production" && (!value || value === DEV_AUTH_SECRET)) {
    throw new Error(
      "BETTER_AUTH_SECRET is not set (or is the development value) and NODE_ENV=production. Generate one with openssl rand -base64 32.",
    );
  }
  return value || DEV_AUTH_SECRET;
}
