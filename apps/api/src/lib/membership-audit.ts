import { and, desc, eq, lt, sql } from "drizzle-orm";
import { membershipAudit } from "../db/schema";
import type { Db, Role } from "./memberships";

export type MembershipAuditEntry =
  | { action: "invited"; actorUserId: string; invitationId: string; role: Role }
  | { action: "invite_revoked"; actorUserId: string; invitationId: string; role: Role }
  | { action: "redeemed"; targetUserId: string; invitationId: string; role: Role }
  | { action: "member_removed"; actorUserId: string; targetUserId: string; role: Role }
  | { action: "role_changed"; actorUserId: string; targetUserId: string; role: Role }
  | { action: "creator_transferred"; actorUserId: string; targetUserId: string }
  | { action: "guest_blocked"; actorUserId: string; blocklistEntryId: string }
  | { action: "guest_unblocked"; actorUserId: string; blocklistEntryId: string }
  | { action: "retention_changed"; actorUserId: string; retentionDaysFrom: number; retentionDaysTo: number }
  | { action: "email_identity_confirmed"; actorUserId: string }
  // ADR-0047: a null actor is the operator's command `venue:export`.
  | { action: "venue_exported"; actorUserId: string | null }
  // ADR-0066: only the operator's command `password:reset` writes it, so it has no actor.
  | { action: "password_reset"; targetUserId: string };

/**
 * The only writer of `membership_audit` and of the venue's `audit` counter in `venue_sequences` (ADR-0044), but for
 * `scripts/restore.sh`, which closes the access of a restored copy with the API stopped (ADR-0070). The
 * entries are numbered by their venue alone, in the order given, with no gaps: the counter row moves forward by the
 * number of entries, and a rollback gives the numbers back.
 *
 * The upsert locks the venue's counter row until commit, so it serializes the venue's audit writes. Lock order: call
 * it once per transaction and venue, with every entry of that transaction, after every other lock the transaction
 * takes and before the events lock (`appendEvents`). Its holder then waits at most on the events lock, whose holder
 * waits on nothing. A transaction that writes the audit of several venues calls it once per venue in venue id order.
 * Returns the numbers the entries got, in order.
 */
export async function recordMembershipAudit(
  tx: Pick<Db, "insert" | "execute">,
  venueId: string,
  entries: readonly MembershipAuditEntry[],
): Promise<number[]> {
  if (entries.length === 0) return [];
  const counted = await tx.execute<{ last_value: string }>(sql`
    insert into venue_sequences (venue_id, name, last_value) values (${venueId}, 'audit', ${entries.length})
    on conflict (venue_id, name) do update set last_value = venue_sequences.last_value + ${entries.length}
    returning last_value`);
  const first = Number(counted.rows[0].last_value) - entries.length;
  await tx.insert(membershipAudit).values(
    entries.map((entry, i) => ({
      venueId,
      seq: first + i + 1,
      action: entry.action,
      actorUserId: "actorUserId" in entry ? entry.actorUserId : null,
      targetUserId: "targetUserId" in entry ? entry.targetUserId : null,
      invitationId: "invitationId" in entry ? entry.invitationId : null,
      role: "role" in entry ? entry.role : null,
      blocklistEntryId: "blocklistEntryId" in entry ? entry.blocklistEntryId : null,
      retentionDaysFrom: "retentionDaysFrom" in entry ? entry.retentionDaysFrom : null,
      retentionDaysTo: "retentionDaysTo" in entry ? entry.retentionDaysTo : null,
    })),
  );
  return entries.map((_, i) => first + i + 1);
}

export const AUDIT_DEFAULT_LIMIT = 50;

export type MembershipAuditAction = MembershipAuditEntry["action"];

export interface MembershipAuditView {
  id: string;
  action: MembershipAuditAction;
  actorUserId: string | null;
  targetUserId: string | null;
  invitationId: string | null;
  role: string | null;
  blocklistEntryId: string | null;
  retentionDaysFrom: number | null;
  retentionDaysTo: number | null;
  occurredAt: string;
}

/** `{venueId}:{seq}`. A cursor from before ADR-0044 holds an id, which is now the `seq` of the same entry. */
export function encodeAuditCursor(venueId: string, seq: number): string {
  return `${venueId}:${seq}`;
}

export function decodeAuditCursor(venueId: string, raw: string): number | null {
  const at = raw.lastIndexOf(":");
  if (at <= 0 || raw.slice(0, at) !== venueId) return null;
  const digits = raw.slice(at + 1);
  if (!/^\d{1,15}$/.test(digits)) return null;
  const id = Number(digits);
  return id >= 1 ? id : null;
}

/** Newest first, by the venue's own number. `next` is the number to pass back as the cursor, or null on the last page. */
export async function listMembershipAudit(
  db: Pick<Db, "select">,
  venueId: string,
  opts: { after?: number; limit: number },
): Promise<{ entries: MembershipAuditView[]; next: number | null }> {
  const rows = await db
    .select()
    .from(membershipAudit)
    .where(
      and(
        eq(membershipAudit.venueId, venueId),
        opts.after === undefined ? undefined : lt(membershipAudit.seq, opts.after),
      ),
    )
    .orderBy(desc(membershipAudit.seq))
    .limit(opts.limit + 1);
  const page = rows.slice(0, opts.limit);
  return {
    entries: page.map((r) => ({
      id: String(r.seq),
      action: r.action,
      actorUserId: r.actorUserId,
      targetUserId: r.targetUserId,
      invitationId: r.invitationId,
      role: r.role,
      blocklistEntryId: r.blocklistEntryId,
      retentionDaysFrom: r.retentionDaysFrom,
      retentionDaysTo: r.retentionDaysTo,
      occurredAt: r.occurredAt.toISOString(),
    })),
    next: rows.length > opts.limit ? page[page.length - 1].seq : null,
  };
}
