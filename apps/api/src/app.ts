import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { matchedRoutes } from "hono/route";
import { db } from "./db/client";
import {
  ACCOUNT_KEY_FIELDS,
  ACCOUNT_KEY_REVOKE_FIELDS,
  addKey,
  addVenueKey,
  authenticate,
  authenticateAdmin,
  isKey,
  listKeys,
  listKeyVenues,
  listVenueKeys,
  revokeKey,
  revokeVenueKey,
  VENUE_KEY_FIELDS,
  VENUE_KEY_REVOKE_FIELDS,
} from "./lib/api-keys";
import {
  AUDIT_DEFAULT_LIMIT,
  AUDIT_MAX_LIMIT,
  decodeAuditCursor,
  encodeAuditCursor,
  listMembershipAudit,
} from "./lib/membership-audit";
import { auth, mcpRemote, trustedOrigins } from "./lib/auth";
import { getReservationTrace } from "./lib/reservation-trace";
import { authBodyType, OAUTH_FORM_PATHS } from "./lib/auth-body";
import { staffOriginGuard } from "./lib/staff-origin";
import { CHANNEL_HEADER, isKeyOrigin, keyOrigin, sessionOrigin, WIDGET, type Origin } from "./lib/origin";
import {
  addToBlocklist,
  BLOCKLIST_DEFAULT_LIMIT,
  BLOCKLIST_MAX_LIMIT,
  blocklistKeys,
  decodeBlocklistCursor,
  encodeBlocklistCursor,
  lookupBlocklist,
  pageBlocklist,
  parseBlocklistReason,
  parseBlocklistSubject,
  removeFromBlocklist,
  type BlocklistCursor,
} from "./lib/blocklist";
import {
  createInvitation,
  isExpiryHours,
  isInvitationEmail,
  listInvitations,
  invitationUsable,
  redeemInvitation,
  revokeInvitation,
} from "./lib/invitations";
import { createRateLimiter, rateLimitConfigFromEnv } from "./lib/rate-limit";
import { readablePath, readableRequest } from "./lib/readable-request";
import { findKey } from "./lib/idempotency";
import {
  guestView,
  isDate as isPublicDate,
  isPublicIdempotencyKey,
  parsePublicCreate,
  parseSelfServiceModify,
  PUBLIC_KEY_PREFIX,
  publicConfig,
  publicVenueOf,
  resolveBookingKey,
  rulesOf,
  storedKey,
} from "./lib/public-booking";
import { challengeConfigFromEnv, createChallengeVerifier, issueChallenge } from "./lib/public-challenge";
import { findLink, reissueLink, type Link } from "./lib/self-service";
import {
  findWaitlistLink,
  JOIN_KIND,
  joinableDate,
  joinWaitlist,
  leaveWaitlist,
  parseWaitlistJoin,
  sendJoinEmail,
  waitlistGuestView,
  waitlistOpen,
} from "./lib/public-waitlist";
import {
  defaultWidgetDist,
  embedScriptHeaders,
  notFoundHtml,
  readWidgetAsset,
  SELF_SERVICE_TITLES,
  selfServiceHeaders,
  servesWidgetOn,
  WAITLIST_TITLES,
  widgetAssets,
  widgetEmbedScript,
  widgetHeaders,
  widgetHtml,
  widgetOrigin,
  widgetServingFromEnv,
} from "./lib/widget-page";
import { canResend, parseResendEmail, resendLinks } from "./lib/link-resend";
import { getMembership, listVenuesForUser } from "./lib/memberships";
import { recordSandboxUse } from "./demo/activity";
import { RESET_ERRORS, resetSandbox } from "./demo/reset";
import { demoMode } from "./demo/settings";
import { demoStatus } from "./demo/status";
import { magicLinkChallenges } from "./demo/magic-link-challenge";
import { DemoLimitError } from "./demo/limits";
import { normalizeEmail } from "./demo/normalize";
import { isCreator, mayCreateVenue, signupMode, transferCreator } from "./lib/signup";
import { changeMemberRole, listMembers, removeMember } from "./lib/members";
import {
  deleteService,
  hasService,
  MAX_SERVICE_PATH_LENGTH,
  deleteTable,
  listServices,
  parseDays,
  listTables,
  TABLE_FIELDS,
  TABLE_LAYOUT_FIELDS,
  updateTableLayout,
  upsertService,
  upsertTable,
} from "./lib/catalog";
import { checkFields, checkNoFields, parseBody, text, type FieldProblem } from "./lib/body";
import {
  ACKNOWLEDGE_LATE_FIELDS,
  CREATE_FIELDS,
  MODIFY_FIELDS,
  STATUS_FIELDS,
  WAITLIST_ADD_FIELDS,
  WALK_IN_FIELDS,
} from "./lib/staff-writes";
import {
  cancelReservation,
  createReservation,
  explainSlot,
  getAvailability,
  publicDays,
  publicTimes,
  getEvents,
  getEventsWatermark,
  getFloorPlan,
  getPacing,
  getReservation,
  listByDate,
  listByNights,
  MAX_RESERVATIONS_PER_READ,
  MAX_SEARCH_DAYS,
  listByPrincipal,
  acknowledgeLate,
  modifyReservation,
  type Reservation,
  searchReservations,
  setStatus,
  walkIn,
} from "./lib/reservations";
import { dietaryViews } from "./lib/dietary";
import { loggable } from "./lib/loggable";
import { createVenue, confirmEmailIdentity, erase, getConfig, setConfig } from "./lib/venue";
import { isNotificationsChoice } from "./lib/guest-email";
import { getLogo, logoFile, logoUpload, removeLogo, setLogo } from "./lib/logo";
import { LOGO_MAX_BYTES, LOGO_PATH, readLogo } from "./lib/logo-image";
import { effectivePublicZones, LOCALE_CODES, getOnlineBooking, parseOnlineBookingInput, rotateBookingKey, setOnlineBooking } from "./lib/online-booking";
import {
  etagMatches,
  etagOf,
  getJsonLd,
  getProfile,
  parseProfileInput,
  setProfile,
} from "./lib/public-profile";
import {
  decodeGuestCursor,
  encodeGuestCursor,
  getGuest,
  listGuests,
  mergeGuest,
  unmergeGuest,
  type GuestCursor,
  type GuestWrite,
} from "./lib/guests";
import { toCountryCode } from "./lib/contact";
import { isDayChangeTime, isMaxActivePerGuest, isMaxAdvanceDays, isSlotInterval, parseBlockedDates } from "./lib/booking-policy";
import { parseTurnTimes } from "./lib/turn-times";
import { notifyReservation } from "./lib/notifications";
import {
  addFloorItem,
  deleteFloorItem,
  FLOOR_ITEM_FIELDS,
  FLOOR_ITEM_LAYOUT_FIELDS,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  listFloorItems,
  updateFloorItemLayout,
} from "./lib/floor-items";
import {
  createWebhook,
  deleteWebhook,
  listWebhooks,
  webhookPolicyFromEnv,
} from "./lib/webhooks";
import { ERRORS, errorBody, invalidBodyError, type ErrorCode } from "./lib/errors";
import { addDays, isCalendarDate, isClockTime, isValidTimeZone, nightOf } from "./lib/time";
import {
  addWaitlist,
  cancelWaitlist,
  listWaitlist,
  seatWaitlist,
} from "./lib/waitlist";

type AppEnv = {
  Variables: {
    principal: string;
    role: string;
    origin: Origin;
  };
};

const app = new Hono<AppEnv>({ getPath: readablePath });
const challengeConfig = challengeConfigFromEnv();

app.use("*", readableRequest);
// Above the limiter, which reads the body of a magic link.
app.use("/api/auth/*", authBodyType({ oauth: mcpRemote }));

