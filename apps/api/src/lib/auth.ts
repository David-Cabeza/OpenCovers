import { createCimdClientDiscovery } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { oauthProvider, type OAuthOptions } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { magicLink } from "better-auth/plugins";
import { db } from "../db/client";
import {
  betterAuthSchema,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
  user,
  venueMemberships,
} from "../db/schema";
import { and, eq, exists, lt } from "drizzle-orm";
import { admissionFor, admissionForEmail, DemoRefusal, REFUSALS, type Refusal } from "../demo/admission";
import { isDisposableEmail } from "../demo/disposable";
import { normalizeEmail } from "../demo/normalize";
import { magicLinkChallenges, type MagicLinkChallenges } from "../demo/magic-link-challenge";
import { provisionSandbox } from "../demo/provision";
import { demoSettings, type DemoSettings } from "../demo/settings";
import { deleteSandboxlessAccount } from "../demo/cleanup";
import { noteStoredPassword, refuseSessionOfReplacedPassword, storeChangedPassword } from "./auth-password";
import { authSecretFromEnv } from "./startup-secrets";
import {
  INVITATION_TOKEN_HEADER,
  claimForSignup,
  grantClaimedInvitation,
} from "./invitations";
import {
  ACCESS_TOKEN_TTL_S,
  AUTHORIZATION_CODE_TTL_S,
  MCP_SCOPES,
  OFFLINE_ACCESS,
  REFRESH_TOKEN_TTL_S,
  GRANT_TTL_S,
  mcpRemoteEnabled,
  mcpResourceUri,
} from "./mcp-remote";
import { loggable } from "./loggable";
import { deleteOAuthGrants } from "./oauth-grants";
import { buildMagicLinkEmail, sendEmail } from "./mailer";
import { LOCALE_CODES } from "./online-booking";
import { trustProxyFromEnv } from "./rate-limit";
import { decideSignup, isCreator, signupMode } from "./signup";

function invitationToken(
  context: { headers?: Headers; request?: Request } | null,
): string | null {
  const value = (context?.headers ?? context?.request?.headers)?.get(INVITATION_TOKEN_HEADER);
  return value ? value : null;
}

const baseURL = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";

export const mcpRemote = mcpRemoteEnabled();

// ADR-0014: only the instance owner registers clients, and grants live in our own tables.
// These plugin routes would let any signed-in person manage clients or consents.
const OAUTH_CLOSED_PATHS = [
  "/oauth2/register",
  "/oauth2/create-client",
  "/oauth2/get-client",
  "/oauth2/get-clients",
  "/oauth2/public-client",
  "/oauth2/public-client-prelogin",
  "/oauth2/update-client",
  "/oauth2/client/rotate-secret",
  "/oauth2/delete-client",
  "/oauth2/get-consent",
  "/oauth2/get-consents",
  "/oauth2/update-consent",
  "/oauth2/delete-consent",
];

const LOGIN_PAGE = "/";

export function oauthProviderOptions(resource: string) {
  return {
    // offline_access only asks for a refresh token. The metadata lists the two scopes that reach the API.
    scopes: [...MCP_SCOPES, OFFLINE_ACCESS] as string[],
    advertisedMetadata: { scopes_supported: [...MCP_SCOPES] },
    grantTypes: ["authorization_code", "refresh_token"],
    // Opaque access tokens, so every call reads the token row and revocation is immediate.
    disableJwtPlugin: true,
    storeTokens: "hashed",
    accessTokenExpiresIn: ACCESS_TOKEN_TTL_S,
    refreshTokenExpiresIn: REFRESH_TOKEN_TTL_S,
    refreshTokenReuseInterval: 0,
    codeExpiresIn: AUTHORIZATION_CODE_TTL_S,
    allowDynamicClientRegistration: false,
    // Only the instance owner (the first-user mark) creates a client. Nobody reads, changes or deletes one this way.
    clientPrivileges: async ({ action, user }) => action === "create" && user !== undefined && isCreator(db, user.id),
    // The configured resource is seeded without this. The owner may name it on a new client, and nothing else is managed here.
    resourcePrivileges: async ({ action, user }) => action === "link" && user !== undefined && isCreator(db, user.id),
    resources: [{ identifier: resource, name: "OpenCovers MCP", accessTokenTtl: ACCESS_TOKEN_TTL_S }],
    clientRegistrationDefaultResources: [resource],
    loginPage: LOGIN_PAGE,
    consentPage: "/oauth/consent",
  } satisfies OAuthOptions<string[]>;
}

