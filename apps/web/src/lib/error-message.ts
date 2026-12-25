import { ApiError } from "@/lib/api";
import { t, type MessageKey } from "@/i18n";
import { CATALOG } from "@/i18n/catalog";

const apiKey = (code: string) => `errors.api.${code}` as MessageKey;
const demoKey = (kind: string | undefined) => `errors.demo.${kind}` as MessageKey;
const authKey = (code: string) => `errors.auth.${code}` as MessageKey;
const has = (key: MessageKey) => Object.hasOwn(CATALOG.en, key);

/** The message for one of the API's documented error codes (docs/contract/errors.md), or null for a code this app does not know. */
export function apiErrorText(code: string): string | null {
  return has(apiKey(code)) ? t(apiKey(code)) : null;
}

/**
 * Turn any thrown value into text safe to show a staff user.
 * Unknown codes and plain errors (network failures included) use the
 * caller's fallback, so raw codes and internals are never shown.
 */
export function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    if (err.status === 429) return t("errors.api.rate_limited");
    // A demo cap that deleting something does not lower has a message of its own, by `kind`.
    if (err.code === "demo_limit_reached" && has(demoKey(err.kind))) return t(demoKey(err.kind));
    return apiErrorText(err.code) ?? fallback;
  }
  return fallback;
}

/** Same, for a write that is not safe to send again: it does not say it failed when it may have been saved. */
export function writeErrorMessage(err: unknown, fallback: string): string {
  return isUnknownOutcome(err) ? t("errors.api.unknown_outcome") : errorMessage(err, fallback);
}

/** Same, for Better Auth `{ error }` results (`status`, UPPER_SNAKE `code`). */
export function authErrorMessage(
  error: { status?: number; code?: string; message?: string } | null | undefined,
  fallback: string,
): string {
  if (error?.status === 429) return t("errors.api.rate_limited");
  if (error?.status !== undefined && error.status >= 500) return t("errors.serverError");
  if (error?.code === "INVALID_INVITATION") return t("errors.api.invalid_invitation");
  if (error?.code && has(authKey(error.code))) return t(authKey(error.code));
  // The demo challenge endpoint answers in the API's own vocabulary (`invalid_request`), not Better Auth's.
  if (error?.code && has(apiKey(error.code))) return t(apiKey(error.code));
  return error?.message || fallback;
}

/**
 * True when a write that failed may have been saved: no answer came, it came cut, or the server failed after it may
 * have written (`transient` and a proxy's 502 or 504, docs/contract/errors.md). `venue_busy` wrote nothing.
 */
export function isUnknownOutcome(err: unknown): boolean {
  if (!(err instanceof ApiError)) return true;
  return err.code === "idempotency_in_flight" || (err.status >= 500 && err.code !== "venue_busy");
}

/**
 * True when the engine read a write and refused it. It looks up the key first, so the same write sent before was not
 * saved either. An ended session or a rate limit (401, 403, 429) says nothing of that one.
 */
export function isRefusal(err: unknown): boolean {
  return err instanceof ApiError && !isUnknownOutcome(err) && (err.status === 400 || err.status === 409);
}

export function isApiError(err: unknown, code: string): boolean {
  return err instanceof ApiError && err.code === code;
}