// Above the limiter, so its 429 is not cached either (ADR-0017).
app.use("/v1/public/*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

const rateLimiter = createRateLimiter(rateLimitConfigFromEnv());
app.use("*", rateLimiter.middleware);

/** The route that will answer, or nothing when the path or the method names none. */
const routeOf = (c: any) => matchedRoutes(c).find(({ method }) => method !== "ALL");
const isWrite = (c: any) => ["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method);
const hasSession = async (c: any) => (await auth.api.getSession({ headers: c.req.raw.headers })) !== null;
const hasKey = async (c: any) => isKey(db, c.req.header("apikey") ?? "");

/** How much of a body a route reads, and the refusal of a caller it does not know, for a route that needs credentials. */
interface BodyRule {
  max: number;
  /** For someone signed in, where it is more. */
  signedInMax?: number;
  refusal?: (c: any) => Promise<ErrorCode | null>;
}

const KB = 1024;
// The staff app's largest body, a config with 366 blocked date ranges, is about 20 KB.
const KNOWN_CALLER_MAX = 256 * KB;
// What anyone can make the API hold, for as long as they keep the connection open. The largest body a stranger has a
// reason to send, a sign-up, is about 1.1 KB with the longest address and password and a name of 100 letters.
const STRANGER_MAX = 4 * KB;

const knownCaller = (known: (c: any) => Promise<boolean>): BodyRule => ({
  max: KNOWN_CALLER_MAX,
  refusal: async (c) => ((await known(c)) ? null : "unauthorized"),
});
const bySession = knownCaller(hasSession);
/** Refuses any `apikey`, even beside a good session. */
const bySessionOnly: BodyRule = {
  ...bySession,
  refusal: async (c) => (c.req.header("apikey") ? "forbidden" : bySession.refusal!(c)),
};

// The widget's largest body is about 2 KB.
const PUBLIC_MAX = 16 * KB;

// A write that is not here or under a venue takes a body from anyone, up to STRANGER_MAX. A refusal only asks whether the
// key, the session or the venue exists: what the caller may do is decided once the body has arrived, and that check stays
// whole (ADR-0011).
const BODY_RULES: Record<string, BodyRule> = {
  "/v1/venues": bySession,
  "/v1/invitations/redeem": bySession,
  "/v1/account/transfer-creator": bySessionOnly,
  "/v1/auth/keys": knownCaller(hasKey),
  // An invitation token, of 80 characters.
  "/v1/invitations/check": { max: KB },
  "/v1/public/:bookingKey/reservations": { max: PUBLIC_MAX },
  "/v1/public/:bookingKey/waitlist": { max: PUBLIC_MAX },
  "/v1/public/:bookingKey/self-service/resend": { max: PUBLIC_MAX },
  "/v1/public/self-service/modify": { max: PUBLIC_MAX },
  "/api/demo/reset": { max: STRANGER_MAX, refusal: async (c) => (demoMode() ? bySessionOnly.refusal!(c) : null) },
};
const VENUE_RULE = knownCaller((c) => (c.req.header("apikey") ? hasKey(c) : hasSession(c)));
/** These take no body, so they read none. */
const NO_BODY = ["/v1/public/self-service/cancel", "/v1/public/waitlist-entry/leave"];
const VENUE_PATH = /^\/v1\/venues\/[^/]/;
/** Better Auth finds its own routes, and reads the body before it looks at the session. */
const AUTH_PATH = /^\/api\/auth(\/|$)/;
const AUTH_ROUTES = Object.values(auth.api).flatMap(({ path, options }: { path?: string; options?: { method?: string | string[] } }) =>
  path ? [{ path: new RegExp(`^/api/auth${path.replace(/:\w+/g, "[^/]+")}$`), methods: [options?.method ?? []].flat() }] : [],
);
const isAuthRoute = (c: any) => AUTH_ROUTES.some(({ path, methods }) => methods.includes(c.req.method) && path.test(c.req.path));
const AUTH_RULE: BodyRule = { max: STRANGER_MAX, signedInMax: KNOWN_CALLER_MAX };
/** A form holds a code, a token or the parameters of an authorization (C156). */
const OAUTH_FORM_RULE: BodyRule = { max: 8 * KB };

/** The rule of this request's body, or nothing when none is read. The logo route has its own limit and code (ADR-0042, C118). */
function bodyRule(c: any): BodyRule | undefined {
  if (AUTH_PATH.test(c.req.path)) {
    if (c.req.method === "GET" || !isAuthRoute(c)) return undefined;
    return OAUTH_FORM_PATHS.includes(c.req.path) ? OAUTH_FORM_RULE : AUTH_RULE;
  }
  if (!isWrite(c) || LOGO_PATH.test(c.req.path)) return undefined;
  if (VENUE_PATH.test(c.req.path)) return VENUE_RULE;
  const route = routeOf(c)?.path;
  if (route === undefined || NO_BODY.includes(route)) return undefined;
  return BODY_RULES[route] ?? { max: STRANGER_MAX };
}

const maxFor = async (c: any, { max, signedInMax }: BodyRule) => (signedInMax && (await hasSession(c)) ? signedInMax : max);

const declaredSize = (c: any) => Number(c.req.header("content-length") ?? Number.NaN);

/**
 * A body in one buffer that never passes `max`, or null when it is longer or breaks off. `Request.text()` and
 * `arrayBuffer()` on this server keep every piece as it came until the last one, so what they hold depends on the pieces.
 */
async function readBody(stream: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const reader = stream.getReader();
  let held = new Uint8Array(Math.min(max, KB));
  let size = 0;
  for (;;) {
    const piece = await reader.read().catch(() => null);
    if (piece === null) return null;
    if (piece.done) return held.subarray(0, size);
    const end = size + piece.value.length;
    if (end > max) return null;
    if (end > held.length) {
      const larger = new Uint8Array(Math.min(max, Math.max(end, held.length * 2)));
      larger.set(held);
      held = larger;
    }
    held.set(piece.value, size);
    size = end;
  }
}

// Below the limiter, so an oversized body still spends the caller's budget. A declared size over the limit is refused by
// its header alone. The rest is read below, once the origin and the caller have passed, and only for a route that
// reads it: it is enough to look at a body for Node to start reading it, and dropping it half read cuts the connection, so
// the sender may lose the answer.
app.use("*", async (c, next) => {
  if (LOGO_PATH.test(c.req.path)) return next();
  const rule = bodyRule(c) ?? { max: c.req.path.startsWith("/v1/public/") ? PUBLIC_MAX : KNOWN_CALLER_MAX };
  const size = declaredSize(c);
  return size > rule.max && size > (await maxFor(c, rule)) ? error(c, "invalid_request") : next();
});
app.use("/v1/*", staffOriginGuard(trustedOrigins));

// Who is calling, before any of the body is read, and then the body itself, for every reader below. Better Auth prepares
// about 70 KB for a request before it reads one, so it too is called once the body has arrived.
app.use("*", async (c, next) => {
  const rule = bodyRule(c);
  if (!rule) return next();
  const refusal = await rule.refusal?.(c);
  if (refusal) return error(c, refusal);
  const declared = declaredSize(c);
  if (declared === 0 || !c.req.raw.body) return next();
  const body = await readBody(c.req.raw.body, declared > 0 ? declared : await maxFor(c, rule));
  if (body === null) return error(c, "invalid_request");
  c.req.raw = new Request(c.req.raw, { body });
  return next();
});

app.get("/health", (c) => c.json({ ok: true, service: "opencovers" }));

// A path or a method it does not have is answered here, so that a body no rule covers never reaches it.
app.all("/api/auth/*", async (c) =>
  isAuthRoute(c) || ["GET", "HEAD"].includes(c.req.method) ? auth.handler(c.req.raw) : c.body(null, 404),
);

if (mcpRemote) {
  // RFC 8414 places the metadata of the issuer <origin>/api/auth at this path.
  const authServerMetadata = oauthProviderAuthServerMetadata(auth);
  app.get("/.well-known/oauth-authorization-server/api/auth", (c) => authServerMetadata(c.req.raw));
}

// The staff app asks this before it shows a sign-in form (ADR-0022). Demo off: `enabled: false` and nothing else.
// Signed in with a sandbox: that session's own sandbox, and no one else's.
app.get("/api/demo/status", async (c) => {
  const user = await sessionUser(c);
  c.header("Cache-Control", "no-store");
  return c.json(await demoStatus(db, user?.id ?? null));
});

// The hosted demo's own routes (ADR-0022, decision 11), outside docs/contract. They answer 404 unless DEMO_MODE=1.
app.use("/api/demo/*", staffOriginGuard(trustedOrigins));

// ADR-0022, decision 8(a): the proof-of-work challenge a demo magic link needs. Outside the contract, public, rate
// limited per IP (lib/rate-limit.ts). Issuing says nothing about the address, so it does not touch the accounts.
// A body with no usable address (missing, oversized, not JSON, whitespace, a list) is a 400.
app.post("/api/demo/magic-link-challenge", async (c) => {
  if (!demoMode()) return c.notFound();
  const length = Number(c.req.header("content-length") ?? Number.NaN);
  if (!(length > 0 && length <= 4096)) return error(c, "invalid_request");
  const body = (await c.req.json().catch(() => null)) as { email?: unknown } | null;
  const email = body?.email;
  if (typeof email !== "string" || normalizeEmail(email) === null) return error(c, "invalid_request");
  c.header("Cache-Control", "no-store");
  return c.json(magicLinkChallenges().issue(email));
});

// "Reset my demo" (ADR-0022, amendment of 2026-12-05). A signed-in person only: an API key is refused whatever else
// the request carries, which also matters because the origin guard lets a request with that header through.
app.post("/api/demo/reset", async (c) => {
  if (!demoMode()) return c.notFound();
  if (c.req.header("apikey") !== undefined) return error(c, "forbidden");
  const user = await sessionUser(c);
  if (!user) return error(c, "unauthorized");
  const body = await parseBody(c.req, { venueId: text(200, /./) });
  if (!body) return error(c, "invalid_request");
  c.header("Cache-Control", "no-store");
  const result = await resetSandbox(db, user.id, body.venueId);
  if (result.ok) return c.json(await demoStatus(db, user.id));
  if (result.code === "venue_not_found" || result.code === "forbidden" || result.code === "venue_busy") {
    return error(c, result.code);
  }
  const { status, retryable, message } = RESET_ERRORS[result.code];
  if (result.retryAfter !== undefined) c.header("Retry-After", String(result.retryAfter));
  return c.json({ code: result.code, message, retryable }, status);
});

// A sandbox hit one of its caps. A code outside the contract, and only a demo instance can emit it.
app.onError((err, c) => {
  if (err instanceof DemoLimitError) {
    return c.json({ code: "demo_limit_reached", message: "demo_limit_reached", kind: err.kind, retryable: false }, 409);
  }
  // The error of the client's own connection is a request it did not finish. Any other error is the API's, even then.
  const incoming = (c.env as { incoming?: { errored: Error | null } } | undefined)?.incoming;
  if (incoming?.errored !== err) console.error(loggable(err));
  return c.text("Internal Server Error", 500);
});

// Public and unauthenticated by design (ADR-0012). It must stay above the
// venue auth middleware below. GET is not rate limited (ADR-0007).
const NOT_FOUND_BODY = JSON.stringify(errorBody("venue_not_found"));

app.options("/v1/venues/:venueId/public.jsonld", (c) =>
  c.body(null, 204, {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Max-Age": "86400",
  }),
);

app.get("/v1/venues/:venueId/public.jsonld", async (c) => {
  const doc = await getJsonLd(db, c.req.param("venueId"));
  if (!doc) {
    return c.body(NOT_FOUND_BODY, 404, {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=60",
    });
  }
  const body = JSON.stringify(doc);
  const etag = etagOf(body);
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "public, max-age=300",
    ETag: etag,
    Vary: "Accept-Encoding",
  };
  if (etagMatches(c.req.header("if-none-match"), etag)) return c.body(null, 304, headers);
  return c.body(body, 200, { ...headers, "Content-Type": "application/ld+json; charset=utf-8" });
});

// The guest channel of ADR-0017. No credentials, no cookie, no session, no CORS: the widget calls these
// from its own origin, which proxies /v1/public to the API. A guest is not a principal.
const challenges = createChallengeVerifier(challengeConfig);
const widgetServing = widgetServingFromEnv();
const linkOrigin = widgetOrigin(widgetServing);

// Self-service routes come before `/v1/public/:bookingKey`, which would otherwise read `self-service` as a key.
// The token names one reservation of one venue, so these routes take neither id.
const selfServiceToken = (c: any) => c.req.header("X-Self-Service-Token") as string | undefined;

async function guestAnswer(c: any, link: Link) {
  const target = await publicVenueOf(db, link.venueId);
  const view = target && (await guestView(db, target, link.reservationId));
  return view ? c.json(view) : error(c, "self_service_link_invalid");
}

app.get("/v1/public/self-service", async (c) => {
  const link = await findLink(db, selfServiceToken(c));
  if (!link || link.revokedAt) return error(c, "self_service_link_invalid");
  return guestAnswer(c, link);
});

app.post("/v1/public/self-service/modify", async (c) => {
  const key = c.req.header("Idempotency-Key");
  const input = parseSelfServiceModify(await c.req.json().catch(() => null));
  if (!isPublicIdempotencyKey(key) || !input) return error(c, "invalid_request");
  const link = await findLink(db, selfServiceToken(c));
  if (!link || link.revokedAt) return error(c, "self_service_link_invalid");
  const target = await publicVenueOf(db, link.venueId);
  if (!target) return error(c, "self_service_link_invalid");
  const { settings } = target;
  const result = await modifyReservation(
    db,
    link.venueId,
    link.reservationId,
    {
      partySize: input.partySize,
      commentary: input.commentary,
      consent: settings.askConsent ? input.consent : undefined,
      version: input.version,
      selfService: {
        linkId: link.id,
        cutoffMinutes: settings.selfServiceCutoffMinutes,
        rules: rulesOf(settings),
      },
      origin: WIDGET,
    },
    storedKey(key),
  );
  if (!result.ok) return error(c, result.code);
  if (input.partySize !== undefined && result.version !== input.version) {
    void notifyReservation(db, link.venueId, link.reservationId, result.version, "confirmation", { guestModify: true });
  }
  return guestAnswer(c, link);
});

app.post("/v1/public/self-service/cancel", async (c) => {
  const key = c.req.header("Idempotency-Key");
  if (!isPublicIdempotencyKey(key)) return error(c, "invalid_request");
  const link = await findLink(db, selfServiceToken(c));
  // A revoked link answers only a repeat of the cancel that revoked it (ADR-0017, amendment of 2026-11-17).
  if (!link || (link.revokedAt && link.cancelKey !== storedKey(key))) return error(c, "self_service_link_invalid");
  const target = await publicVenueOf(db, link.venueId);
  if (!target) return error(c, "self_service_link_invalid");
  const result = await cancelReservation(db, link.venueId, link.reservationId, storedKey(key), WIDGET, {
    linkId: link.id,
    cutoffMinutes: target.settings.selfServiceCutoffMinutes,
  });
  if (!result.ok) return error(c, result.code);
  const view = await guestView(db, target, link.reservationId);
  if (!view) return error(c, "self_service_link_invalid");
  if (!link.revokedAt) void notifyReservation(db, link.venueId, link.reservationId, view.version, "cancellation");
  return c.json(view);
});

// The public waitlist of ADR-0021, section 3. Like the self-service routes, the entry routes take the waitlist token
// only, and sit above `/v1/public/:bookingKey`. Every failure of a token reads the same (C74).
async function waitlistAnswer(c: any, venueId: string, entryId: string) {
  const target = await publicVenueOf(db, venueId);
  const view = target && (await waitlistGuestView(db, target, entryId));
  return view ? c.json(view) : error(c, "self_service_link_invalid");
}

app.get("/v1/public/waitlist-entry", async (c) => {
  const link = await findWaitlistLink(db, selfServiceToken(c));
  if (!link || link.revokedAt) return error(c, "self_service_link_invalid");
  return waitlistAnswer(c, link.venueId, link.entryId);
});

app.post("/v1/public/waitlist-entry/leave", async (c) => {
  const key = c.req.header("Idempotency-Key");
  if (!isPublicIdempotencyKey(key)) return error(c, "invalid_request");
  const link = await findWaitlistLink(db, selfServiceToken(c));
  // A revoked link answers only a repeat of the leave that revoked it (C75).
  if (!link || (link.revokedAt && link.leaveKey !== storedKey(key))) return error(c, "self_service_link_invalid");
  const result = await leaveWaitlist(db, link, storedKey(key));
  if (!result.ok) return error(c, result.code);
  return waitlistAnswer(c, link.venueId, link.entryId);
});

app.get("/v1/public/:bookingKey", async (c) => {
  const bookingKey = c.req.param("bookingKey");
  const target = await resolveBookingKey(db, bookingKey);
  if (!target) return error(c, "venue_not_found");
  const challenge = issueChallenge(challengeConfig, bookingKey);
  return c.json(await publicConfig(db, target, challenge, await canResend(db, target.venue, linkOrigin)));
});

// A lost link (ADR-0017 stage 12). The answer is the same whatever the address matches, and it is sent before
// any lookup of the address: the work starts on a later turn of the event loop.
app.post("/v1/public/:bookingKey/self-service/resend", async (c) => {
  const target = await resolveBookingKey(db, c.req.param("bookingKey"));
  if (!target) return error(c, "venue_not_found");
  const email = parseResendEmail(await c.req.json().catch(() => null));
  if (!email) return error(c, "invalid_request");
  setImmediate(() => void resendLinks(db, target, email, linkOrigin));
  return c.json({ accepted: true }, 202);
});

app.get("/v1/public/:bookingKey/availability", async (c) => {
  const target = await resolveBookingKey(db, c.req.param("bookingKey"));
  if (!target) return error(c, "venue_not_found");
  const date = c.req.query("date");
  const rawParty = c.req.query("partySize") ?? "";
  if (!isPublicDate(date) || !/^[1-9]\d{0,5}$/.test(rawParty)) return error(c, "invalid_request");
  const partySize = Number(rawParty);
  const { publicZones, showServiceNames, minPartySize, maxPartySize } = target.settings;
  // As `/days` (C63): the config publishes the limits, so a party outside them is a malformed request.
  if (partySize < minPartySize || partySize > maxPartySize) return error(c, "invalid_request");
  // A venue with nothing stored takes the old path: no extra query, no extra evaluation, the same answer (C66).
  const zones = await effectivePublicZones(db, target.venue.id, publicZones);
  const zone = c.req.query("zone");
  if (zone !== undefined && !zones.includes(zone)) return error(c, "invalid_request");
  const extras = zones.length > 0 || showServiceNames ? { zones, zone, showServiceNames } : undefined;
  const { times, reason, slots, afterMidnight } = await publicTimes(
    db,
    target.venue.id,
    date,
    partySize,
    rulesOf(target.settings),
    extras,
  );
  return c.json({ date, partySize, times, reason, ...(slots ? { slots } : {}), ...(afterMidnight ? { afterMidnight } : {}) });
});

// The status of each date for a party (ADR-0021, C63). It takes no `zone` (C66): a stray `zone` query is ignored,
// since a day is `available` when a create without a zone could book. One venue lookup, then the availability rules per date.
app.get("/v1/public/:bookingKey/days", async (c) => {
  const target = await resolveBookingKey(db, c.req.param("bookingKey"));
  if (!target) return error(c, "venue_not_found");
  const rawParty = c.req.query("partySize") ?? "";
  const rawDays = c.req.query("days");
  const rawFrom = c.req.query("from");
  if (!/^[1-9]\d{0,5}$/.test(rawParty)) return error(c, "invalid_request");
  if (rawDays !== undefined && !/^([1-9]|1[0-4])$/.test(rawDays)) return error(c, "invalid_request");
  if (rawFrom !== undefined && !isPublicDate(rawFrom)) return error(c, "invalid_request");
  const partySize = Number(rawParty);
  const { minPartySize, maxPartySize } = target.settings;
  if (partySize < minPartySize || partySize > maxPartySize) return error(c, "invalid_request");
  const from = rawFrom ?? nightOf(new Date(), target.venue.dayChangeTime, target.venue.timezone);
  const dates = Array.from({ length: rawDays === undefined ? 12 : Number(rawDays) }, (_, i) => addDays(from, i));
  return c.json({
    from,
    partySize,
    days: await publicDays(db, target.venue.id, dates, partySize, rulesOf(target.settings)),
  });
});

app.post("/v1/public/:bookingKey/reservations", async (c) => {
  const bookingKey = c.req.param("bookingKey");
  const key = c.req.header("Idempotency-Key");
  const target = await resolveBookingKey(db, bookingKey, { key, kind: "create" });
  if (!target) return error(c, "venue_not_found");
  if (!isPublicIdempotencyKey(key)) return error(c, "invalid_request");
  const input = parsePublicCreate(await c.req.json().catch(() => null), target);
  if (!input) return error(c, "invalid_request");
  const venueId = target.venue.id;
  if (
    input.zone !== undefined &&
    !(await effectivePublicZones(db, venueId, target.settings.publicZones)).includes(input.zone)
  ) {
    return error(c, "invalid_request");
  }
  const replay = await findKey(db, venueId, storedKey(key));
  if (!replay && !challenges.verify(bookingKey, input.challenge, input.solution, key)) {
    return error(c, "invalid_request");
  }
  const result = await createReservation(
    db,
    venueId,
    {
      date: input.date,
      time: input.time,
      partySize: input.partySize,
      guestName: input.name,
      guestContact: input.contact,
      consent: input.consent,
      commentary: input.commentary,
      zone: input.zone,
      bookedVia: "widget",
      basis: "service",
      ownerPrincipal: "widget",
      guestLocale: input.locale ?? null,
      channel: { kind: "public", rules: rulesOf(target.settings) },
      origin: WIDGET,
    },
    storedKey(key),
  );
  if (!result.ok) return error(c, result.code);
  if (!replay) {
    void notifyReservation(db, venueId, result.id, result.version, "confirmation");
    void notifyReservation(db, venueId, result.id, result.version, "notice");
  }
  const reservation = await guestView(db, target, result.id);
  if (!reservation) return error(c, "reservation_not_found");
  return c.json({ reservation, selfServiceToken: result.selfServiceToken ?? null });
});

// The waitlist join (ADR-0021, section 3, C69 to C73). The checks run in the create's order: the key, the body, a
// replay (which needs no challenge), the challenge, then whether the waitlist and the date take joins. The caps and
// the blocklist run inside the write. The email goes after the commit and never changes the answer.
app.post("/v1/public/:bookingKey/waitlist", async (c) => {
  const bookingKey = c.req.param("bookingKey");
  const key = c.req.header("Idempotency-Key");
  const target = await resolveBookingKey(db, bookingKey, { key, kind: JOIN_KIND });
  if (!target) return error(c, "venue_not_found");
  if (!isPublicIdempotencyKey(key)) return error(c, "invalid_request");
  const input = parseWaitlistJoin(await c.req.json().catch(() => null), target);
  if (!input) return error(c, "invalid_request");
  const venueId = target.venue.id;
  const replay = await findKey(db, venueId, storedKey(key));
  if (!replay) {
    if (!challenges.verify(bookingKey, input.challenge, input.solution, key)) return error(c, "invalid_request");
    if (!(await waitlistOpen(db, target, linkOrigin)) || !(await joinableDate(db, target, input.date, input.partySize))) {
      return error(c, "waitlist_unavailable");
    }
  }
  const result = await joinWaitlist(db, target, input, storedKey(key));
  if (!result.ok) return error(c, result.code);
  if (result.token) void sendJoinEmail(db, target, input, result.token, linkOrigin);
  const entry = await waitlistGuestView(db, target, result.entryId);
  if (!entry) return error(c, "invalid_request");
  return c.json({ entry, waitlistToken: result.token });
});

// The widget page (ADR-0017 section 1). The API serves it, not Caddy, because `frame-ancestors` is per venue.
// Not rate limited. An unknown, rotated or disabled key, and a host that is not the widget's, read alike.
const widgetDist = () => process.env.WIDGET_DIST || defaultWidgetDist();
const widgetNotFound = (c: any) =>
  c.body(notFoundHtml(c.req.query("lang"), c.req.header("accept-language")), 404, widgetHeaders([]));
const widgetNotBuilt = (c: any) => {
  console.error(`widget page: no build in ${widgetDist()}. Run pnpm --filter @opencovers/widget build.`);
  return c.body("The booking widget is not built.", 503, {
    ...widgetHeaders([]),
    "Content-Type": "text/plain; charset=utf-8",
  });
};

const widgetFileNotFound = (c: any) =>
  c.body("Not found", 404, { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" });

// Browsers ask for /favicon.ico on every page. The widget host answers 204 (no icon, no console error) with no
// body, so the page's CSP and the uniform 404 of every other route are untouched. Anywhere else it is a 404.
app.get("/favicon.ico", (c, next) => {
  if (!servesWidgetOn(widgetServing, c.req.url)) return next();
  return c.body(null, 204, { "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff" });
});

app.get("/w/assets/:file", (c) => {
  const asset = servesWidgetOn(widgetServing, c.req.url) && readWidgetAsset(widgetDist(), c.req.param("file"));
  if (!asset) return widgetFileNotFound(c);
  return c.body(new Uint8Array(asset.body), 200, {
    "Content-Type": asset.type,
    "Cache-Control": "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
  });
});

// A venue's uploaded logo (ADR-0042, C120), on the widget host only. The type comes from the stored row. A mail
// client or a page on any origin may load it, and nothing it holds can run. An old hash follows the replacement
// with a short cache, so an email sent before it shows the current logo.
const LOGO_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Cross-Origin-Resource-Policy": "cross-origin",
  "Referrer-Policy": "no-referrer",
};
app.get("/w/logo/:publicId/:file", async (c) => {
  if (!servesWidgetOn(widgetServing, c.req.url)) return widgetFileNotFound(c);
  const found = await logoFile(db, c.req.param("publicId"), c.req.param("file"));
  if (found.kind === "moved") {
    return c.body(null, 302, { ...LOGO_HEADERS, Location: found.path, "Cache-Control": "public, max-age=300" });
  }
  if (found.kind === "none") return widgetFileNotFound(c);
  return c.body(new Uint8Array(found.bytes), 200, {
    ...LOGO_HEADERS,
    "Content-Type": found.contentType,
    "Cache-Control": "public, max-age=31536000, immutable",
  });
});

// The optional resize script (ADR-0017 stage 10). Above `/w/:bookingKey`, which would otherwise take its name.
app.get("/w/embed.js", (c) => {
  const script = servesWidgetOn(widgetServing, c.req.url) && widgetEmbedScript(widgetDist());
  if (!script) return widgetFileNotFound(c);
  const headers = embedScriptHeaders(script.etag);
  const tags = c.req.header("if-none-match")?.split(",") ?? [];
  if (tags.some((tag) => tag.trim().replace(/^W\//, "") === script.etag)) return c.body(null, 304, headers);
  return c.body(new Uint8Array(script.body), 200, headers);
});

app.get("/w/:bookingKey", async (c) => {
  if (!servesWidgetOn(widgetServing, c.req.url)) return widgetNotFound(c);
  const target = await resolveBookingKey(db, c.req.param("bookingKey"));
  if (!target) return widgetNotFound(c);
  const assets = widgetAssets(widgetDist());
  if (!assets) return widgetNotBuilt(c);
  const lang = c.req.query("lang");
  const html = widgetHtml({
    lang: lang && LOCALE_CODES.includes(lang) ? lang : target.settings.locale,
    title: target.venue.name,
    assets,
  });
  return c.body(html, 200, widgetHeaders(target.settings.allowedOrigins));
});

// The self-service page (ADR-0017 section 2, stage 6), the same widget build. The token rides in the fragment and
// never reaches this route, so the page is the same for every booking and reads the booking itself. It answers on
// the hosts `/w/*` answers on, and is never framed.
app.get("/r", (c) => {
  if (!servesWidgetOn(widgetServing, c.req.url)) return widgetNotFound(c);
  const assets = widgetAssets(widgetDist());
  if (!assets) return widgetNotBuilt(c);
  const query = c.req.query("lang");
  const lang = query && Object.hasOwn(SELF_SERVICE_TITLES, query) && LOCALE_CODES.includes(query) ? query : "es";
  return c.body(widgetHtml({ lang, title: SELF_SERVICE_TITLES[lang], assets }), 200, selfServiceHeaders());
});

// The page of a waitlist leave link (ADR-0021, C74), served as `/r` is: the same build and headers, one page for
// every entry. The widget reads the token from the fragment (stage 12).
app.get("/r/waitlist", (c) => {
  if (!servesWidgetOn(widgetServing, c.req.url)) return widgetNotFound(c);
  const assets = widgetAssets(widgetDist());
  if (!assets) return widgetNotBuilt(c);
  const query = c.req.query("lang");
  const lang = query && Object.hasOwn(WAITLIST_TITLES, query) && LOCALE_CODES.includes(query) ? query : "es";
  return c.body(widgetHtml({ lang, title: WAITLIST_TITLES[lang], assets }), 200, selfServiceHeaders());
});

app.use("/v1/venues/:venueId/*", async (c, next) => {
  const venueId = c.req.param("venueId");
  const key = c.req.header("apikey");

  let principal: string;
  let role: string;
  let origin: Origin;

  if (key) {
    const result = await authenticate(db, key, venueId);
    if (!result.ok) {
      return result.reason === "unauthorized"
        ? error(c, "unauthorized")
        : error(c, "venue_not_found");
    }
    await recordSandboxUse(db, { apiKey: key });
    principal = result.principal;
    role = result.role;
    origin = keyOrigin(result.keyId, c.req.header(CHANNEL_HEADER));
  } else {
    const user = await sessionUser(c);
    if (!user) return error(c, "unauthorized");
    const membership = await getMembership(db, user.id, venueId);
    if (!membership) return error(c, "venue_not_found");
    principal = user.email;
    role = membership.role;
    origin = sessionOrigin(user.id);
  }

  if (isWrite(c) && role === "read") {
    return error(c, "forbidden");
  }
  // `public:` keys are the guest channel's (public-booking.ts `storedKey`). A staff write under one would land in that
  // namespace, and a later guest request with the same UUID would replay it.
  if (isWrite(c) && c.req.header("Idempotency-Key")?.toLowerCase().startsWith(PUBLIC_KEY_PREFIX)) {
    return error(c, "invalid_request");
  }
  c.set("principal", principal);
  c.set("role", role);
  c.set("origin", origin);
  await next();
});

const adminOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get("role") !== "admin") return error(c, "forbidden");
  await next();
};

app.get("/v1/venues", async (c) => {
  // A key, with or without a cookie, is answered for the key, as on the venue routes (C106).
  const key = c.req.header("apikey");
  if (key) {
    const venues = await listKeyVenues(db, key);
    if (!venues) return error(c, "unauthorized");
    await recordSandboxUse(db, { apiKey: key });
    return c.json({ venues });
  }
  const user = await sessionUser(c);
  if (!user) return error(c, "unauthorized");
  const venues = await listVenuesForUser(db, user.id);
  return c.json({ venues });
});

app.get("/v1/account", async (c) => {
  if (c.req.header("apikey")) return error(c, "forbidden");
  const user = await sessionUser(c);
  if (!user) return error(c, "unauthorized");
  return c.json({ account: { userId: user.id, isCreator: await isCreator(db, user.id) } });
});

app.post("/v1/account/transfer-creator", async (c) => {
  if (c.req.header("apikey")) return error(c, "forbidden");
  const user = await sessionUser(c);
  if (!user) return error(c, "unauthorized");
  const body = await c.req.json().catch(() => null);
  if (typeof body?.userId !== "string" || body.userId === "") return error(c, "invalid_request");
  const result = await transferCreator(db, user.id, body.userId);
  if (!result.ok) return error(c, result.code);
  return c.json({ creator: result.creator });
});

app.post("/v1/venues", async (c) => {
  const user = await sessionUser(c);
  if (!user) return error(c, "unauthorized");
  // A demo visitor has the one sandbox they were given (ADR-0022).
  if (demoMode() || !(await mayCreateVenue(db, signupMode(), user.id))) {
    return error(c, "venue_creation_closed");
  }
  const body = await c.req.json().catch(() => null);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return error(c, "invalid_request");
  }
  if ("id" in body || typeof body.name !== "string" || body.name.trim() === "") {
    return error(c, "invalid_request");
  }
  const timezone = body.timezone ?? undefined;
  if (timezone !== undefined && !isValidTimeZone(timezone)) return error(c, "invalid_request");
  const { id } = await createVenue(db, user.id, { name: body.name, timezone });
  return c.json({ venue: { id, name: body.name } }, 201);
});

const staffSessionOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.header("apikey")) return error(c, "forbidden");
  await next();
};

