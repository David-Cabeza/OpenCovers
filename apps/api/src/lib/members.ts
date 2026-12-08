import { and, asc, eq, gt, isNull, or, sql } from "drizzle-orm";
import {
  apiKeys,
  grants,
  invitations,
  oauthAccessToken,
  oauthConsent,
  oauthRefreshToken,
  session,
  user,
  venueMemberships,
  webhookEndpoints,
} from "../db/schema";
import { recordMembershipAudit, type MembershipAuditEntry } from "./membership-audit";
import type { Db, Role } from "./memberships";

export interface MemberView {
  userId: string;
  name: string;
  email: string;
  role: Role;
}

export async function listMembers(db: Db, venueId: string): Promise<MemberView[]> {
  const rows = await db
    .select({
      userId: user.id,
      name: user.name,
      email: user.email,
      role: venueMemberships.role,
    })
    .from(venueMemberships)
    .innerJoin(user, eq(user.id, venueMemberships.userId))
    .where(eq(venueMemberships.venueId, venueId))
    .orderBy(asc(user.email), asc(user.id));
  return rows.map((r) => ({ ...r, role: r.role as Role }));
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

// Pending invitations the person issued in this venue are revoked, the same as an admin revoking each one, so a
// person who loses admin cannot restore it with a token they kept. An invitation whose inviter account was deleted
// has a null invited_by and is not reached (ADR-0011). It returns one audit entry per revoked invitation, for the
// caller to write with its own entries in one call after its last row lock (ADR-0044).
async function revokeIssuedInvitations(
  tx: Tx,
  venueId: string,
  actorId: string,
  targetId: string,
): Promise<MembershipAuditEntry[]> {
  const revoked = await tx
    .update(invitations)
    .set({ revokedAt: sql`now()` })
    .where(
      and(
        eq(invitations.venueId, venueId),
        eq(invitations.invitedBy, targetId),
        isNull(invitations.redeemedAt),
        isNull(invitations.revokedAt),
        gt(invitations.expiresAt, sql`now()`),
      ),
    )
    .returning({ id: invitations.id, role: invitations.role });
  return revoked.map((row) => ({
    action: "invite_revoked",
    actorUserId: actorId,
    invitationId: row.id,
    role: row.role as Role,
  }));
}

// The venue's key grants the person gave, and those of keys they minted, are revoked, the same as an admin revoking
// each key in the venue: the person may hold the key's secret. A key with no grant left is deleted. Grants given by
// others to keys others minted, and the key's grants in other venues, are not touched. It returns the number of keys
// that lost this venue's grant (ADR-0011, amendment of 2026-12-08).
async function revokeGrantedKeys(tx: Tx, venueId: string, targetId: string): Promise<number> {
  const theirs = await tx
    .select({ hash: grants.keyHash })
    .from(grants)
    .innerJoin(apiKeys, eq(grants.keyHash, apiKeys.hash))
    .where(and(eq(grants.venueId, venueId), or(eq(grants.grantedBy, targetId), eq(apiKeys.createdBy, targetId))))
    .orderBy(asc(grants.keyHash));
  for (const { hash } of theirs) {
    await tx.delete(grants).where(and(eq(grants.keyHash, hash), eq(grants.venueId, venueId)));
    const left = await tx.select().from(grants).where(eq(grants.keyHash, hash)).limit(1);
    if (left.length === 0) await tx.delete(apiKeys).where(eq(apiKeys.hash, hash));
  }
  return theirs.length;
}

export type ChangeRoleResult =
  | { ok: true; member: { userId: string; role: Role }; changed: boolean }
  | { ok: false; code: "venue_not_found" | "member_not_found" | "last_admin" };

export async function changeMemberRole(
  db: Db,
  venueId: string,
  actorId: string,
  targetId: string,
  role: Role,
): Promise<ChangeRoleResult> {
  return db.transaction(async (tx) => {
    const admins = await tx
      .select({ userId: venueMemberships.userId })
      .from(venueMemberships)
      .where(and(eq(venueMemberships.venueId, venueId), eq(venueMemberships.role, "admin")))
      .orderBy(asc(venueMemberships.userId))
      .for("update");
    if (!admins.some((a) => a.userId === actorId)) {
      return { ok: false, code: "venue_not_found" };
    }
    const [target] = await tx
      .select({ role: venueMemberships.role })
      .from(venueMemberships)
      .where(and(eq(venueMemberships.venueId, venueId), eq(venueMemberships.userId, targetId)))
      .limit(1);
    if (!target) return { ok: false, code: "member_not_found" };
    if (target.role === role) return { ok: true, member: { userId: targetId, role }, changed: false };
    if (target.role === "admin" && admins.length === 1) {
      return { ok: false, code: "last_admin" };
    }
    await tx
      .update(venueMemberships)
      .set({ role })
      .where(and(eq(venueMemberships.venueId, venueId), eq(venueMemberships.userId, targetId)));
    // Losing admin revokes what the person could only hold as an admin: the venue's key grants they gave and their
    // pending invitations, in the order removal takes them.
    if (target.role === "admin") await revokeGrantedKeys(tx, venueId, targetId);
    const revokedInvitations =
      target.role === "admin" ? await revokeIssuedInvitations(tx, venueId, actorId, targetId) : [];
    // The audit entries go last, after every row lock of the transaction (ADR-0044).
    await recordMembershipAudit(tx, venueId, [
      { action: "role_changed", actorUserId: actorId, targetUserId: targetId, role },
      ...revokedInvitations,
    ]);
    return { ok: true, member: { userId: targetId, role }, changed: true };
  });
}

export type RemoveResult =
  | {
      ok: true;
      member: { userId: string; role: Role };
      revoked: { keys: number; sessions: number; webhooksFlagged: number; invitations: number };
    }
  | { ok: false; code: "venue_not_found" | "member_not_found" | "last_admin" };

export async function removeMember(
  db: Db,
  venueId: string,
  actorId: string,
  targetId: string,
): Promise<RemoveResult> {
  return db.transaction(async (tx) => {
    const admins = await tx
      .select({ userId: venueMemberships.userId })
      .from(venueMemberships)
      .where(and(eq(venueMemberships.venueId, venueId), eq(venueMemberships.role, "admin")))
      .orderBy(asc(venueMemberships.userId))
      .for("update");
    if (!admins.some((a) => a.userId === actorId)) {
      return { ok: false, code: "venue_not_found" };
    }
    const [target] = await tx
      .select({ role: venueMemberships.role })
      .from(venueMemberships)
      .where(and(eq(venueMemberships.venueId, venueId), eq(venueMemberships.userId, targetId)))
      .limit(1);
    if (!target) return { ok: false, code: "member_not_found" };
    if (target.role === "admin" && admins.length === 1) {
      return { ok: false, code: "last_admin" };
    }
    await tx
      .delete(venueMemberships)
      .where(and(eq(venueMemberships.venueId, venueId), eq(venueMemberships.userId, targetId)));

    const keysRevoked = await revokeGrantedKeys(tx, venueId, targetId);

    // Sessions belong to the account, not to a venue. Revoke them only when
    // this was the account's last membership, so other venues keep working.
    const [stillMember] = await tx
      .select({ venueId: venueMemberships.venueId })
      .from(venueMemberships)
      .where(eq(venueMemberships.userId, targetId))
      .limit(1);
    const sessionsRevoked = stillMember
      ? 0
      : (await tx.delete(session).where(eq(session.userId, targetId)).returning({ id: session.id }))
          .length;

    // OAuth grants for remote agents (ADR-0014) go with the sessions. The tokens'
    // session_id is ON DELETE SET NULL, so deleting the sessions alone would leave
    // them working. Access tokens go first, because they reference refresh tokens.
    // When the person keeps another venue their grants stay: there is no per-venue
    // grant table yet, so a grant cannot be narrowed to the venues that remain.
    if (!stillMember) {
      await tx.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, targetId));
      await tx.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, targetId));
      await tx.delete(oauthConsent).where(eq(oauthConsent.userId, targetId));
    }

    // Webhooks keep delivering. Mark them so an admin can review.
    const flagged = await tx
      .update(webhookEndpoints)
      .set({ creatorDepartedAt: sql`now()` })
      .where(
        and(
          eq(webhookEndpoints.venueId, venueId),
          eq(webhookEndpoints.createdBy, targetId),
          isNull(webhookEndpoints.creatorDepartedAt),
        ),
      )
      .returning({ id: webhookEndpoints.id });

    const revokedInvitations = await revokeIssuedInvitations(tx, venueId, actorId, targetId);

    // The audit entries go last, after every row lock of the transaction (ADR-0044).
    await recordMembershipAudit(tx, venueId, [
      { action: "member_removed", actorUserId: actorId, targetUserId: targetId, role: target.role as Role },
      ...revokedInvitations,
    ]);

    return {
      ok: true,
      member: { userId: targetId, role: target.role as Role },
      revoked: {
        keys: keysRevoked,
        sessions: sessionsRevoked,
        webhooksFlagged: flagged.length,
        invitations: revokedInvitations.length,
      },
    };
  });
}
