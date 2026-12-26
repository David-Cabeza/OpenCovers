import type { MiddlewareHandler } from "hono";
import { ERRORS, errorBody } from "./errors";
import { declaresBody } from "./staff-origin";

const JSON_ONLY = ["application/json"];
const FORM = "application/x-www-form-urlencoded";

/**
 * The OAuth routes that take a form, as their standards ask (RFC 6749, 7009 and 7662, OpenID Connect). They exist with
 * MCP_REMOTE only. Every other route under `/api/auth` takes JSON.
 */
const OAUTH_FORMS = new Map([
  ["/api/auth/oauth2/authorize", [FORM]],
  ["/api/auth/oauth2/token", [FORM]],
  ["/api/auth/oauth2/introspect", [FORM]],
  ["/api/auth/oauth2/revoke", [FORM]],
  ["/api/auth/oauth2/userinfo", [FORM]],
  ["/api/auth/oauth2/end-session", [FORM, ...JSON_ONLY]],
  ["/api/auth/oauth2/end-session/confirm", [FORM]],
]);

export const OAUTH_FORM_PATHS = [...OAUTH_FORMS.keys()];

/**
 * The whole of a `Content-Type` that names one type, with `name=value` parameters (RFC 9110). What does not have this
 * form is refused, not interpreted.
 */
const TOKEN = "[\\w!#$%&'*+.^`|~-]+";
const ONE_TYPE = new RegExp(`^(${TOKEN}/${TOKEN})[ \\t]*(?:;[ \\t]*(?:${TOKEN}=(?:${TOKEN}|"${TOKEN}")[ \\t]*)?)*$`);

const typeOf = (contentType: string) => ONE_TYPE.exec(contentType)?.[1]?.toLowerCase() ?? "";

/** Refuses, by its headers alone, a body of a type the route under `/api/auth` does not take. */
export function authBodyType({ oauth }: { oauth: boolean }): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.method === "GET" || c.req.method === "HEAD") return next();
    const { headers } = c.req.raw;
    const contentType = headers.get("content-type");
    const taken = (oauth && OAUTH_FORMS.get(c.req.path)) || JSON_ONLY;
    if (contentType === null ? !declaresBody(headers) : taken.includes(typeOf(contentType))) return next();
    return c.json(errorBody("unsupported_media_type"), ERRORS.unsupported_media_type.status);
  };
}