app.get("/v1/venues/:venueId/invitations", adminOnly, staffSessionOnly, async (c) => {
  const invitations = await listInvitations(db, c.req.param("venueId"));
  return c.json({ invitations });
});

app.post("/v1/venues/:venueId/invitations", adminOnly, staffSessionOnly, async (c) => {
  const user = await sessionUser(c);
  if (!user) return error(c, "unauthorized");
  const body = await c.req.json().catch(() => null);
  if (
    !isRole(body?.role) ||
    (body.email !== undefined && !isInvitationEmail(body.email)) ||
    (body.expiresInHours !== undefined && !isExpiryHours(body.expiresInHours))
  ) {
    return error(c, "invalid_request");
  }
  const created = await createInvitation(db, c.req.param("venueId"), user.id, {
    role: body.role,
    email: body.email,
    expiresInHours: body.expiresInHours,
  });
  if ("code" in created) return error(c, created.code);
  const { invitation, token } = created;
  return c.json({ invitation: { ...invitation, token } }, 201);
});

app.delete("/v1/venues/:venueId/invitations/:invitationId", adminOnly, staffSessionOnly, async (c) => {
  const user = await sessionUser(c);
  if (!user) return error(c, "unauthorized");
  const result = await revokeInvitation(
    db,
    c.req.param("venueId"),
    c.req.param("invitationId"),
    user.id,
  );
  if (!result.ok) return error(c, result.code);
  return c.json({ invitation: result.invitation });
});

