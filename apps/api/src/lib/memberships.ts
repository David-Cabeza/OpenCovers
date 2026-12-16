import { and, eq, sql, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { venueMemberships, venues } from "../db/schema";
import * as schema from "../db/schema";

export type Db = NodePgDatabase<typeof schema>;
export type Role = "read" | "write" | "admin";

export async function addMembership(
  db: Db,
  userId: string,
  venueId: string,
  role: Role = "read",
): Promise<void> {
  await db
    .insert(venueMemberships)
    .values({ userId, venueId, role })
    .onConflictDoUpdate({ target: [venueMemberships.userId, venueMemberships.venueId], set: { role } });
}

function roleRank(column: SQL) {
  return sql`(CASE ${column} WHEN 'admin' THEN 3 WHEN 'write' THEN 2 ELSE 1 END)`;
}

export async function grantMembership(
  db: Pick<Db, "execute">,
  userId: string,
  venueId: string,
  role: Role,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO venue_memberships (user_id, venue_id, role)
    VALUES (${userId}, ${venueId}, ${role})
    ON CONFLICT (user_id, venue_id) DO UPDATE SET role = CASE
      WHEN ${roleRank(sql`excluded.role`)} > ${roleRank(sql`venue_memberships.role`)}
      THEN excluded.role
      ELSE venue_memberships.role
    END
  `);
}

export async function getMembership(
  db: Db,
  userId: string,
  venueId: string,
): Promise<{ venueId: string; role: Role } | null> {
  const row = (
    await db
      .select()
      .from(venueMemberships)
      .where(
        and(
          eq(venueMemberships.userId, userId),
          eq(venueMemberships.venueId, venueId),
        ),
      )
      .limit(1)
  )[0];
  if (!row) return null;
  return { venueId: row.venueId, role: row.role as Role };
}

export async function listVenuesForUser(db: Db, userId: string) {
  return db
    .select({
      id: venues.id,
      name: venues.name,
      timezone: venues.timezone,
      enabled: venues.enabled,
      role: venueMemberships.role,
    })
    .from(venueMemberships)
    .innerJoin(venues, eq(venues.id, venueMemberships.venueId))
    .where(eq(venueMemberships.userId, userId))
    .orderBy(venues.name);
}

/**
 * The role a person holds in a venue, read with a row lock held to the end of the transaction. Removal and
 * demotion take the admin rows `FOR UPDATE` before they revoke what the person issued (ADR-0011), so a write that
 * calls this first either commits before that revocation sees it or waits for it and finds the role gone. The
 * role check made when a request's headers arrive is not enough: its body can arrive after the revocation.
 * A write that goes on to change the row asks for `no key update`: two that each held a share would deadlock when
 * they upgraded it.
 */
export async function lockMemberRole(
  tx: Db,
  venueId: string,
  userId: string,
  strength: "share" | "no key update" = "share",
): Promise<Role | null> {
  const [row] = await tx
    .select({ role: venueMemberships.role })
    .from(venueMemberships)
    .where(and(eq(venueMemberships.venueId, venueId), eq(venueMemberships.userId, userId)))
    .for(strength);
  return (row?.role as Role | undefined) ?? null;
}
