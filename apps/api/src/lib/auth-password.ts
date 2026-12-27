import { APIError, getSessionFromCtx } from "better-auth/api";
import { and, eq } from "drizzle-orm";
import { db } from "../db/client";
import { account, session, user } from "../db/schema";
import { passwordOf } from "./password-reset";

// The stored password decides which sessions and changes stand. Each request notes the hash it found when it began,
// before Better Auth reads it, and what it writes stands only while that hash is still the stored one. A new password
// never brings an old hash back, so the same hash at both ends is the one Better Auth checked.

/** The parts of Better Auth's endpoint context used here. `context` is one object for the whole request. */
interface Request {
  path?: string;
  body?: unknown;
  context: object;
}

const noted = new WeakMap<object, string>();

const replaced = (status: "UNAUTHORIZED" | "BAD_REQUEST") =>
  status === "UNAUTHORIZED"
    ? new APIError(status, { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" })
    : new APIError(status, { code: "INVALID_PASSWORD", message: "Invalid password" });

/** Runs before the endpoint. */
export async function noteStoredPassword(ctx: Request & Parameters<typeof getSessionFromCtx>[0]): Promise<void> {
  let who;
  if (ctx.path === "/sign-in/email") {
    const email = (ctx.body as { email?: unknown } | undefined)?.email;
    // Better Auth has not validated the body yet, and PostgreSQL refuses a NUL in a text.
    if (typeof email === "string" && !email.includes("\0")) who = eq(user.email, email.toLowerCase());
  } else if (ctx.path === "/change-password") {
    const current = await getSessionFromCtx(ctx);
    if (current) who = eq(user.id, current.user.id);
  }
  if (!who) return;
  const [login] = await db
    .select({ hash: account.password })
    .from(account)
    .innerJoin(user, eq(user.id, account.userId))
    .where(and(who, eq(account.providerId, "credential")));
  if (login?.hash) noted.set(ctx.context, login.hash);
}

/**
 * Runs after a session is stored, and deletes it if the password was replaced since the request began. The shared lock
 * waits for a replacement that has not committed. One that starts later finds the session stored and deletes it,
 * because every replacement writes the password before it deletes the sessions.
 */
export async function refuseSessionOfReplacedPassword(
  made: { id: string; userId: string },
  request: Request | null,
): Promise<void> {
  if (request?.path !== "/sign-in/email" && request?.path !== "/change-password") return;
  const [login] = await db.select({ hash: account.password }).from(account).where(passwordOf(made.userId)).for("share");
  if (login && login.hash === noted.get(request.context)) return;
  await db.delete(session).where(eq(session.id, made.id));
  throw replaced("UNAUTHORIZED");
}

/** Stores a changed password in the place of the one the request began with, and of no other. */
export async function storeChangedPassword(request: Request, userId: string, hash: string): Promise<void> {
  const before = noted.get(request.context);
  await db.transaction(async (tx) => {
    const stored = before
      ? await tx
          .update(account)
          .set({ password: hash, updatedAt: new Date() })
          .where(and(passwordOf(userId), eq(account.password, before)))
          .returning({ id: account.id })
      : [];
    if (stored.length === 0) throw replaced("BAD_REQUEST");
    // After the password, so that no session of the previous one is left.
    if ((request.body as { revokeOtherSessions?: boolean }).revokeOtherSessions) {
      await tx.delete(session).where(eq(session.userId, userId));
    }
  });
  noted.set(request.context, hash);
}