app.get("/v1/venues/:venueId/members", adminOnly, staffSessionOnly, async (c) => {
  const members = await listMembers(db, c.req.param("venueId"));
  return c.json({ members });
});

app.patch("/v1/venues/:venueId/members/:userId", adminOnly, staffSessionOnly, async (c) => {
  const user = await sessionUser(c);
  if (!user) return error(c, "unauthorized");
  const body = await c.req.json().catch(() => null);
  if (!isRole(body?.role)) return error(c, "invalid_request");
  const result = await changeMemberRole(
    db,
    c.req.param("venueId"),
    user.id,
    c.req.param("userId"),
    body.role,
  );
  if (!result.ok) return error(c, result.code);
  return c.json({ member: result.member });
});

app.delete("/v1/venues/:venueId/members/:userId", adminOnly, staffSessionOnly, async (c) => {
  const user = await sessionUser(c);
  if (!user) return error(c, "unauthorized");
  const result = await removeMember(db, c.req.param("venueId"), user.id, c.req.param("userId"));
  if (!result.ok) return error(c, result.code);
  return c.json({ member: result.member, revoked: result.revoked });
});

app.get("/v1/venues/:venueId/audit", adminOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const limitRaw = c.req.query("limit") ?? String(AUDIT_DEFAULT_LIMIT);
  const limit = Number(limitRaw);
  if (!/^\d+$/.test(limitRaw) || limit < 1 || limit > AUDIT_MAX_LIMIT) {
    return error(c, "invalid_request");
  }
  const cursor = c.req.query("cursor");
  let after: number | undefined;
  if (cursor) {
    const decoded = decodeAuditCursor(venueId, cursor);
    if (decoded === null) return error(c, "invalid_request");
    after = decoded;
  }
  const page = await listMembershipAudit(db, venueId, { after, limit });
  return c.json({
    entries: page.entries,
    nextCursor: page.next === null ? null : encodeAuditCursor(venueId, page.next),
  });
});

