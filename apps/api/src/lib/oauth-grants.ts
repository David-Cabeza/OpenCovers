import { eq } from "drizzle-orm";
import { oauthAccessToken, oauthConsent, oauthRefreshToken } from "../db/schema";
import type { Db } from "./memberships";

/**
 * Ends every agent a person connected (ADR-0014). Deleting their sessions does not: a token's session_id is ON DELETE
 * SET NULL, so a refresh token would keep working. Access tokens go first, because they reference refresh tokens.
 */
export async function deleteOAuthGrants(tx: Pick<Db, "delete">, userId: string): Promise<void> {
  await tx.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, userId));
  await tx.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, userId));
  await tx.delete(oauthConsent).where(eq(oauthConsent.userId, userId));
}
