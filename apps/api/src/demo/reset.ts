// "Reset my demo" (ADR-0022, decision 5 and the amendment of 2026-12-05): the owner of a sandbox swaps it for a fresh
// one, with dates counted from today. The account and its sessions stay.
//
// INVARIANT: the old sandbox is deleted and the new one built in ONE transaction. A build that fails or is refused
// rolls the delete back, so the visitor keeps what they had, and no reader ever sees an account with no sandbox or two.
import { eq, sql } from "drizzle-orm";
import { demoSandboxes } from "../db/schema";
import { getMembership } from "../lib/memberships";
import { boundLockWaits, isLockFailure } from "../lib/reservations";
import type { Db } from "../lib/venue";
import { DemoRefusal, REFUSALS, type Refusal } from "./admission";
import { createSandbox, inSlot, type ProvisionOptions } from "./provision";
import { purgeVenue } from "./purge";
import { sandboxLimits } from "./settings";

const DAY_MS = 24 * 3_600_000;
const BUSY_RETRY_S = 60;

/** The refusals only this route emits. Codes outside docs/contract, like the rest of /api/demo. */
export const RESET_ERRORS = {
  demo_reset_in_progress: { status: 409, retryable: true, message: "A reset of this demo is already running." },
  demo_reset_limit: { status: 429, retryable: true, message: "The demo was reset too many times today. Try again later." },
  demo_full: { status: 403, retryable: true, message: REFUSALS.full.message },
  demo_busy: { status: 429, retryable: true, message: REFUSALS.busy.message },
  demo_address_in_use: { status: 403, retryable: false, message: REFUSALS.address_in_use.message },
  demo_invalid_address: { status: 400, retryable: false, message: REFUSALS.invalid_address.message },
} as const satisfies Record<`demo_${Refusal}` | "demo_reset_in_progress" | "demo_reset_limit", unknown>;

export type ResetResult =
  | { ok: true; venueId: string }
  | { ok: false; code: "venue_not_found" | "forbidden" | "venue_busy"; retryAfter?: never }
  | { ok: false; code: keyof typeof RESET_ERRORS; retryAfter?: number };

/**
 * Replaces the sandbox `venueId` of `userId`. Naming the venue makes a repeat harmless: once it is gone the same
 * request answers `venue_not_found` and resets nothing. Only the account on the `demo_sandbox` row may reset it, so a
 * venue without that row can never be deleted here.
 */
export async function resetSandbox(
  db: Db,
  userId: string,
  venueId: string,
  options: ProvisionOptions = {},
): Promise<ResetResult> {
  try {
    return await inSlot(() =>
      db.transaction(async (guard): Promise<ResetResult> => {
        const tx = guard as unknown as Db;
        await boundLockWaits(guard);
        // The provisioner's lock (demo/provision.ts), tried and not awaited: a second request must not sit in a build
        // slot behind the first.
        const lock = await tx.execute<{ held: boolean }>(
          sql`select pg_try_advisory_xact_lock(hashtextextended(${`demo-sandbox:${userId}`}, 0)) as held`,
        );
        if (!lock.rows[0]?.held) return { ok: false, code: "demo_reset_in_progress" };

        const [own] = await tx.select().from(demoSandboxes).where(eq(demoSandboxes.userId, userId)).for("update");
        if (own?.venueId !== venueId) {
          const member = await getMembership(tx, userId, venueId);
          return { ok: false, code: member ? "forbidden" : "venue_not_found" };
        }

        const now = Date.now();
        const recent = own.resetAt.filter((at) => at.getTime() > now - DAY_MS).sort((a, b) => a.getTime() - b.getTime());
        const max = sandboxLimits().resetsPerDay;
        if (recent.length >= max) {
          const free = recent[recent.length - max]!.getTime() + DAY_MS;
          return { ok: false, code: "demo_reset_limit", retryAfter: Math.max(1, Math.ceil((free - now) / 1000)) };
        }

        await purgeVenue(tx, own.venueId);
        const fresh = await createSandbox(tx, userId, options, [...recent, new Date(now)]);
        return { ok: true, venueId: fresh.venueId };
      }),
    );
  } catch (error) {
    if (error instanceof DemoRefusal) {
      return { ok: false, code: `demo_${error.reason}`, ...(error.reason === "busy" ? { retryAfter: BUSY_RETRY_S } : {}) };
    }
    if (isLockFailure(error)) return { ok: false, code: "venue_busy" };
    throw error;
  }
}