// ADR-0018. A contact travels only in a request body, so these routes refuse
// any query parameter they do not define.
const queryOnly =
  (...allowed: string[]): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    if (Object.keys(c.req.queries()).some((name) => !allowed.includes(name))) {
      return error(c, "invalid_request");
    }
    await next();
  };

const BLOCKLIST = "/v1/venues/:venueId/blocklist";

app.get(BLOCKLIST, adminOnly, staffSessionOnly, queryOnly("limit", "cursor"), async (c) => {
  const venueId = c.req.param("venueId");
  const limitRaw = c.req.query("limit") ?? String(BLOCKLIST_DEFAULT_LIMIT);
  const limit = Number(limitRaw);
  if (!/^\d+$/.test(limitRaw) || limit < 1 || limit > BLOCKLIST_MAX_LIMIT) {
    return error(c, "invalid_request");
  }
  const cursor = c.req.query("cursor");
  let after: BlocklistCursor | undefined;
  if (cursor) {
    const decoded = decodeBlocklistCursor(venueId, cursor);
    if (!decoded) return error(c, "invalid_request");
    after = decoded;
  }
  const page = await pageBlocklist(db, blocklistKeys, venueId, { limit, after });
  if (!page.ok) return error(c, page.code);
  return c.json({
    entries: page.entries,
    nextCursor: page.next ? encodeBlocklistCursor(venueId, page.next) : null,
  });
});

app.post(BLOCKLIST, adminOnly, staffSessionOnly, queryOnly(), async (c) => {
  const user = await sessionUser(c);
  if (!user) return error(c, "unauthorized");
  const body = await c.req.json().catch(() => null);
  const subject = parseBlocklistSubject(body);
  const reason = parseBlocklistReason(body?.reason);
  if (!subject || reason === undefined) return error(c, "invalid_request");
  const result = await addToBlocklist(db, blocklistKeys, c.req.param("venueId"), user.id, subject, reason);
  if (!result.ok) return error(c, result.code);
  return c.json({ entries: result.entries, bookedReservations: result.bookedReservations });
});

app.post(`${BLOCKLIST}/lookup`, adminOnly, staffSessionOnly, queryOnly(), async (c) => {
  const subject = parseBlocklistSubject(await c.req.json().catch(() => null));
  if (!subject) return error(c, "invalid_request");
  const result = await lookupBlocklist(db, blocklistKeys, c.req.param("venueId"), subject);
  if (!result.ok) return error(c, result.code);
  return c.json({ entries: result.entries });
});

app.delete(`${BLOCKLIST}/:entryId`, adminOnly, staffSessionOnly, queryOnly(), async (c) => {
  const user = await sessionUser(c);
  if (!user) return error(c, "unauthorized");
  const result = await removeFromBlocklist(
    db,
    blocklistKeys,
    c.req.param("venueId"),
    user.id,
    c.req.param("entryId"),
  );
  if (!result.ok) return error(c, result.code);
  return c.json({ entry: result.entry });
});

app.post("/v1/invitations/redeem", async (c) => {
  const user = await sessionUser(c);
  if (!user) return error(c, "unauthorized");
  const body = await c.req.json().catch(() => null);
  if (typeof body?.token !== "string" || body.token === "") {
    return error(c, "invalid_request");
  }
  const membership = await redeemInvitation(db, body.token, user);
  if (!membership) return error(c, "invalid_invitation");
  return c.json({ membership });
});

// Whether an invitation link still works, so the staff app can say so before asking for an account. Public like the
// sign-up it precedes, it spends the same budget as a redemption and answers `valid` and nothing else.
app.post("/v1/invitations/check", async (c) => {
  const body = await c.req.json().catch(() => null);
  if (typeof body?.token !== "string" || body.token === "") {
    return error(c, "invalid_request");
  }
  return c.json({ valid: await invitationUsable(db, body.token) });
});

app.get("/v1/auth/keys", async (c) => {
  const admin = await authorizeAdmin(c);
  if (admin instanceof Response) return admin;
  const keys = await listKeys(db);
  return c.json({ keys });
});

app.post("/v1/auth/keys", async (c) => {
  const admin = await authorizeAdmin(c);
  if (admin instanceof Response) return admin;
  const input = hasQuery(c) ? null : await parseBody(c.req, ACCOUNT_KEY_FIELDS);
  if (!input) return error(c, "invalid_request");
  const result = await addKey(db, input.key, input.principal, input.venues ?? ["*"], input.role);
  if (!result.ok) return error(c, result.code);
  return c.json({ ok: true });
});

app.delete("/v1/auth/keys", async (c) => {
  const admin = await authorizeAdmin(c);
  if (admin instanceof Response) return admin;
  const input = hasQuery(c) ? null : await parseBody(c.req, ACCOUNT_KEY_REVOKE_FIELDS);
  if (!input) return error(c, "invalid_request");
  await revokeKey(db, input.key);
  return c.json({ ok: true });
});

app.post("/v1/venues/:venueId/reservations", async (c) => {
  const venueId = c.req.param("venueId");
  const key = c.req.header("Idempotency-Key");
  if (!key) return error(c, "invalid_request");
  const body = checkFields(await c.req.json().catch(() => undefined), CREATE_FIELDS);
  if (!body.ok) return invalidBody(c, body.fields);
  const { tables: tableIds, guest, ...booking } = body.value;
  const result = await createReservation(
    db,
    venueId,
    {
      ...booking,
      tableIds,
      guestName: guest?.name,
      guestContact: guest?.contact,
      consent: guest?.consent,
      bookedVia: c.get("principal") as string,
      basis: "service",
      ownerPrincipal: c.get("principal") as string,
      origin: c.get("origin"),
    },
    key,
  );
  if (result.ok) {
    void notifyReservation(db, venueId, result.id, result.version, "confirmation");
    void notifyReservation(db, venueId, result.id, result.version, "notice");
  }
  return writeResponse(c, result, venueId);
});

app.post("/v1/venues/:venueId/reservations/walk-in", async (c) => {
  const venueId = c.req.param("venueId");
  const key = c.req.header("Idempotency-Key");
  if (!key) return error(c, "invalid_request");
  const body = checkFields(await c.req.json().catch(() => undefined), WALK_IN_FIELDS);
  if (!body.ok) return invalidBody(c, body.fields);
  const { tables: tableIds, guest, ...booking } = body.value;
  const result = await walkIn(
    db,
    venueId,
    {
      ...booking,
      tableIds,
      guestName: guest?.name,
      guestContact: guest?.contact,
      consent: guest?.consent,
      bookedVia: c.get("principal") as string,
      origin: c.get("origin"),
      basis: "service",
      ownerPrincipal: c.get("principal") as string,
    },
    key,
  );
  if (result.ok) {
    void notifyReservation(db, venueId, result.id, result.version, "confirmation");
    void notifyReservation(db, venueId, result.id, result.version, "notice");
  }
  return writeResponse(c, result, venueId);
});

app.get("/v1/venues/:venueId/waitlist", async (c) => {
  const venueId = c.req.param("venueId");
  const date = c.req.query("date");
  if (date !== undefined && !isCalendarDate(date)) return error(c, "invalid_request");
  const entries = await listWaitlist(db, venueId, date);
  return c.json({ entries });
});

app.post("/v1/venues/:venueId/waitlist", async (c) => {
  const venueId = c.req.param("venueId");
  const body = checkFields(await c.req.json().catch(() => undefined), WAITLIST_ADD_FIELDS);
  if (!body.ok) return invalidBody(c, body.fields);
  const { partySize, zone, guest } = body.value;
  const result = await addWaitlist(
    db,
    venueId,
    { partySize, zone, guestName: guest?.name, guestContact: guest?.contact },
    c.req.header("Idempotency-Key") || undefined,
  );
  if (!result.ok) return error(c, result.code);
  const entries = await listWaitlist(db, venueId);
  return c.json({ entries }, 201);
});

app.post("/v1/venues/:venueId/waitlist/:id/seat", async (c) => {
  const venueId = c.req.param("venueId");
  const id = c.req.param("id");
  const key = c.req.header("Idempotency-Key");
  if (!key) return error(c, "invalid_request");
  const body = await checkNoFields(c.req);
  if (!body.ok) return invalidBody(c, body.fields);
  const result = await seatWaitlist(db, venueId, id, key, c.get("origin"));
  if (!result.ok) return error(c, result.code);
  const reservation = await getReservation(db, venueId, result.reservationId);
  if (!reservation) return error(c, "reservation_not_found");
  void notifyReservation(db, venueId, result.reservationId, reservation.version, "confirmation");
  void notifyReservation(db, venueId, result.reservationId, reservation.version, "notice");
  return c.json(toApi(reservation, venueId), 200);
});

