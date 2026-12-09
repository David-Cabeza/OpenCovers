import { and, asc, eq, gt, sql } from "drizzle-orm";
import { reservations, sentEmails, venues } from "../db/schema";
import { mailIdentity, mayEmail } from "../demo/limits";
import { resolveEmailLocale } from "./email-messages";
import { normalizeContact } from "./contact";
import { emailController, emailVenue } from "./email-venue";
import { guestLogo } from "./logo";
import { buildLinkEmail, sendEmail, type LinkLine } from "./mailer";
import type { PublicVenue } from "./public-booking";
import { addLink } from "./self-service";
import { formatTime } from "./time";
import { venueSender, type Db } from "./venue";

/**
 * The lost-link resend (ADR-0017 stage 12, amendment of 2026-11-17). Anyone can name an address, so the route
 * must not become a way to mail a stranger on demand. For one address in one venue, at most one email every
 * `intervalMinutes`. Each reservation is in at most `perReservation` of them, ever. One email names at most
 * `perEmail` bookings, the earliest first. A booking left out keeps its link.
 */
export const LINK_RESEND = { intervalMinutes: 15, perReservation: 3, perEmail: 5 } as const;

/** The `sent_emails` kind of a resend. Its `version` counts the resends of that reservation, 1 to `perReservation`. */
export const RESEND_KIND = "self_service_link_resend";

/** The normalized email of a resend body (REQ-G2), or null for anything the route answers with `invalid_request`. */
export function parseResendEmail(body: unknown): string | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const { email } = body as Record<string, unknown>;
  if (typeof email !== "string" || email.length > 254 || !email.includes("@")) return null;
  const key = normalizeContact(email, null);
  return key?.kind === "email" ? key.value : null;
}

type Venue = typeof venues.$inferSelect;

/** Whether a resend could send anything for this venue: email on, a way to send it, and a widget to link to. */
export async function canResend(db: Db, venue: Venue, origin: string | null): Promise<boolean> {
  return origin !== null && (await venueSender(db, venue.id, venue)) !== null;
}

function linkUrl(origin: string, token: string, lang: string): string {
  const url = new URL("/r", origin);
  url.searchParams.set("lang", lang);
  url.hash = token;
  return url.href;
}

/**
 * Adds a link to each future `booked` booking whose contact normalizes to `email`, and mails the new links to the
 * address stored on the booking. The links the guest already holds keep working: anyone can name an address.
 * Runs after the answer, so it never throws and logs no token.
 */
export async function resendLinks(db: Db, { venue, settings }: PublicVenue, email: string, origin: string | null) {
  try {
    if (origin === null || !(await canResend(db, venue, origin))) return;
    const mail = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`link-resend:${venue.id}:${email}`}, 0))`);
      const ledger = and(
        sql`${sentEmails.venueId} = ${reservations.venueId}`,
        sql`${sentEmails.reservationId} = ${reservations.id}`,
        eq(sentEmails.kind, RESEND_KIND),
      );
      const rows = await tx
        .select({
          id: reservations.id,
          date: reservations.date,
          startsAt: reservations.startsAt,
          partySize: reservations.partySize,
          contact: reservations.guestContact,
          guestLocale: reservations.guestLocale,
          sent: sql<number>`(select count(*)::int from ${sentEmails} where ${ledger})`,
          recent: sql<boolean>`exists (select 1 from ${sentEmails} where ${ledger} and ${sentEmails.createdAt} > now() - make_interval(mins => ${LINK_RESEND.intervalMinutes}))`,
        })
        .from(reservations)
        .where(
          and(
            eq(reservations.venueId, venue.id),
            eq(reservations.status, "booked"),
            eq(reservations.erased, false),
            gt(reservations.startsAt, sql`now()`),
            sql`lower(normalize(btrim(${reservations.guestContact}), NFC)) = ${email}`,
          ),
        )
        .orderBy(asc(reservations.startsAt), asc(reservations.id))
        .for("update");
      const matched = rows.filter((row) => normalizeContact(row.contact, null)?.value === email);
      if (matched.some((row) => row.recent)) return null;
      const lines: LinkLine[] = [];
      let to = "";
      let textLocale: string | null = null;
      for (const row of matched.filter((r) => r.sent < LINK_RESEND.perReservation).slice(0, LINK_RESEND.perEmail)) {
        // A sandbox mails only its owner (ADR-0022). A booking it may not mail keeps its link and its resends.
        if (!(await mayEmail(tx, venue.id, row.contact.trim()))) continue;
        const link = await addLink(tx, venue.id, row.id);
        if (!link) continue;
        await tx
          .insert(sentEmails)
          .values({ id: crypto.randomUUID(), venueId: venue.id, reservationId: row.id, kind: RESEND_KIND, version: row.sent + 1 });
        lines.push({
          date: row.date,
          time: formatTime(row.startsAt, venue.timezone),
          partySize: row.partySize,
          url: linkUrl(origin, link.token, row.guestLocale ?? settings.locale),
        });
        if (lines.length === 1) {
          to = row.contact.trim();
          textLocale = row.guestLocale;
        }
      }
      return lines.length > 0 ? { to, lines, textLocale } : null;
    });
    if (!mail) return;
    const { subject, text, html } = buildLinkEmail(mail.lines, resolveEmailLocale(mail.textLocale, settings.locale), emailVenue(venue, settings.theme, emailController(venue, settings), await guestLogo(db, venue.id)));
    const identity = await mailIdentity(db, venue.id, venue);
    await sendEmail(identity.apiKey, identity.from, mail.to, subject, text, html);
  } catch (err) {
    // The message only: a provider's answer could quote the email, and the email holds tokens.
    console.error("notification self_service_link failed:", err instanceof Error ? err.message.split(":")[0] : "unknown");
  }
}