/** The metadata document transport: HTTPS only, every DNS answer public, the socket pinned to the checked address. */
export const metadataFetcher: typeof fetchClientMetadataResource = fetchClientMetadataResource;

/**
 * Client ID Metadata Documents (ADR-0014), with one rule on top of the plugin: a document becomes a client row only
 * for a signed-in person who is a member of a venue. A request without a session never fetches a new document, so it neither writes rows nor
 * spends the plugin's fetch budget. On the authorization page it is sent to sign in first, and the page sends the
 * person back to the same authorization URL afterwards.
 */
function signedInMetadataDocuments(fetcher: typeof fetchClientMetadataResource) {
  const discovery = createCimdClientDiscovery({ fetchClientMetadataResource: fetcher, metadataProfile: "mcp-2026-07-28" });
  return {
    ...discovery,
    resolve: async (...[ctx, clientId, existing]: Parameters<typeof discovery.resolve>) => {
      if (existing) return discovery.resolve(ctx, clientId, existing);
      const session = await getSessionFromCtx(ctx);
      if (session && (await hasMembership(session.user.id))) return discovery.resolve(ctx, clientId, existing);
      if (session) return null;
      if (ctx.path === "/oauth2/authorize") {
        throw ctx.redirect(`${LOGIN_PAGE}?${new URLSearchParams(ctx.query as Record<string, string>)}`);
      }
      return null;
    },
  };
}

function oauthPlugins(fetcher: typeof fetchClientMetadataResource) {
  return [
    oauthProvider({
      ...oauthProviderOptions(mcpResourceUri(baseURL)),
      extensions: [{ clientDiscovery: signedInMetadataDocuments(fetcher) }],
    }),
  ];
}

/** ADR-0014: PKCE and consent hold for every client. The database refuses such a row too (migration 0048). */
function refuseUnsafeClient(path: string, body: unknown) {
  if (path !== "/admin/oauth2/create-client" && path !== "/oauth2/create-client") return;
  const fields = (body ?? {}) as { skip_consent?: unknown; require_pkce?: unknown };
  if (fields.skip_consent === true || fields.require_pkce === false) {
    throw new APIError("BAD_REQUEST", {
      error: "invalid_client_metadata",
      error_description: "Every client requires PKCE and consent.",
    });
  }
}

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

const AUTHORIZE_SCOPES = new Set<string>([...MCP_SCOPES, OFFLINE_ACCESS]);

function oauthRefusal(error: string, description: string) {
  return { error, description };
}

/**
 * ADR-0014 rules the plugin does not apply by default, checked before the request reaches it: a scope that names at
 * least one API scope and nothing outside ours, a resource that is the MCP endpoint, and no `prompt=none`, because the
 * consent screen is shown on every authorization and so can never be skipped.
 */
function authorizeRequestRefusal(params: Record<string, unknown>, resource: string) {
  const scope = params.scope;
  const scopes = typeof scope === "string" ? scope.split(" ").filter(Boolean) : [];
  if (scopes.length === 0 || !scopes.every((s) => AUTHORIZE_SCOPES.has(s)) || !scopes.some((s) => s !== OFFLINE_ACCESS)) {
    return oauthRefusal("invalid_scope", `scope must name opencovers:read or opencovers:write, and only those and ${OFFLINE_ACCESS}`);
  }
  const resources = ([] as unknown[]).concat(params.resource ?? []);
  if (resources.length === 0 || !resources.every((r) => r === resource)) {
    return oauthRefusal("invalid_target", `resource must be ${resource}`);
  }
  const prompt = typeof params.prompt === "string" ? params.prompt.split(" ") : [];
  if (prompt.includes("none")) return oauthRefusal("consent_required", "consent is required on every authorization");
  return null;
}

