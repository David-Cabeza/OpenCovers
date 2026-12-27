import { and, asc, eq, isNotNull } from "drizzle-orm";
import { account, session, user, venueMemberships } from "../db/schema";
import { recordMembershipAudit } from "./membership-audit";
import type { Db } from "./memberships";
import { deleteOAuthGrants } from "./oauth-grants";

export type PasswordAccount = { ok: true; userId: string } | { ok: false; code: "no_account" | "no_password" };

/** The password sign-in of an account. */
export const passwordOf = (userId: string) =>
  and(eq(account.userId, userId), eq(account.providerId, "credential"), isNotNull(account.password));

/** The account that signs in with this email and a password. Better Auth stores and compares emails in lower case. */
export async function findPasswordAccount(db: Db, email: string): Promise<PasswordAccount> {
  const [person] = await db.select({ id: user.id }).from(user).where(eq(user.email, email.toLowerCase())).limit(1);
  if (!person) return { ok: false, code: "no_account" };
  const [login] = await db.select({ id: account.id }).from(account).where(passwordOf(person.id)).limit(1);
  return login ? { ok: true, userId: person.id } : { ok: false, code: "no_password" };
}

/**
 * Replaces the password of an account that has one, ends its sessions and the agents it connected, and records it in
 * each of its venues, all in one transaction (ADR-0066). It never creates a login. Null when the account no longer
 * has a password to replace, with nothing changed. The password goes first: a sign-in still running counts on it
 * (lib/auth-password.ts).
 */
export async function resetPassword(
  db: Db,
  userId: string,
  passwordHash: string,
): Promise<{ sessions: number; venues: number } | null> {
  return db.transaction(async (tx) => {
    const replaced = await tx
      .update(account)
      .set({ password: passwordHash, updatedAt: new Date() })
      .where(passwordOf(userId))
      .returning({ id: account.id });
    if (replaced.length === 0) return null;
    const sessions = await tx.delete(session).where(eq(session.userId, userId)).returning({ id: session.id });
    await deleteOAuthGrants(tx, userId);
    const venues = await tx
      .select({ id: venueMemberships.venueId })
      .from(venueMemberships)
      .where(eq(venueMemberships.userId, userId))
      .orderBy(asc(venueMemberships.venueId));
    for (const venue of venues) {
      await recordMembershipAudit(tx, venue.id, [{ action: "password_reset", targetUserId: userId }]);
    }
    return { sessions: sessions.length, venues: venues.length };
  });
}
