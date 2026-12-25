// Rows of `email_outbox` written by hand: nothing in the engine writes one yet (ADR-0060, second delivery).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "../src/db/client";
import { emailOutbox } from "../src/db/schema";
import type { Db, DbTx } from "../src/lib/venue";

type Row = typeof emailOutbox.$inferInsert;

const HOUR = 3_600_000;

export function waitingMail(venueId: string, reservationId: string, over: Partial<Row> = {}): Row {
  const recipient = over.recipient ?? "guest";
  return {
    venueId,
    reservationId,
    recipient,
    kind: recipient === "guest" ? "confirmation" : "notice",
    version: 1,
    mailKey: randomUUID(),
    nextAttemptAt: new Date(),
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 19 * HOUR),
    ...over,
  };
}

/** A booking owes one mail to the guest and another to the venue. */
export async function owesBothMails(tx: Db | DbTx, venueId: string, reservationId: string) {
  await tx.insert(emailOutbox).values([waitingMail(venueId, reservationId), waitingMail(venueId, reservationId, { recipient: "venue" })]);
}

/** `reservation/recipient` of every row there is, in order. */
export async function outbox(): Promise<string[]> {
  const { rows } = await db.execute<{ mail: string }>(sql`select reservation_id || '/' || recipient as mail from email_outbox order by 1`);
  return rows.map((r) => r.mail);
}