/** Whether the person holds a membership in any venue. An account with none has nothing an agent could act on. */
async function hasMembership(userId: string): Promise<boolean> {
  const rows = await db
    .select({ venueId: venueMemberships.venueId })
    .from(venueMemberships)
    .where(eq(venueMemberships.userId, userId))
    .limit(1);
  return rows.length > 0;
}

/**
 * Where an authorization error may go. RFC 6749 section 4.1.2.1: only to a redirect URI registered for the client,
 * else to the server's error page. A client that is not stored yet (a metadata document never fetched) gets the
 * error page, so a refused request never fetches a document.
 */
async function authorizeErrorUrl(ctx: HookContext, params: Record<string, unknown>, error: string, description: string) {
  const { client_id: clientId, redirect_uri: redirectUri, state } = params;
  let target: URL | null = null;
  if (typeof clientId === "string" && typeof redirectUri === "string") {
    const [client] = await db
      .select({ redirectUris: oauthClient.redirectUris, disabled: oauthClient.disabled })
      .from(oauthClient)
      .where(eq(oauthClient.clientId, clientId))
      .limit(1);
    if (client && !client.disabled && client.redirectUris.includes(redirectUri)) {
      target = new URL(redirectUri);
      if (typeof state === "string") target.searchParams.set("state", state);
      target.searchParams.set("iss", ctx.context.baseURL.replace(/\/$/, ""));
    }
  }
  target ??= new URL(`${ctx.context.baseURL}/error`);
  target.searchParams.set("error", error);
  target.searchParams.set("error_description", description);
  return target.toString();
}

/** Answers as the plugin does: JSON for a browser fetch, else a 302. */
function redirectTo(ctx: HookContext, url: string) {
  const fetchRequest = ctx.request?.headers.get("sec-fetch-mode") === "cors";
  if (fetchRequest || ctx.headers?.get("accept")?.includes("application/json")) return ctx.json({ redirect: true, url });
  throw ctx.redirect(url);
}

/**
 * The before hook for the authorization and consent endpoints (ADR-0014). The consent endpoint, and the plugin's
 * continue endpoint, call the authorization endpoint again through the hooks, with the request that reached them.
 * Only the browser's own authorization request gets `prompt=consent` added. Added to every call, it would send the
 * approved consent back to the consent screen.
 */
/**
 * The calls that end the person's sessions or change the credential they proved: sign out everywhere, sign out the
 * other sessions, and a password change. Each takes their OAuth grants with it (see revokeOAuthGrants).
 */
const REVOKES_OAUTH_GRANTS = new Set(["/revoke-sessions", "/revoke-other-sessions", "/change-password"]);

/**
 * "Sign out everywhere" (Better Auth's revoke-sessions) deletes the person's sessions, but the plugin keeps refresh
 * tokens issued with offline_access by design, and a deleted session only nulls a token's session_id. An agent they
 * connected would keep refreshing for ever. Their tokens and consents go first, in one transaction: if the sessions
 * are not deleted afterwards the person only has to connect the agent again. The same holds for signing out the other
 * sessions and for changing the password: a grant is not tied to one session, so it cannot be told apart from the
 * ones being ended, and a changed credential should not leave an agent signed in on the old one.
 */
async function revokeOAuthGrants(ctx: HookContext) {
  const session = await getSessionFromCtx(ctx);
  if (!session) return;
  const userId = session.user.id;
  await db.transaction((tx) => deleteOAuthGrants(tx, userId));
}

/**
 * ADR-0014: a grant ends 90 days after the approval. The plugin only dates each refresh token from its own issue, so
 * rotation would keep one alive for ever. Before the token endpoint answers, the grants past their time are deleted,
 * and the plugin then refuses their refresh tokens as unknown. A new approval moves the consent's `updatedAt`.
 */
async function endExpiredGrants() {
  const cutoff = new Date(Date.now() - GRANT_TTL_S * 1000);
  await db.transaction(async (tx) => {
    // Access tokens first: they reference refresh tokens.
    for (const table of [oauthAccessToken, oauthRefreshToken]) {
      await tx.delete(table).where(
        exists(
          tx.select({ id: oauthConsent.id }).from(oauthConsent).where(
            and(eq(oauthConsent.userId, table.userId), eq(oauthConsent.clientId, table.clientId), lt(oauthConsent.updatedAt, cutoff)),
          ),
        ),
      );
    }
    await tx.delete(oauthConsent).where(lt(oauthConsent.updatedAt, cutoff));
  });
}

