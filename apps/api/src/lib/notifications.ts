import { createHash } from "node:crypto";
import { and, count, eq, gt, inArray, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { reservations, sentEmails, venues } from "../db/schema";
import * as schema from "../db/schema";
import { mailIdentity, mayEmail } from "../demo/limits";
import { resolveEmailLocale } from "./email-messages";
import { emailController, emailVenue } from "./email-venue";
import { icsUid } from "./ics";
import { loggable } from "./loggable";
import { guestLogo } from "./logo";
import { getOnlineBooking } from "./online-booking";
import { buildEmail, buildLinkEmail, sendEmail, type EmailKind } from "./mailer";
import { hasLiveLink, linkUrl } from "./self-service";
import { formatTime } from "./time";
import { guestEmail } from "./guest-email";
import type { DbTx } from "./venue";

export type Db = NodePgDatabase<typeof schema>;

/**
 * The limit on confirmations a guest's own modify sends (ADR-0017, amendment of 2026-11-17). Anyone holding a
 * link can change the party, so without it a link would send mail to the booking's contact on demand. Each
 * reservation gets at most `perReservation` of them, at least `intervalMinutes` apart. A modify past the limit
 * still succeeds and answers the same, so the guest cannot tell. A staff change's confirmation counts toward the
 * limit, so a guest gets no more mail in all, but a staff send is never held back by it.
 */
export const GUEST_MODIFY_EMAILS = { intervalMinutes: 15, perReservation: 3 } as const;

/**
 * The limit on `self_service_link` emails a repeated public create sends. Whoever holds the create key can repeat it,
 * and whoever books chooses the address, so without a limit a booking would send mail to that address on demand.
 * A repeat past the limit still rotates the link. A staff reissue's email counts toward the limit and is never held
 * back by it.
 */
export const REPLAY_LINK_EMAILS = { perReservation: 3 } as const;

/** The `sent_emails` kind of a rotation's email. Its `version` counts them for that reservation. */
export const LINK_EMAIL_KIND = "self_service_link";

/** The `sent_emails` kind of a lost-link resend. Its `version` counts the resends of that reservation. */
export const RESEND_KIND = "self_service_link_resend";

/**
 * A link's token in clear, held only for the one mail that carries it: the database has its hash (ADR-0017).
 * `origin` is the widget's, or null when this API serves no widget, and then no link is sent.
 */
export interface NewLink {
  token: string;
  origin: string | null;
}

export interface NotifyOptions {
  guestModify?: boolean;
  /** The new link of a public create, for its confirmation. */
  link?: NewLink;
}

export async function notifyReservation(
  db: Db,
  venueId: string,
  reservationId: string,
  version: number,
  kind: EmailKind,
  { guestModify = false, link }: NotifyOptions = {},
): Promise<void> {
  try {
    const venue = (
      await db.select().from(venues).where(eq(venues.id, venueId)).limit(1)
    )[0];
    if (!venue) return;
    // C115: the effective setting, not the stored switch. Off, or a default that is not ready, sends nothing and says nothing.
    const mail = await guestEmail(db, venueId, venue);
    if (!mail.effective) return;

    const reservation = (
      await db
        .select()
        .from(reservations)
        .where(
          and(eq(reservations.id, reservationId), eq(reservations.venueId, venueId)),
        )
        .limit(1)
    )[0];
    if (!reservation) return;

    const toVenue = kind === "notice" || kind === "cancellation_notice";
    const to = toVenue ? venue.noticeAddress : reservation.guestContact;
    // A phone number is a valid contact and not an address: it never reaches the mail provider.
    if (!to?.includes("@")) return;
    if (!(await mayEmail(db, venueId, to))) return;

    const already = (
      await db
        .select()
        .from(sentEmails)
        .where(
          and(
            eq(sentEmails.venueId, venueId),
            eq(sentEmails.reservationId, reservationId),
            eq(sentEmails.kind, kind),
            eq(sentEmails.version, version),
          ),
        )
        .limit(1)
    )[0];
    if (already) return;
    // Before the claim and the row below: a mail with no account to leave from is not recorded and uses up no limit.
    if (!mail.sender) {
      console.warn(`notification ${kind} not sent: missing Resend API key or from address`);
      return;
    }
    if (guestModify && !(await claimGuestModify(db, venueId, reservationId, version))) return;

    const online = await getOnlineBooking(db, venueId);
    // The venue's notices are in the venue's language, never the guest's (C67).
    const locale = resolveEmailLocale(toVenue ? null : reservation.guestLocale, online?.locale);
    const manageUrl = link?.origin
      ? linkUrl(link.origin, link.token, reservation.guestLocale ?? online?.locale ?? "es")
      : undefined;
    const hasEarlierLink = kind === "confirmation" && version > 1 && (await hasLiveLink(db, venueId, reservationId));
    const { subject, text, html, attachments } = buildEmail(
      kind,
      {
        venue: emailVenue(venue, online?.theme, emailController(venue, online), await guestLogo(db, venueId)),
        date: reservation.date,
        time: formatTime(reservation.startsAt, venue.timezone),
        partySize: reservation.partySize,
        service: reservation.service,
        ...(toVenue ? { guestName: reservation.guestName } : {}),
        manageUrl,
        hasEarlierLink,
        booking: { uid: icsUid(venueId, reservationId), version, startsAt: reservation.startsAt, endsAt: reservation.endsAt },
        // The calendar file carries this stamp. The same mail needs the same bytes, or Resend refuses its key.
        now: reservation.createdAt,
      },
      locale,
    );
    const identity = await mailIdentity(db, venueId, venue);
    // The columns `sent_emails` is unique on, so two calls for one mail are one mail to Resend (ADR-0056).
    const key = createHash("sha256").update(JSON.stringify([venueId, reservationId, kind, version])).digest("hex");
    await sendEmail(identity.apiKey, identity.from, to, subject, text, html, attachments, key);
    await db
      .insert(sentEmails)
      .values({ id: crypto.randomUUID(), venueId, reservationId, kind, version })
      .onConflictDoNothing();
  } catch (err) {
    console.error(`notification ${kind} failed`, loggable(err));
  }
}

/** Whether `sendLinkEmail` can reach `to`: asked before a rotation that is only worth it if its mail leaves. */
export async function canMailLink(db: Db, venueId: string, to: string, origin: string | null): Promise<boolean> {
  if (origin === null || !to.includes("@")) return false;
  const venue = (await db.select().from(venues).where(eq(venues.id, venueId)).limit(1))[0];
  return venue !== undefined && (await guestEmail(db, venueId, venue)).sender !== null && (await mayEmail(db, venueId, to.trim()));
}

/** Whether a mail that carries a link of this booking has left: the confirmation of a public create, or one of the link's own. */
export async function linkWasMailed(
  db: Db | DbTx,
  { venueId, id, bookedVia }: { venueId: string; id: string; bookedVia: string },
): Promise<boolean> {
  const publicConfirmation =
    bookedVia === "widget" ? and(eq(sentEmails.kind, "confirmation"), eq(sentEmails.version, 1)) : undefined;
  const [row] = await db
    .select({ id: sentEmails.id })
    .from(sentEmails)
    .where(
      and(
        eq(sentEmails.venueId, venueId),
        eq(sentEmails.reservationId, id),
        or(inArray(sentEmails.kind, [LINK_EMAIL_KIND, RESEND_KIND]), publicConfirmation),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * The `self_service_link` email of one rotation: a repeated public create, a staff reissue or a corrected address. Sent once, right after
 * the rotation, the only moment the token exists in clear. Never throws and logs no token.
 */
export async function sendLinkEmail(
  db: Db,
  venueId: string,
  reservationId: string,
  { token, origin }: NewLink,
  { replay = false }: { replay?: boolean } = {},
): Promise<void> {
  try {
    if (origin === null) return;
    const venue = (await db.select().from(venues).where(eq(venues.id, venueId)).limit(1))[0];
    if (!venue) return;
    const mail = await guestEmail(db, venueId, venue);
    if (!mail.effective || !mail.sender) return;
    const reservation = (
      await db
        .select()
        .from(reservations)
        .where(and(eq(reservations.id, reservationId), eq(reservations.venueId, venueId)))
        .limit(1)
    )[0];
    if (!reservation || reservation.status !== "booked" || reservation.erased) return;
    const to = reservation.guestContact.trim();
    if (!to.includes("@") || !(await mayEmail(db, venueId, to))) return;
    if (!(await claimLinkEmail(db, venueId, reservationId, replay))) return;

    const online = await getOnlineBooking(db, venueId);
    const { subject, text, html } = buildLinkEmail(
      [
        {
          date: reservation.date,
          time: formatTime(reservation.startsAt, venue.timezone),
          partySize: reservation.partySize,
          url: linkUrl(origin, token, reservation.guestLocale ?? online?.locale ?? "es"),
        },
      ],
      resolveEmailLocale(reservation.guestLocale, online?.locale),
      emailVenue(venue, online?.theme, emailController(venue, online), await guestLogo(db, venueId)),
      { replacesEarlier: true },
    );
    const identity = await mailIdentity(db, venueId, venue);
    // The link's id, not its secret: one mail to Resend per link.
    const key = createHash("sha256").update(JSON.stringify([LINK_EMAIL_KIND, token.split(".")[0]])).digest("hex");
    await sendEmail(identity.apiKey, identity.from, to, subject, text, html, [], key);
  } catch (err) {
    console.error(`notification ${LINK_EMAIL_KIND} failed`, loggable(err));
  }
}

/** Records a rotation's email before it is sent, so concurrent repeats cannot pass the limit together. */
async function claimLinkEmail(db: Db, venueId: string, reservationId: string, replay: boolean): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`link-email:${venueId}:${reservationId}`}, 0))`);
    const [prior] = await tx
      .select({ sent: count() })
      .from(sentEmails)
      .where(
        and(
          eq(sentEmails.venueId, venueId),
          eq(sentEmails.reservationId, reservationId),
          eq(sentEmails.kind, LINK_EMAIL_KIND),
        ),
      );
    if (replay && prior.sent >= REPLAY_LINK_EMAILS.perReservation) return false;
    await tx
      .insert(sentEmails)
      .values({ id: crypto.randomUUID(), venueId, reservationId, kind: LINK_EMAIL_KIND, version: prior.sent + 1 });
    return true;
  });
}

/** Records the guest-modify confirmation before it is sent, so concurrent modifies cannot both pass the limit. */
async function claimGuestModify(db: Db, venueId: string, reservationId: string, version: number): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`guest-modify-email:${venueId}:${reservationId}`}, 0))`);
    const [prior] = await tx
      .select({
        sent: count(),
        recent: sql<boolean>`coalesce(max(${sentEmails.createdAt}) > now() - make_interval(mins => ${GUEST_MODIFY_EMAILS.intervalMinutes}), false)`,
      })
      .from(sentEmails)
      .where(
        and(
          eq(sentEmails.venueId, venueId),
          eq(sentEmails.reservationId, reservationId),
          eq(sentEmails.kind, "confirmation"),
          gt(sentEmails.version, 1),
        ),
      );
    if (prior.sent >= GUEST_MODIFY_EMAILS.perReservation || prior.recent) return false;
    const claimed = await tx
      .insert(sentEmails)
      .values({ id: crypto.randomUUID(), venueId, reservationId, kind: "confirmation", version })
      .onConflictDoNothing()
      .returning({ id: sentEmails.id });
    return claimed.length === 1;
  });
}
