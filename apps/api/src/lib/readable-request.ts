import type { MiddlewareHandler } from "hono";
import { getPath } from "hono/utils/url";
import { ERRORS, errorBody } from "./errors";

// What the API takes of an address and of the cookies, decided once and before any route reads them.

/** Stands for the path of a refused address. A real path starts with a slash. */
const UNREADABLE = "unreadable";

/** Below it a stray escape is served as before: the site that links to a venue's booking page can carry one. */
const LONG_ADDRESS = 1024;

function decodes(text: string): boolean {
  try {
    decodeURIComponent(text);
    return true;
  } catch {
    return false;
  }
}

/** The `getPath` of the app: Hono decodes the path before the first middleware runs. */
export function readablePath(request: Request): string {
  const { url } = request;
  // The Node server passes on some Host headers that `URL` refuses.
  if (!URL.canParse(url) || (url.length > LONG_ADDRESS && !decodes(url))) return UNREADABLE;
  return getPath(request);
}

/** An escape outside ASCII. Better Auth writes none, so a cookie that has one is not the API's. */
const FOREIGN_ESCAPE = /%(?![0-7][0-9a-f])/i;

/** Refuses an address nothing can read, and drops the cookies the API never set. */
export const readableRequest: MiddlewareHandler = async (c, next) => {
  if (c.req.path === UNREADABLE) return c.json(errorBody("invalid_request"), ERRORS.invalid_request.status);
  const cookies = c.req.raw.headers.get("cookie");
  if (cookies !== null && FOREIGN_ESCAPE.test(cookies)) {
    c.req.raw.headers.set("cookie", cookies.split(";").filter((cookie) => !FOREIGN_ESCAPE.test(cookie)).join(";"));
  }
  return next();
};