async function oauthRules(ctx: HookContext, resource: string) {
  if (ctx.path !== "/oauth2/authorize" && ctx.path !== "/oauth2/consent") return;
  const session = await getSessionFromCtx(ctx);
  if (ctx.path === "/oauth2/consent") {
    if (session && !(await hasMembership(session.user.id))) {
      throw new APIError("FORBIDDEN", { error: "access_denied", error_description: "The account is a member of no venue." });
    }
    return;
  }
  const requestPath = ctx.request ? new URL(ctx.request.url).pathname : "/oauth2/authorize";
  const direct = requestPath.endsWith("/oauth2/authorize");
  const fromBody = direct && ctx.request?.method === "POST";
  const params = { ...((fromBody ? ctx.body : ctx.query) ?? {}) } as Record<string, unknown>;
  const refused = authorizeRequestRefusal(params, resource);
  if (refused) return redirectTo(ctx, await authorizeErrorUrl(ctx, params, refused.error, refused.description));
  if (session && !(await hasMembership(session.user.id))) {
    return redirectTo(ctx, await authorizeErrorUrl(ctx, params, "access_denied", "The account is a member of no venue."));
  }
  if (!direct) return;
  // Consent is never skipped because an earlier one exists: prompt=consent makes the plugin show the screen.
  const prompt = typeof params.prompt === "string" ? params.prompt.split(" ").filter(Boolean) : [];
  if (prompt.includes("consent")) return;
  return { context: { [fromBody ? "body" : "query"]: { ...params, prompt: [...prompt, "consent"].join(" ") } } };
}

/** The browser origins that may sign in and send cookie-authenticated writes (lib/staff-origin.ts). */
export const trustedOrigins = [
  baseURL,
  ...(process.env.TRUSTED_ORIGINS?.split(",").filter(Boolean) ?? [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
  ]),
];

export function magicLinkEmail(locale: string, url: string): { subject: string; text: string; html: string } {
  const { subject, text, html } = buildMagicLinkEmail(locale, url);
  return { subject, text, html };
}

/** The language of the mail: the first supported language of Accept-Language, else English. */
function mailLocale(headers: Headers | undefined): string {
  const first = headers?.get("accept-language")?.split(",")[0]?.split(";")[0]?.trim().toLowerCase().slice(0, 2) ?? "";
  return LOCALE_CODES.includes(first) ? first : "en";
}

/** Google's `email_verified` claim must be true: an unverified address proves nothing about who holds the inbox. */
export function requireVerifiedGoogleEmail(profile: { email_verified?: boolean }): Record<string, never> {
  if (profile.email_verified !== true) {
    throw new APIError("FORBIDDEN", {
      code: "EMAIL_NOT_VERIFIED",
      message: "Your Google account has no verified email address.",
    });
  }
  return {};
}

/** The columns of `account` that hold what Google's token endpoint returned. */
const OAUTH_TOKEN_FIELDS = [
  "accessToken",
  "refreshToken",
  "idToken",
  "accessTokenExpiresAt",
  "refreshTokenExpiresAt",
  "scope",
] as const;

/**
 * Google only proves who signs in, so an account row keeps the Google user id and never Google's tokens. Better Auth
 * writes them on the first sign-in, on a link to an existing user and on every later sign-in (and on a token refresh,
 * if a row still held one). Each of those writes passes here: when it carries a token, all of them are stored as null.
 * A password account never carries one, so it is untouched.
 */
function withoutOAuthTokens(data: Partial<Record<(typeof OAUTH_TOKEN_FIELDS)[number], unknown>>) {
  if (OAUTH_TOKEN_FIELDS.every((field) => data[field] == null)) return;
  return { data: Object.fromEntries(OAUTH_TOKEN_FIELDS.map((field) => [field, null])) };
}