app.post("/v1/venues/:venueId/waitlist/:id/cancel", async (c) => {
  const venueId = c.req.param("venueId");
  const id = c.req.param("id");
  const body = await checkNoFields(c.req);
  if (!body.ok) return invalidBody(c, body.fields);
  const result = await cancelWaitlist(db, venueId, id, c.req.header("Idempotency-Key") || undefined);
  if (!result.ok) return error(c, result.code);
  const entries = await listWaitlist(db, venueId);
  return c.json({ entries });
});

app.post("/v1/venues/:venueId/reservations/:id/modify", async (c) => {
  const venueId = c.req.param("venueId");
  const id = c.req.param("id");
  const key = c.req.header("Idempotency-Key");
  if (!key) return error(c, "invalid_request");
  const body = checkFields(await c.req.json().catch(() => undefined), MODIFY_FIELDS);
  if (!body.ok) return invalidBody(c, body.fields);
  const { version, notifyGuest, ...fields } = body.value;
  const sent = Object.values(fields).filter((value) => value !== undefined).length;
  if (sent === 0) return error(c, "invalid_request");
  const { tables: tableIds, guest, ...changes } = fields;
  const result = await modifyReservation(
    db,
    venueId,
    id,
    {
      ...changes,
      version,
      tableIds,
      consent: guest?.consent,
      dietaryWithdrawal: changes.dietary === null && sent === 1,
      origin: c.get("origin"),
    },
    key,
  );
  if (result.ok && result.slotOrPartyChanged && notifyGuest !== false) {
    void notifyReservation(db, venueId, result.id, result.version, "confirmation");
  }
  return writeResponse(c, result, venueId);
});

// ADR-0043, C124: only a staff session acknowledges a guest's late notice. A key of any role fails, an admin key too.
app.post("/v1/venues/:venueId/reservations/:id/late/acknowledge", staffSessionOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const id = c.req.param("id");
  const key = c.req.header("Idempotency-Key");
  if (!key) return error(c, "invalid_request");
  const body = checkFields(await c.req.json().catch(() => undefined), ACKNOWLEDGE_LATE_FIELDS);
  if (!body.ok) return invalidBody(c, body.fields);
  return writeResponse(c, await acknowledgeLate(db, venueId, id, body.value.version, key, c.get("origin")), venueId);
});

app.post("/v1/venues/:venueId/reservations/:id/cancel", async (c) => {
  const venueId = c.req.param("venueId");
  const id = c.req.param("id");
  const key = c.req.header("Idempotency-Key");
  if (!key) return error(c, "invalid_request");
  const body = await checkNoFields(c.req);
  if (!body.ok) return invalidBody(c, body.fields);
  const result = await cancelReservation(db, venueId, id, key, c.get("origin"));
  if (!result.ok) return error(c, result.code);
  const reservation = await getReservation(db, venueId, id);
  if (!reservation) return error(c, "reservation_not_found");
  void notifyReservation(db, venueId, id, reservation.version, "cancellation");
  return c.json((await withDietary([reservation], venueId))[0], 200);
});

// The only staff route that returns a self-service token (ADR-0017). The read role is refused by the middleware.
app.post("/v1/venues/:venueId/reservations/:id/self-service-link", async (c) => {
  c.header("Cache-Control", "no-store");
  const key = c.req.header("Idempotency-Key");
  if (!key) return error(c, "invalid_request");
  const result = await reissueLink(db, c.req.param("venueId"), c.req.param("id"), key);
  if (!result.ok) return error(c, result.code);
  return c.json({ selfServiceToken: result.link.token, linkExpiresAt: result.link.expiresAt.toISOString() });
});

app.post("/v1/venues/:venueId/reservations/:id/status", async (c) => {
  const venueId = c.req.param("venueId");
  const id = c.req.param("id");
  const key = c.req.header("Idempotency-Key");
  if (!key) return error(c, "invalid_request");
  const body = checkFields(await c.req.json().catch(() => undefined), STATUS_FIELDS);
  if (!body.ok) return invalidBody(c, body.fields);
  const result = await setStatus(db, venueId, id, body.value.status, key, c.get("origin"));
  return writeResponse(c, result, venueId);
});

// Each rule is one budget per principal and venue, shared by the routes that name it.
const staffReadLimit = (name: "staff_availability" | "staff_search") =>
  rateLimiter.routeRule(name, (c) => JSON.stringify([c.req.param("venueId"), c.get("principal")]));

app.get("/v1/venues/:venueId/reservations/search", staffReadLimit("staff_search"), async (c) => {
  const venueId = c.req.param("venueId");
  const dateStart = c.req.query("dateStart");
  const dateEnd = c.req.query("dateEnd");
  const nightStart = c.req.query("nightStart");
  const nightEnd = c.req.query("nightEnd");
  const statuses = c.req.queries("status");
  let reservations;
  if (nightStart === undefined && nightEnd === undefined) {
    if (!dateStart || !dateEnd || !isDate(dateStart) || !isDate(dateEnd)) return error(c, "invalid_request");
    if (dateEnd > addDays(dateStart, MAX_SEARCH_DAYS)) return error(c, "invalid_request");
    reservations = await searchReservations(db, venueId, dateStart, dateEnd, statuses, MAX_RESERVATIONS_PER_READ + 1);
  } else {
    if (dateStart !== undefined || dateEnd !== undefined) return error(c, "invalid_request");
    if (!nightStart || !nightEnd || !isDate(nightStart) || !isDate(nightEnd)) return error(c, "invalid_request");
    if (nightEnd > addDays(nightStart, MAX_SEARCH_DAYS)) return error(c, "invalid_request");
    reservations = await listByNights(db, venueId, nightStart, nightEnd, statuses, MAX_RESERVATIONS_PER_READ + 1);
  }
  if (reservations.length > MAX_RESERVATIONS_PER_READ) return error(c, "invalid_request");
  return c.json({ reservations: reservations.map((r) => toApi(r, venueId)) });
});

app.get("/v1/venues/:venueId/reservations/:id", async (c) => {
  const venueId = c.req.param("venueId");
  const id = c.req.param("id");
  const reservation = await getReservation(db, venueId, id);
  if (!reservation) return error(c, "reservation_not_found");
  return c.json((await withDietary([reservation], venueId))[0]);
});

app.get("/v1/venues/:venueId/reservations/:id/trace", async (c) => {
  const trace = await getReservationTrace(db, c.req.param("venueId"), c.req.param("id"));
  if (!trace) return error(c, "reservation_not_found");
  return c.json(trace);
});

app.get("/v1/venues/:venueId/reservations", staffReadLimit("staff_search"), async (c) => {
  const venueId = c.req.param("venueId");
  const principal = c.get("principal") as string;
  const reservations = await listByPrincipal(db, venueId, principal);
  return c.json({ reservations: reservations.map((r) => toApi(r, venueId)) });
});

app.get("/v1/venues/:venueId/agenda", async (c) => {
  const venueId = c.req.param("venueId");
  const date = c.req.query("date");
  const night = c.req.query("night");
  if (night !== undefined && date !== undefined) return error(c, "invalid_request");
  const day = night ?? date;
  if (!day || !isDate(day)) return error(c, "invalid_request");
  const reservations =
    night === undefined ? await listByDate(db, venueId, day) : await listByNights(db, venueId, day, addDays(day, 1));
  return c.json({ reservations: await withDietary(reservations, venueId) });
});

// `openapi.yaml`: `limit` is an integer from 1 to 1000 (C11).
const EVENTS_DEFAULT_LIMIT = 100;
const EVENTS_MAX_LIMIT = 1000;

app.get("/v1/venues/:venueId/events", async (c) => {
  const venueId = c.req.param("venueId");
  const cursor = c.req.query("cursor");
  let afterId = 0;
  if (cursor) {
    const prefix = `${venueId}:`;
    if (!cursor.startsWith(prefix)) return error(c, "invalid_request");
    afterId = parseInt(cursor.slice(prefix.length), 10);
    if (Number.isNaN(afterId)) return error(c, "invalid_request");
  }
  const limitRaw = c.req.query("limit") ?? String(EVENTS_DEFAULT_LIMIT);
  const limit = Number(limitRaw);
  if (!/^\d+$/.test(limitRaw) || limit < 1 || limit > EVENTS_MAX_LIMIT) return error(c, "invalid_request");
  const watermark = await getEventsWatermark(db, venueId);
  if (afterId > 0 && watermark > 0 && afterId < watermark) {
    return error(c, "expired_cursor");
  }
  const events = await getEvents(db, venueId, afterId, limit);
  const lastId = events.length > 0 ? events[events.length - 1].id : afterId;
  return c.json({
    events: events.map((e) => ({ ...e, id: String(e.id) })),
    nextCursor: `${venueId}:${lastId}`,
  });
});

app.get("/v1/venues/:venueId/availability", staffReadLimit("staff_availability"), async (c) => {
  const venueId = c.req.param("venueId");
  const date = c.req.query("date");
  const partySizeRaw = c.req.query("partySize");
  if (!date || !isDate(date) || !partySizeRaw) return error(c, "invalid_request");
  const partySize = parseInt(partySizeRaw, 10);
  if (Number.isNaN(partySize) || partySize < 1) return error(c, "invalid_request");
  const availability = await getAvailability(
    db,
    venueId,
    date,
    partySize,
    c.req.query("reservationId"),
    c.req.query("zone"),
    isKeyOrigin(c.get("origin")),
  );
  if (typeof availability === "string") return error(c, availability);
  return c.json({ availability });
});

