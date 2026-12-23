// ADR-0045, C135: the operator opens a venue's sealed rows with the private key, for a stated reason. Each export that
// opens a row writes one access row with no value. Nothing here logs: the command decides what reaches its output.
import { createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { blockedData, blockedDataAccess, venues } from "../db/schema";
import { keyIdOf, openSealed, type BlockedReason, type BlockedSubjectKind } from "./blocking";
import type { Db } from "./venue";

/** The longest reason `blocked_data_access` stores. */
export const EXPORT_REASON_MAX = 500;

/** The private half from a PEM file (as `openssl genpkey` writes it) or base64 of its PKCS#8 DER. Null for anything else. */
export function readPrivateKey(text: string): KeyObject | null {
  const trimmed = text.trim();
  try {
    const key = trimmed.startsWith("-----BEGIN")
      ? createPrivateKey(trimmed)
      : createPrivateKey({ key: Buffer.from(trimmed, "base64"), format: "der", type: "pkcs8" });
    return key.asymmetricKeyType === "x25519" ? key : null;
  } catch {
    return null;
  }
}

export interface ExportRequest {
  privateKey: KeyObject;
  venueId: string;
  /** The reference of the request the export answers, already trimmed and 1 to 500 characters. */
  reason: string;
  subjectId: string | null;
}

export interface OpenedRow {
  subjectKind: BlockedSubjectKind;
  subjectId: string;
  reason: BlockedReason;
  blockedAt: string;
  destroyAfter: string;
  values: unknown;
}

interface Unopened {
  subjectKind: BlockedSubjectKind;
  subjectId: string;
  keyId: string;
}

export type ExportResult =
  | { ok: false; why: "no_venue" }
  /** Rows matched and none opened: the key is not the one that sealed them, or every row was altered. */
  | { ok: false; why: "not_opened"; unopened: Unopened[] }
  /** `rows` may be empty when nothing matched, and then no access row is written. */
  | { ok: true; rows: OpenedRow[]; unopened: Unopened[] };

/**
 * Opens the venue's sealed rows that are not past their destroy date (C132), narrowed to one subject when asked. A row
 * sealed with another key is not tried, and one that fails to open (altered, or moved from another venue or subject)
 * is listed in `unopened` by kind and id, never by value. The access row is written before the rows are returned, so
 * no value leaves without its record.
 */
export async function exportBlocked(db: Db, request: ExportRequest): Promise<ExportResult> {
  const { privateKey, venueId, reason, subjectId } = request;
  const keyId = keyIdOf(createPublicKey(privateKey));
  return db.transaction(async (tx) => {
    // Opening rows is CPU work that PostgreSQL counts as idle time, and no write waits on this transaction (ADR-0056).
    await tx.execute(sql`set local idle_in_transaction_session_timeout = 0`);
    const [venue] = await tx.select({ id: venues.id }).from(venues).where(eq(venues.id, venueId));
    if (!venue) return { ok: false, why: "no_venue" } as const;
    const found = await tx
      .select()
      .from(blockedData)
      .where(
        and(
          eq(blockedData.venueId, venueId),
          gt(blockedData.destroyAfter, sql`now()`),
          subjectId === null ? undefined : eq(blockedData.subjectId, subjectId),
        ),
      )
      .orderBy(asc(blockedData.blockedAt), asc(blockedData.subjectKind), asc(blockedData.subjectId));

    const rows: OpenedRow[] = [];
    const unopened: Unopened[] = [];
    for (const row of found) {
      const values = row.keyId === keyId ? tryOpen(privateKey, row) : undefined;
      if (values === undefined) {
        unopened.push({ subjectKind: row.subjectKind, subjectId: row.subjectId, keyId: row.keyId });
        continue;
      }
      rows.push({
        subjectKind: row.subjectKind,
        subjectId: row.subjectId,
        reason: row.reason,
        blockedAt: row.blockedAt.toISOString(),
        destroyAfter: row.destroyAfter.toISOString(),
        values,
      });
    }
    if (found.length > 0 && rows.length === 0) return { ok: false, why: "not_opened", unopened } as const;
    if (rows.length > 0) {
      await tx.insert(blockedDataAccess).values({ venueId, reason, subjectId, rowsOpened: rows.length });
    }
    return { ok: true, rows, unopened } as const;
  });
}

function tryOpen(privateKey: KeyObject, row: typeof blockedData.$inferSelect): unknown {
  try {
    return openSealed(privateKey, row, row.sealed);
  } catch {
    return undefined;
  }
}