const CHALLENGE_MESSAGES = {
  CHALLENGE_REQUIRED: "Solve the sign-in challenge first. Ask POST /api/demo/magic-link-challenge for one.",
  CHALLENGE_INVALID:
    "The sign-in challenge is wrong, expired, already used or was issued for another address. Ask for a new one.",
} as const;

const DISPOSABLE = {
  code: "DISPOSABLE_EMAIL",
  message: "Disposable email addresses are not accepted. Use your own address.",
} as const;

function refusal(reason: Refusal): APIError {
  const status = reason === "busy" ? "TOO_MANY_REQUESTS" : reason === "invalid_address" ? "BAD_REQUEST" : "FORBIDDEN";
  return new APIError(status, REFUSALS[reason]);
}

/** Better Auth's own lines: the reason without the value it is about, and of the details only errors, through `loggable`. */
function logAuth(level: "debug" | "info" | "warn" | "error", message: string, ...details: unknown[]) {
  const line = `[Better Auth] ${message.replace(/^(Invalid \w+|Failed query): .*/s, "$1")}`;
  console[level](line, ...details.filter((detail) => detail instanceof Error).map(loggable));
}

export interface AuthDeps {
  /** Delivers the magic link mail. Default: Resend through `sendEmail`. A test passes a capture. */
  sendMail?: (to: string, subject: string, text: string, html?: string) => Promise<void>;
  /** The magic link challenge issuer and checker. Default: the process-wide one. A test passes one with its own clock. */
  challenges?: () => MagicLinkChallenges;
  /** The Client ID Metadata Document transport. Default: `metadataFetcher`. A test passes a stub. */
  fetchMetadata?: typeof fetchClientMetadataResource;
  /**
   * Better Auth's Origin and CSRF check. Default: the library's, which skips the check under a test runner
   * (NODE_ENV=test). A test passes false to keep the check on.
   */
  disableOriginCheck?: boolean;
}

/**
 * The account system. `settings` decides whether this is the hosted demo (ADR-0022): with it off, the instance is
 * exactly what it was before the demo existed. Exported as a factory so a test can build the demo variant.
 */
