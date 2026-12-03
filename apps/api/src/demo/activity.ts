// Use of a sandbox, which restarts its expiry (ADR-0022, amendment of 2026-12-03). The API calls this only after it has
// authenticated a request. Guests of the widget are never authenticated, so a widget link keeps no sandbox alive.
import { and, eq, inArray, lt } from "drizzle-orm";
import { demoSandboxes, grants } from "../db/schema";
import { loggable } from "../lib/loggable";
import { sha256Hex } from "../lib/reservations";
import type { Db } from "../lib/venue";
import { demoMode } from "./settings";

/** A sandbox's last use is written at most this often, so reads do not become writes. */
const WRITE_INTERVAL_MS = 3_600_000;

/** Who authenticated: the account of a session, or an API key. */
export type SandboxCaller = { userId: string } | { apiKey: string };

/**
 * Marks as used the sandbox the account owns, or those whose venue the key holds a grant on. The all-venues grant `*`
 * names no sandbox. Never throws, and skips a row another transaction holds instead of waiting for it.
 */
export async function recordSandboxUse(db: Db, caller: SandboxCaller): Promise<void> {
  if (!demoMode()) return;
  try {
    const theirs =
      "userId" in caller
        ? eq(demoSandboxes.userId, caller.userId)
        : inArray(
            demoSandboxes.venueId,
            db.select({ id: grants.venueId }).from(grants).where(eq(grants.keyHash, await sha256Hex(caller.apiKey))),
          );
    const now = new Date();
    const due = db
      .select({ userId: demoSandboxes.userId })
      .from(demoSandboxes)
      .where(and(theirs, lt(demoSandboxes.lastUsedAt, new Date(now.getTime() - WRITE_INTERVAL_MS))))
      .for("no key update", { skipLocked: true });
    await db.update(demoSandboxes).set({ lastUsedAt: now }).where(inArray(demoSandboxes.userId, due));
  } catch (error) {
    console.error("demo sandbox use not recorded", loggable(error));
  }
}
