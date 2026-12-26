import type { MiddlewareHandler } from "hono";
import { ERRORS, errorBody, type ErrorCode } from "./errors";
import { LOGO_PATH } from "./logo-image";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function originOf(entry: string): string {
  try {
    return new URL(entry).origin;
  } catch {
    return entry;
  }
}

export function declaresBody(headers: Headers): boolean {
  return Number(headers.get("content-length") ?? 0) > 0 || headers.has("transfer-encoding");
}

const mediaType = (contentType: string) => contentType.split(";")[0]!.trim().toLowerCase();

/** The types a page on another site can send without a CORS preflight (Fetch standard, CORS-safelisted). */
const SIMPLE_TYPES = new Set(["application/x-www-form-urlencoded", "multipart/form-data", "text/plain"]);

/**
 * JSON, or, on the logo route whose body is the image itself (ADR-0042), any type that needs a preflight. That route
 * answers a type it does not take itself (C118).
 */
function acceptsType(path: string, contentType: string): boolean {
  const type = mediaType(contentType);
  return type === "application/json" || (LOGO_PATH.test(path) && !SIMPLE_TYPES.has(type));
}

/**
 * Refuses a staff write that a browser could send from another site with the staff session cookie: one from an
 * Origin outside `trustedOrigins`, or one with a body that is not JSON, which a page can send without a CORS
 * preflight. A request with a non-empty `apikey` header or no cookie carries no ambient credential and passes, and so does
 * everything under `/v1/public/`, which reads no cookie.
 */
export function staffOriginGuard(trustedOrigins: readonly string[]): MiddlewareHandler {
  const trusted = new Set(trustedOrigins.map(originOf));
  const refuse = (c: Parameters<MiddlewareHandler>[0], code: ErrorCode) => c.json(errorBody(code), ERRORS[code].status);
  return async (c, next) => {
    const { headers } = c.req.raw;
    if (
      SAFE_METHODS.has(c.req.method) ||
      c.req.path.startsWith("/v1/public/") ||
      // Non-empty only: the routes read an empty `apikey` as no key and fall back to the session cookie.
      Boolean(headers.get("apikey")) ||
      !headers.has("cookie")
    ) {
      return next();
    }
    const origin = headers.get("origin");
    if (origin !== null && !trusted.has(origin)) return refuse(c, "forbidden");
    const contentType = headers.get("content-type");
    if (contentType === null ? declaresBody(headers) : !acceptsType(c.req.path, contentType)) return refuse(c, "invalid_request");
    return next();
  };
}