app.get("/v1/venues/:venueId/availability/explain", staffReadLimit("staff_availability"), async (c) => {
  const venueId = c.req.param("venueId");
  const date = c.req.query("date") ?? "";
  const time = c.req.query("time") ?? "";
  const partySizeRaw = c.req.query("partySize") ?? "";
  const zone = c.req.query("zone");
  if (!isDate(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !/^[1-9]\d*$/.test(partySizeRaw)) {
    return error(c, "invalid_request");
  }
  const explanation = await explainSlot(
    db,
    venueId,
    { date, time, partySize: Number(partySizeRaw), zone, reservationId: c.req.query("reservationId") },
    isKeyOrigin(c.get("origin")),
  );
  if (!explanation) return error(c, "venue_not_found");
  if (typeof explanation === "string") return error(c, explanation);
  return c.json(explanation);
});

app.get("/v1/venues/:venueId/floor", async (c) => {
  const venueId = c.req.param("venueId");
  const date = c.req.query("date");
  const time = c.req.query("time");
  const night = c.req.query("night");
  if ((date !== undefined && !isDate(date)) || (time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) {
    return error(c, "invalid_request");
  }
  if (night !== undefined && (date !== undefined || !isDate(night))) return error(c, "invalid_request");
  const tables = await getFloorPlan(db, venueId, date, time, night);
  return c.json({ tables });
});

app.get("/v1/venues/:venueId/pacing", async (c) => {
  const venueId = c.req.param("venueId");
  const date = c.req.query("date");
  if (!date || !isDate(date)) return error(c, "invalid_request");
  const pacing = await getPacing(db, venueId, date);
  return c.json({ pacing });
});

app.get("/v1/venues/:venueId/floor-items", async (c) => {
  const venueId = c.req.param("venueId");
  const items = await listFloorItems(db, venueId);
  return c.json({ items });
});

app.post("/v1/venues/:venueId/floor-items", adminOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const key = c.req.header("Idempotency-Key");
  if (key !== undefined && (key === "" || key.length > MAX_IDEMPOTENCY_KEY_LENGTH)) return error(c, "invalid_request");
  const input = await parseBody(c.req, FLOOR_ITEM_FIELDS);
  if (!input) return error(c, "invalid_request");
  const result = await addFloorItem(db, venueId, input, key);
  if (!result.ok) return error(c, result.code);
  const items = await listFloorItems(db, venueId);
  return c.json({ items, ...(result.item ? { item: result.item } : {}) }, 201);
});

app.delete("/v1/venues/:venueId/floor-items/:itemId", adminOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const result = await deleteFloorItem(db, venueId, c.req.param("itemId"));
  if (!result.ok) return error(c, result.code);
  const items = await listFloorItems(db, venueId);
  return c.json({ items });
});

app.patch("/v1/venues/:venueId/floor-items/:itemId", adminOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const input = await parseBody(c.req, FLOOR_ITEM_LAYOUT_FIELDS);
  if (!input || Object.values(input).every((v) => v === undefined)) return error(c, "invalid_request");
  const result = await updateFloorItemLayout(db, venueId, c.req.param("itemId"), input);
  if (!result.ok) return error(c, result.code);
  const items = await listFloorItems(db, venueId);
  return c.json({ items });
});

app.get("/v1/venues/:venueId/tables", async (c) => {
  const venueId = c.req.param("venueId");
  const tables = await listTables(db, venueId);
  return c.json({ tables });
});

app.post("/v1/venues/:venueId/tables", adminOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const input = await parseBody(c.req, TABLE_FIELDS);
  if (!input) return error(c, "invalid_request");
  const result = await upsertTable(db, venueId, input);
  if (!result.ok) return error(c, result.code);
  const tables = await listTables(db, venueId);
  return c.json({ tables });
});

app.delete("/v1/venues/:venueId/tables/:tableId", adminOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const result = await deleteTable(db, venueId, c.req.param("tableId"));
  if (!result.ok) return error(c, result.code);
  const tables = await listTables(db, venueId);
  return c.json({ tables });
});

app.patch("/v1/venues/:venueId/tables/:tableId", adminOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const input = await parseBody(c.req, TABLE_LAYOUT_FIELDS);
  if (!input || Object.values(input).every((v) => v === undefined)) return error(c, "invalid_request");
  const result = await updateTableLayout(db, venueId, c.req.param("tableId"), input);
  if (!result.ok) return error(c, result.code);
  const tables = await listTables(db, venueId);
  return c.json({ tables });
});

app.get("/v1/venues/:venueId/services", async (c) => {
  const venueId = c.req.param("venueId");
  const services = await listServices(db, venueId);
  return c.json({ services });
});

app.post("/v1/venues/:venueId/services", adminOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const body = await jsonObject(c);
  if (
    !body ||
    typeof body.name !== "string" ||
    body.name === "" ||
    body.name.length > MAX_SERVICE_PATH_LENGTH ||
    !isClockTime(body.openStart) ||
    !isClockTime(body.openEnd) ||
    !isPartyLimit(body.minPartySize) ||
    !isPartyLimit(body.maxPartySize) ||
    (body.days !== undefined && parseDays(body.days) === null)
  ) {
    return error(c, "invalid_request");
  }
  const upserted = await upsertService(db, venueId, {
    name: body.name,
    openStart: body.openStart,
    openEnd: body.openEnd,
    minPartySize: body.minPartySize,
    maxPartySize: body.maxPartySize,
    days: body.days === undefined ? undefined : (parseDays(body.days) as number[]),
  });
  if (!upserted.ok) return error(c, upserted.code);
  const services = await listServices(db, venueId);
  return c.json({ services });
});

app.delete("/v1/venues/:venueId/services/:name", adminOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const name = c.req.param("name");
  // A very long name is a bad request, not an unknown service. One stored before the bound still deletes.
  if (name.length > MAX_SERVICE_PATH_LENGTH && !(await hasService(db, venueId, name))) {
    return error(c, "invalid_request");
  }
  await deleteService(db, venueId, name);
  const services = await listServices(db, venueId);
  return c.json({ services });
});

app.get("/v1/venues/:venueId/keys", adminOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const keys = await listVenueKeys(db, venueId);
  return c.json({ keys });
});

app.post("/v1/venues/:venueId/keys", adminOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const input = hasQuery(c) ? null : await parseBody(c.req, VENUE_KEY_FIELDS);
  if (!input) return error(c, "invalid_request");
  // A staff session that ended while the body was in flight (removal deletes it) is not a creator: the grant would
  // be stored with no one to revoke it for.
  const creator = await creatorId(c);
  if (creator === null && !c.req.header("apikey")) return error(c, "unauthorized");
  const result = await addVenueKey(db, venueId, input.key, input.principal, input.role, creator);
  if (!result.ok) return error(c, result.code);
  const keys = await listVenueKeys(db, venueId);
  return c.json({ keys }, 201);
});

app.delete("/v1/venues/:venueId/keys", adminOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const input = hasQuery(c) ? null : await parseBody(c.req, VENUE_KEY_REVOKE_FIELDS);
  if (!input) return error(c, "invalid_request");
  const result = await revokeVenueKey(db, venueId, input.hash);
  if (!result.ok) return error(c, result.code);
  const keys = await listVenueKeys(db, venueId);
  return c.json({ keys });
});

app.get("/v1/venues/:venueId/guests", async (c) => {
  const venueId = c.req.param("venueId");
  const limitRaw = c.req.query("limit") ?? "50";
  const limit = Number(limitRaw);
  if (!/^\d+$/.test(limitRaw) || limit < 1 || limit > 200) return error(c, "invalid_request");
  const cursor = c.req.query("cursor");
  let after: GuestCursor | undefined;
  if (cursor) {
    const decoded = decodeGuestCursor(venueId, cursor);
    if (!decoded) return error(c, "invalid_request");
    after = decoded;
  }
  const page = await listGuests(db, venueId, {
    contact: c.req.query("contact"),
    namePrefix: c.req.query("name"),
    after,
    limit,
  });
  return c.json({
    guests: page.guests,
    nextCursor: page.next ? encodeGuestCursor(venueId, page.next) : null,
  });
});

app.get("/v1/venues/:venueId/guests/:guestId", async (c) => {
  const guest = await getGuest(db, c.req.param("venueId"), c.req.param("guestId"));
  if (!guest) return error(c, "guest_not_found");
  return c.json(guest);
});

app.post("/v1/venues/:venueId/guests/:guestId/merge", adminOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const key = c.req.header("Idempotency-Key");
  if (!key) return error(c, "invalid_request");
  const body = await c.req.json().catch(() => null);
  if (typeof body?.intoGuestId !== "string" || body.intoGuestId === "") {
    return error(c, "invalid_request");
  }
  const result = await mergeGuest(db, venueId, c.req.param("guestId"), body.intoGuestId, key, c.get("principal"));
  return guestResponse(c, result, venueId);
});

app.post("/v1/venues/:venueId/guests/:guestId/unmerge", adminOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const result = await unmergeGuest(db, venueId, c.req.param("guestId"), c.get("principal"));
  return guestResponse(c, result, venueId);
});

async function guestResponse(c: any, result: GuestWrite, venueId: string) {
  if (!result.ok) return error(c, result.code);
  const guest = await getGuest(db, venueId, result.guestId);
  if (!guest) return error(c, "guest_not_found");
  return c.json(guest);
}

async function writeResponse(c: any, result: any, venueId: string) {
  if (!result.ok) return result.fields ? invalidBody(c, result.fields) : error(c, result.code);
  const reservation = await getReservation(db, venueId, result.id);
  if (!reservation) return error(c, "reservation_not_found");
  return c.json((await withDietary([reservation], venueId))[0], 200);
}

/**
 * The answers that carry `dietary` (ADR-0027, decision 7): get, the agenda, and the reservation a create, walk-in,
 * modify, cancel or status returns. Every other answer is `toApi` alone, which never copies it.
 */
async function withDietary(reservations: Reservation[], venueId: string) {
  const views = await dietaryViews(db, venueId, reservations.map((r) => r.dietary));
  return reservations.map((r, i) => ({ ...toApi(r, venueId), ...(views[i] ? { dietary: views[i] } : {}) }));
}

function toApi(reservation: Reservation, venueId: string) {
  return {
    id: reservation.id,
    venueId,
    date: reservation.date,
    time: reservation.time,
    serviceDate: reservation.serviceDate,
    service: reservation.service,
    zone: reservation.zone,
    partySize: reservation.partySize,
    status: reservation.status,
    version: reservation.version,
    bookedVia: reservation.bookedVia,
    basis: reservation.basis,
    ownerPrincipal: reservation.ownerPrincipal,
    guest: {
      name: reservation.guestName || undefined,
      contact: reservation.guestContact || undefined,
      guestId: reservation.guestId ?? undefined,
      consent: reservation.consent,
      consentRecordedAt: reservation.consentRecordedAt ?? undefined,
    },
    rating: reservation.rating ?? null,
    ratingRecordedAt: reservation.ratingRecordedAt ?? null,
    commentary: reservation.commentary,
    reconfirmation: reservation.reconfirmation,
    reconfirmationRecordedAt: reservation.reconfirmationRecordedAt ?? null,
    lateMinutes: reservation.lateMinutes,
    lateReportedAt: reservation.lateReportedAt,
    lateAcknowledgedAt: reservation.lateAcknowledgedAt,
    guestLocale: reservation.guestLocale ?? null,
    tables: reservation.tableIds,
  };
}

function error(c: any, code: ErrorCode) {
  return c.json(errorBody(code), ERRORS[code].status);
}

function invalidBody(c: any, fields: FieldProblem[]) {
  return c.json(invalidBodyError(fields), ERRORS.invalid_request.status);
}

app.get("/v1/venues/:venueId/config", async (c) => {
  const venueId = c.req.param("venueId");
  const config = await getConfig(db, venueId);
  if (!config) return error(c, "venue_not_found");
  return c.json(config);
});