export function createAuth(settings: DemoSettings, deps: AuthDeps = {}) {
  const challenges = deps.challenges ?? magicLinkChallenges;
  const demo = settings.enabled;

  async function onSession(session: { userId: string }) {
    const [account] = await db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, session.userId))
      .limit(1);
    if (!account) return;
    try {
      await provisionSandbox(db, session.userId);
    } catch (error) {
      if (error instanceof DemoRefusal) {
        // The demo is full, or this address already has a sandbox under another spelling. Leave no account behind,
        // unless it already owns a sandbox (a returning visitor never gets here).
        await deleteSandboxlessAccount(db, session.userId);
        throw refusal(error.reason);
      }
      // The sign-in stands. The next one builds the sandbox again, because provisioning is idempotent.
      console.error("demo sandbox provisioning failed", loggable(error));
    }
  }

  return betterAuth({
    secret: authSecretFromEnv(),
    baseURL,
    database: drizzleAdapter(db, { provider: "pg", schema: betterAuthSchema }),
    emailAndPassword: { enabled: !demo },
    // lib/rate-limit.ts limits /api/auth. Better Auth's own limiter would answer a second 429 in another shape.
    rateLimit: { enabled: false },
    logger: { log: logAuth },
    // An unexpected error goes on to the app's own handler, which logs it through `loggable`.
    onAPIError: { throw: true },
    user: {
      additionalFields: {
        firstSignup: {
          type: "boolean",
          required: false,
          defaultValue: false,
          input: false,
          returned: false,
        },
      },
    },
    ...(demo
      ? {
          socialProviders: settings.google
            ? {
                google: {
                  clientId: settings.google.clientId,
                  clientSecret: settings.google.clientSecret,
                  mapProfileToUser: requireVerifiedGoogleEmail,
                },
              }
            : undefined,
        }
      : {}),
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        await noteStoredPassword(ctx);
        if (mcpRemote) {
          if (REVOKES_OAUTH_GRANTS.has(ctx.path)) await revokeOAuthGrants(ctx);
          if (ctx.path === "/oauth2/token") await endExpiredGrants();
          refuseUnsafeClient(ctx.path, ctx.body);
          const answer = await oauthRules(ctx, mcpResourceUri(baseURL));
          if (answer) return answer;
        }
        if (!demo || ctx.path !== "/sign-in/magic-link") return;
        const email = (ctx.body as { email?: unknown } | undefined)?.email;
        // A body with no usable address never reaches the limits or the mailer (audit F3c).
        if (typeof email !== "string" || normalizeEmail(email) === null) throw refusal("invalid_address");
        if (isDisposableEmail(email)) throw new APIError("BAD_REQUEST", DISPOSABLE);
        // ADR-0022, decision 8(a). The answer never depends on whether the address has an account.
        const challenge = challenges().check(email, ctx.headers ?? undefined);
        if (challenge) throw new APIError("BAD_REQUEST", { code: challenge, message: CHALLENGE_MESSAGES[challenge] });
        const refused = await admissionForEmail(db, email);
        if (refused) throw refusal(refused);
      }),
    },
    plugins: [
      ...(demo
        ? [
          magicLink({
            // The token in the database is a hash, so a read of `verification` yields no usable link (audit F13).
            storeToken: "hashed",
            sendMagicLink: async ({ email, url }, context) => {
              const { subject, text, html } = magicLinkEmail(mailLocale(context?.headers ?? context?.request?.headers), url);
              if (deps.sendMail) return deps.sendMail(email, subject, text, html);
              // Never log the link: whoever reads the log would sign in as the visitor.
              if (!settings.mailConfigured) {
                console.warn("demo magic link not delivered: set RESEND_API_KEY and RESEND_FROM_EMAIL");
                return;
              }
              await sendEmail("", "", email, subject, text, html);
            },
          }),
        ]
        : []),
      ...(mcpRemote ? oauthPlugins(deps.fetchMetadata ?? metadataFetcher) : []),
    ],
    disabledPaths: mcpRemote ? OAUTH_CLOSED_PATHS : [],
    databaseHooks: {
      user: {
        create: {
          before: async (account, context) => {
            if (demo) {
              if (isDisposableEmail(account.email)) throw new APIError("BAD_REQUEST", DISPOSABLE);
              // Before the account exists, for the magic link and for Google alike: one sandbox per normalized
              // address, and the caps (audit F4). provisionSandbox checks again under its lock.
              const normalized = normalizeEmail(account.email);
              if (normalized === null) throw refusal("invalid_address");
              const refused = await admissionFor(db, normalized, null);
              if (refused) throw refusal(refused);
              return { data: { firstSignup: false } };
            }
            const token = invitationToken(context);
            if (token !== null) {
              if (!(await claimForSignup(db, token, account.email))) {
                throw new APIError("FORBIDDEN", {
                  code: "INVALID_INVITATION",
                  message: "This invitation is not valid.",
                });
              }
              return { data: { firstSignup: false } };
            }
            const decision = await decideSignup(db, signupMode());
            if (!decision.allowed) {
              throw new APIError("FORBIDDEN", {
                code: "SIGNUP_CLOSED",
                message: "Sign-up is closed on this instance.",
              });
            }
            return { data: { firstSignup: decision.firstSignup } };
          },
          after: async (account, context) => {
            if (demo) return;
            const token = invitationToken(context);
            if (token !== null) await grantClaimedInvitation(db, token, account.id);
          },
        },
      },
      account: {
        create: { before: async (data) => withoutOAuthTokens(data) },
        update: {
          before: async (data, context) => {
            const changing = context?.path === "/change-password" ? context.context.session : null;
            if (!context || !changing || typeof data.password !== "string") return withoutOAuthTokens(data);
            await storeChangedPassword(context, changing.user.id, data.password);
            return false;
          },
        },
      },
      session: { create: { after: demo ? onSession : refuseSessionOfReplacedPassword } },
    },
    trustedOrigins,
    advanced: {
      // Better Auth reads X-Forwarded-For for the session's address and never sees the socket.
      ipAddress: { disableIpTracking: !trustProxyFromEnv() },
      ...(deps.disableOriginCheck === undefined ? {} : { disableOriginCheck: deps.disableOriginCheck }),
    },
  });
}

export const auth = createAuth(demoSettings());