app.put("/v1/venues/:venueId/config", adminOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const body = await jsonObject(c);
  if (!body) return error(c, "invalid_request");
  if (body.phoneCountry != null && !toCountryCode(body.phoneCountry)) {
    return error(c, "invalid_request");
  }
  const turnTimes = body.turnTimes === undefined ? undefined : parseTurnTimes(body.turnTimes);
  if (turnTimes === null) return error(c, "invalid_request");
  if (body.overbookingCeiling !== undefined && !isCeiling(body.overbookingCeiling)) {
    return error(c, "invalid_request");
  }
  const blockedDates = body.blockedDates === undefined ? undefined : parseBlockedDates(body.blockedDates);
  if (blockedDates === null) return error(c, "invalid_request");
  if (body.maxAdvanceDays != null && !isMaxAdvanceDays(body.maxAdvanceDays)) return error(c, "invalid_request");
  if (body.dayChangeTime !== undefined && !isDayChangeTime(body.dayChangeTime)) return error(c, "invalid_request");
  if (body.maxActivePerGuestPerDay != null && !isMaxActivePerGuest(body.maxActivePerGuestPerDay)) {
    return error(c, "invalid_request");
  }
  // C115: only the three choices. `null` is not "never chose": it fails like any other value.
  if (body.notificationsChoice !== undefined && !isNotificationsChoice(body.notificationsChoice)) {
    return error(c, "invalid_request");
  }
  // The range is checked against the stored value inside the save (C111).
  if (body.retentionDays !== undefined && !Number.isInteger(body.retentionDays)) return error(c, "invalid_request");
  if (body.blockingYears !== undefined && !Number.isInteger(body.blockingYears)) return error(c, "invalid_request");
  if (body.slotIntervalMinutes !== undefined && !isSlotInterval(body.slotIntervalMinutes)) {
    return error(c, "invalid_request");
  }
  const result = await setConfig(db, venueId, {
    enabled: body.enabled,
    noticeAddress: body.noticeAddress,
    notificationsEnabled: typeof body.notificationsEnabled === "boolean" ? body.notificationsEnabled : undefined,
    notificationsChoice: body.notificationsChoice,
    resendApiKey: typeof body.resendApiKey === "string" ? body.resendApiKey : undefined,
    fromEmail: typeof body.fromEmail === "string" ? body.fromEmail : undefined,
    slotIntervalMinutes: body.slotIntervalMinutes,
    leadTimeMinutes: isPosInt(body.leadTimeMinutes) ? body.leadTimeMinutes : undefined,
    lastSeatingOffsetMinutes: isPosInt(body.lastSeatingOffsetMinutes)
      ? body.lastSeatingOffsetMinutes
      : undefined,
    phoneCountry: body.phoneCountry === null ? null : toCountryCode(body.phoneCountry) ?? undefined,
    turnTimes,
    overbookingCeiling: body.overbookingCeiling,
    maxAdvanceDays: body.maxAdvanceDays,
    maxActivePerGuestPerDay: body.maxActivePerGuestPerDay,
    blockedDates,
    dayChangeTime: body.dayChangeTime,
    retentionDays: body.retentionDays,
    blockingYears: body.blockingYears,
  }, await creatorId(c));
  if (!result.ok) return error(c, result.code);
  return c.json({ ...result.config, warnings: result.warnings });
});

// C115: only a staff session of an admin confirms what guest email goes out with. No key of any role does, and no MCP tool.
app.post("/v1/venues/:venueId/config/email-identity", adminOnly, async (c) => {
  const staffUserId = await creatorId(c);
  if (staffUserId === null) return error(c, "forbidden");
  const body: unknown = await c.req.json().catch(() => null);
  if (typeof body !== "object" || body === null || Array.isArray(body)) return error(c, "invalid_request");
  const keys = Object.keys(body);
  const { digest } = body as Record<string, unknown>;
  if (keys.length !== 1 || typeof digest !== "string") return error(c, "invalid_request");
  const result = await confirmEmailIdentity(db, c.req.param("venueId"), staffUserId, digest);
  if (!result.ok) return error(c, result.code);
  return c.json(result.config);
});

app.get("/v1/venues/:venueId/public-profile", async (c) => {
  const profile = await getProfile(db, c.req.param("venueId"));
  if (!profile) return error(c, "venue_not_found");
  return c.json(profile);
});

app.put("/v1/venues/:venueId/public-profile", adminOnly, async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return error(c, "invalid_request");
  }
  const input = parseProfileInput(body);
  if (!input) return error(c, "invalid_request");
  const result = await setProfile(db, c.req.param("venueId"), input);
  if (!result.ok) return error(c, result.code);
  return c.json(result.profile);
});

/** The online booking settings with the venue's uploaded logo and what an upload takes (C117, C119). */
async function withLogo<T extends object>(settings: T, venueId: string) {
  return { ...settings, logo: await getLogo(db, venueId, linkOrigin), logoUpload: logoUpload(linkOrigin) };
}

app.get("/v1/venues/:venueId/online-booking", async (c) => {
  const venueId = c.req.param("venueId");
  const settings = await getOnlineBooking(db, venueId);
  if (!settings) return error(c, "venue_not_found");
  return c.json(await withLogo(settings, venueId));
});

app.put("/v1/venues/:venueId/online-booking", adminOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const body = await c.req.json().catch(() => null);
  const input = parseOnlineBookingInput(body);
  if (!input) return error(c, "invalid_request");
  const result = await setOnlineBooking(db, venueId, input);
  if (!result.ok) return error(c, result.code);
  return c.json(await withLogo({ ...result.settings, warnings: result.warnings }, venueId));
});

app.post("/v1/venues/:venueId/online-booking/rotate-key", adminOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const result = await rotateBookingKey(db, venueId);
  if (!result.ok) return error(c, result.code);
  return c.json(await withLogo(result.settings, venueId));
});

// ADR-0042: only the staff session of a venue admin writes the logo. The body is the image itself, up to 200 KB.
const logoBodyLimit = bodyLimit({ maxSize: LOGO_MAX_BYTES, onError: (c) => error(c, "logo_too_large") });

app.put(
  "/v1/venues/:venueId/online-booking/logo",
  adminOnly,
  staffSessionOnly,
  // Charged here, not in the global limiter, so only the venue admin's own session spends the venue's budget.
  rateLimiter.routeRule("logo_write", (c) => `venue:${c.req.param("venueId")}`),
  async (c, next) => {
    if (!logoUpload(linkOrigin).uploadAvailable) return error(c, "logo_upload_unavailable");
    return logoBodyLimit(c, next);
  },
  async (c) => {
    const key = c.req.header("Idempotency-Key");
    if (!key) return error(c, "invalid_request");
    const read = readLogo(new Uint8Array(await c.req.arrayBuffer()), c.req.header("content-type"));
    if (!read.ok) return error(c, read.code);
    const result = await setLogo(db, c.req.param("venueId"), key, read.image, linkOrigin);
    if (!result.ok) return error(c, result.code);
    return c.json({ logo: result.logo });
  },
);

app.delete("/v1/venues/:venueId/online-booking/logo", adminOnly, staffSessionOnly, async (c) => {
  const key = c.req.header("Idempotency-Key");
  if (!key) return error(c, "invalid_request");
  const result = await removeLogo(db, c.req.param("venueId"), key);
  if (!result.ok) return error(c, result.code);
  return c.json({ logo: null, version: result.version });
});

app.get("/v1/venues/:venueId/webhooks", async (c) => {
  if (c.get("role") === "read") return error(c, "forbidden");
  const webhooks = await listWebhooks(db, c.req.param("venueId"));
  return c.json({ webhooks });
});

app.post("/v1/venues/:venueId/webhooks", async (c) => {
  const venueId = c.req.param("venueId");
  const body = await c.req.json().catch(() => null);
  if (typeof body?.url !== "string") return error(c, "invalid_request");
  const result = await createWebhook(
    db,
    venueId,
    body.url,
    webhookPolicyFromEnv(),
    await creatorId(c),
  );
  if (!result.ok) return error(c, result.code);
  return c.json(result.webhook, 201);
});

app.delete("/v1/venues/:venueId/webhooks/:webhookId", async (c) => {
  const venueId = c.req.param("venueId");
  const deleted = await deleteWebhook(db, venueId, c.req.param("webhookId"));
  if (!deleted) return error(c, "webhook_not_found");
  const webhooks = await listWebhooks(db, venueId);
  return c.json({ webhooks });
});

app.post("/v1/venues/:venueId/erasure", adminOnly, async (c) => {
  const venueId = c.req.param("venueId");
  const body = await jsonObject(c);
  const optionalString = (value: unknown) => value === undefined || typeof value === "string";
  if (!body || !optionalString(body.guestId) || !optionalString(body.principal)) return error(c, "invalid_request");
  const result = await erase(db, venueId, body.guestId, body.principal, c.get("principal") as string, c.get("origin"));
  return c.json(result);
});

/** The body as a JSON object, or null when it is missing, not JSON, or not an object. */
async function jsonObject(c: any): Promise<Record<string, any> | null> {
  const body: unknown = await c.req.json().catch(() => null);
  return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, any>) : null;
}

async function sessionUser(c: any) {
  const result = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!result?.user) return null;
  await recordSandboxUse(db, { userId: result.user.id });
  return result.user;
}

// The staff member behind a request, or null when a key made it. Only a
// session names a person, so a key's creations stay unattributed.
/** The key routes take no query parameter: a key in a URL ends up in logs (C81). */
function hasQuery(c: any): boolean {
  return Object.keys(c.req.queries()).length > 0;
}

async function creatorId(c: any): Promise<string | null> {
  if (c.req.header("apikey")) return null;
  return (await sessionUser(c))?.id ?? null;
}

async function authorizeAdmin(c: any): Promise<{ principal: string } | Response> {
  const key = c.req.header("apikey");
  if (!key) return error(c, "unauthorized");
  const admin = await authenticateAdmin(db, key);
  if (!admin.ok) {
    return admin.reason === "unauthorized"
      ? error(c, "unauthorized")
      : error(c, "forbidden");
  }
  return { principal: admin.principal };
}

function isRole(value: unknown): value is "read" | "write" | "admin" {
  return value === "read" || value === "write" || value === "admin";
}

function isDate(value: string): boolean {
  return isCalendarDate(value);
}

function isPartyLimit(value: unknown): boolean {
  return value === undefined || value === null || (Number.isInteger(value) && (value as number) >= 1);
}

function isCeiling(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1000;
}

function isPosInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export default app;
