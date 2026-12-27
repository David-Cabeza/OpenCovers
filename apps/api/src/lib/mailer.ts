import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { renderEmailHtml, renderEmailText, DEFAULT_ACCENT, type EmailBlock, type EmailLayout, type LegalFooter, type EmailRow } from "./email-layout";
import {
  EMAIL_CATALOGS,
  formatEmailDay,
  formatEmailDayShort,
  magicLinkMessages,
  message,
  partyLabel,
  resolveEmailLocale,
  type EmailMessageId,
} from "./email-messages";
import type { EmailVenue } from "./email-venue";
import { buildIcs, icsInstant, type IcsEvent } from "./ics";

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const RESEND_FROM_EMAIL = process.env.RESEND_FROM_EMAIL;

/** `notice` and `cancellation_notice` go to the venue. The other two go to the guest. */
export type EmailKind = "confirmation" | "cancellation" | "notice" | "cancellation_notice";

/** The longest subject line a builder produces. Inboxes cut longer ones, and the day and time are at the end. */
export const MAX_SUBJECT_LENGTH = 60;

interface EmailContext {
  date: string;
  time: string;
  partySize: number;
  /** The venue's name for the service (dinner, lunch). It is configuration, not guest text. */
  service: string;
  /** The booking's guest name, typed by the guest. Used by the venue's `notice` only, never in a mail to the guest. */
  guestName?: string;
  /** The venue the mail is sent on behalf of. Without it the mail is branded OpenCovers. */
  venue?: EmailVenue;
  /** The reservation as the calendar sees it. Without it no calendar entry is built. */
  booking?: { uid: string; version: number; startsAt: Date; endsAt: Date };
  /** The guest's self-service link (ADR-0017). Only a confirmation shows it: it is a credential. */
  manageUrl?: string;
  /** The guest was handed a link before, and this mail cannot carry it: only its hash is stored. */
  hasEarlierLink?: boolean;
  /** For the calendar entry's stamp. Tests pass it. */
  now?: Date;
}

/** A file for Resend's `attachments`: `content` is Base64, as its API takes it. */
export interface EmailAttachment {
  filename: string;
  content: string;
}

export interface BuiltEmail {
  subject: string;
  text: string;
  html: string;
  attachments: EmailAttachment[];
}

/** One booking in a `self_service_link` email: when, how many, and its new link. */
export interface LinkLine {
  date: string;
  time: string;
  partySize: number;
  url: string;
}

/**
 * What `sendEmail` sends with, and whose Resend account that is: the one of `apiKey`, else the instance's. The key and
 * the sender address fall back to the environment each on its own. Null when either is missing and nothing is sent.
 */
export function resolveSender(
  apiKey: string | null,
  from: string,
): { account: "venue" | "instance"; key: string; from: string } | null {
  const key = apiKey || RESEND_API_KEY;
  const fromAddress = from || RESEND_FROM_EMAIL;
  if (!key || !fromAddress) return null;
  return { account: apiKey ? "venue" : "instance", key, from: fromAddress };
}

/** A self-service or waitlist leave token in a link's fragment: `#<uuid>.<secret>`. */
const CAPABILITY_LINK = /#[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\./;

const ANY_ADDRESS = /[^\s"'<>(),;:]+@[^\s"'<>(),;:]+/g;

const MAIL_ATTEMPTS = 3;
const MAIL_ATTEMPT_MS = 10_000;
const MAIL_RETRY_PAUSE_MS = 1_000;

/**
 * Posts one mail to Resend. Null when Resend takes it, else its refusal. An attempt that gets no answer in time, or
 * finds its key still in flight, is sent again with the same key and body, so the mail is not sent twice (ADR-0056).
 * Throws when the last attempt gets no answer in time.
 */
async function deliver(apiKey: string, idempotencyKey: string, body: string): Promise<{ status: number; text: string } | null> {
  for (let attempt = 1; ; attempt++) {
    const signal = AbortSignal.timeout(MAIL_ATTEMPT_MS);
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
          "Idempotency-Key": idempotencyKey,
        },
        body,
        signal,
      });
      if (res.ok) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      const refusal = { status: res.status, text: await res.text() };
      const inFlight = refusal.status === 409 && refusal.text.includes("concurrent_idempotent_requests");
      if (!inFlight || attempt === MAIL_ATTEMPTS) return refusal;
    } catch (err) {
      if (!signal.aborted || attempt === MAIL_ATTEMPTS) throw err;
    }
    await sleep(MAIL_RETRY_PAUSE_MS);
  }
}

export async function sendEmail(
  apiKey: string,
  from: string,
  to: string,
  subject: string,
  text: string,
  html?: string,
  attachments: readonly EmailAttachment[] = [],
  /** Calls that share a key and a body are one mail to Resend for 24 hours. */
  idempotencyKey: string = randomUUID(),
): Promise<void> {
  const sender = resolveSender(apiKey, from);
  if (!sender) {
    console.warn("email not sent: missing Resend API key or from address");
    return;
  }
  const post = (key: string, withAttachments: boolean) =>
    deliver(
      sender.key,
      key,
      JSON.stringify({
        from: sender.from,
        to: [to],
        subject,
        text,
        ...(html ? { html } : {}),
        // Resend's `attachments` take `filename` and a Base64 `content`; the type comes from the file name.
        ...(withAttachments && attachments.length > 0 ? { attachments } : {}),
      }),
    );
  let refusal = await post(idempotencyKey, true);
  // A calendar file must never cost the guest the mail itself: if Resend refuses the request, send it without.
  // That is another body, so it takes another key.
  if (refusal && attachments.length > 0 && (refusal.status === 400 || refusal.status === 422)) {
    refusal = await post(`${idempotencyKey}/no-attachments`, false);
  }
  // A provider may quote the mail in its refusal: no address reaches a log, and nothing of a mail with a capability link.
  const reason = (said: string) => (CAPABILITY_LINK.test(text) ? "" : `: ${said.replace(ANY_ADDRESS, "<address>")}`);
  if (refusal) throw new Error(`Resend ${refusal.status}${reason(refusal.text)}`);
}

/** The subject for `base` (`confirmation.subject` and `confirmation.subjectNoVenue`), cut to `MAX_SUBJECT_LENGTH`. */
function subjectLine(
  locale: string,
  base: string,
  venueName: string,
  slots: Record<string, string | number>,
): string {
  const withVenue = `${base}.subject` as EmailMessageId;
  const without = `${base}.subjectNoVenue` as EmailMessageId;
  const hasVenueSlot = EMAIL_CATALOGS.es[withVenue].includes("{venue}");
  if (!hasVenueSlot) return message(locale, withVenue, slots);
  if (!venueName) return message(locale, without, slots);
  const line = message(locale, withVenue, { ...slots, venue: venueName });
  if (line.length <= MAX_SUBJECT_LENGTH) return line;
  // Cut the venue name, never the day and time, and mark the cut.
  const keep = Math.max(1, venueName.length - (line.length - MAX_SUBJECT_LENGTH) - 1);
  return message(locale, withVenue, { ...slots, venue: `${venueName.slice(0, keep).trimEnd()}…` });
}

/** The longest guest name the notice shows. */
export const MAX_NOTICE_NAME = 80;

/** A guest-typed name as one safe line: control characters and line breaks become spaces, and it is cut. */
export function noticeName(raw: string | undefined): string {
  const line = (raw ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  const chars = [...line];
  return chars.length > MAX_NOTICE_NAME ? `${chars.slice(0, MAX_NOTICE_NAME - 1).join("").trimEnd()}…` : line;
}

/**
 * The first layer of C116 for a guest email: blocks 1 to 6, each left out when the venue field it takes is unset.
 * The fields are shown as stored. The credit (block 7) is the layout's `footer`.
 */
function legalFooter(locale: string, venue: EmailVenue | undefined, about: "booking" | "waitlist"): LegalFooter {
  const name = venue?.name ?? "";
  const { name: controllerName, contact, privacyNoticeUrl } = venue?.controller ?? { name: null, contact: null, privacyNoticeUrl: null };
  const why = about === "waitlist" ? "footer.whyWaitlist" : "footer.why";
  return {
    ...(controllerName
      ? {
          controller: contact
            ? message(locale, "footer.controller", { controllerName, controllerContact: contact })
            : message(locale, "footer.controllerNoContact", { controllerName }),
        }
      : {}),
    why: name ? message(locale, why, { venue: name }) : message(locale, `${why}NoVenue` as EmailMessageId),
    use: message(locale, about === "waitlist" ? "footer.useWaitlist" : "footer.use"),
    rights: message(locale, "footer.rights"),
    ...(controllerName && contact ? { objection: message(locale, "footer.object") } : {}),
    ...(privacyNoticeUrl
      ? { more: { prefix: message(locale, "footer.more", { privacyNoticeUrl: "" }), url: privacyNoticeUrl } }
      : {}),
  };
}

function brandOf(venue: EmailVenue | undefined): Pick<EmailLayout, "brand" | "accent"> {
  return venue?.name
    ? { brand: { kind: "venue", name: venue.name, ...(venue.logoUrl ? { logoUrl: venue.logoUrl } : {}) }, accent: venue.accent }
    : { brand: { kind: "opencovers" }, accent: DEFAULT_ACCENT };
}

function googleCalendarUrl(summary: string, location: string | undefined, start: Date, end: Date): string {
  const q = new URLSearchParams({ action: "TEMPLATE", text: summary, dates: `${icsInstant(start)}/${icsInstant(end)}` });
  if (location) q.set("location", location);
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

// The wording is provisional: written from the law and the AEPD guidance, with no professional review (REQ-N2). Emails to the guest carry no guest name or other typed
// text: whoever books types it, so it would put a stranger's text, links included, in the guest's inbox. The venue's
// notice keeps the same rule, so nothing a guest typed reaches either inbox. `requested` is the resolved locale
// (`resolveEmailLocale`); a locale without a catalog reads, and dates, in es.
export function buildEmail(kind: EmailKind, c: EmailContext, requested: string): BuiltEmail {
  const locale = resolveEmailLocale(requested, null);
  const venue = c.venue;
  const venueName = venue?.name ?? "";
  const toVenue = kind === "notice" || kind === "cancellation_notice";
  // A confirmation after the first version is the confirmation of a change.
  const base =
    kind === "cancellation_notice"
      ? "noticeCancelled"
      : kind === "confirmation" && c.booking && c.booking.version > 1
        ? "modification"
        : kind;
  const day = formatEmailDay(c.date, locale);
  const party = partyLabel(locale, c.partySize);
  const slots = { day, dayShort: formatEmailDayShort(c.date, locale), time: c.time, party };
  const id = (suffix: string) => `${base}.${suffix}` as EmailMessageId;
  const lead = venueName
    ? message(locale, id("lead"), { venue: venueName, ...slots })
    : message(locale, id("leadNoVenue"), slots);

  const rows: EmailRow[] = [
    { label: message(locale, "row.day"), value: day },
    { label: message(locale, "row.time"), value: c.time },
    { label: message(locale, "row.party"), value: String(c.partySize) },
  ];
  // Only the venue's own notices name the guest. They go to staff, who see the name in the agenda; the guest's
  // mails never carry it. It is plain text in a row, never a link.
  const guest = toVenue ? noticeName(c.guestName) : "";
  if (guest) rows.push({ label: message(locale, "row.guest"), value: guest });
  const service = c.service.trim();
  if (service) rows.push({ label: message(locale, "row.service"), value: service });
  if (!toVenue) {
    if (venue?.address) rows.push({ label: message(locale, "row.where"), value: venue.address, ...(venue.mapUrl ? { href: venue.mapUrl } : {}) });
    if (venue?.phone) rows.push({ label: message(locale, "row.phone"), value: venue.phone.display, href: venue.phone.href });
  }

  const blocks: EmailBlock[] = [{ kind: "paragraph", text: lead }, { kind: "summary", rows }];
  const attachments: EmailAttachment[] = [];

  if (!toVenue) {
    const cancelled = kind === "cancellation";
    if (!cancelled && venue?.mapUrl) blocks.push({ kind: "button", label: message(locale, "map.open"), url: venue.mapUrl });
    if (c.booking) {
      const summary = venueName ? message(locale, "ics.summary", { venue: venueName }) : message(locale, "ics.summaryNoVenue");
      const location = venue?.address ? [venueName, venue.address].filter(Boolean).join(", ") : undefined;
      const description = [message(locale, "ics.description", { party }), service].filter(Boolean).join(" ");
      const event: IcsEvent = {
        uid: c.booking.uid,
        sequence: c.booking.version,
        start: c.booking.startsAt,
        end: c.booking.endsAt,
        summary: cancelled ? message(locale, "ics.cancelled", { summary }) : summary,
        ...(location ? { location } : {}),
        description,
        status: cancelled ? "CANCELLED" : "CONFIRMED",
        method: cancelled ? "CANCEL" : "PUBLISH",
        stamp: c.now ?? new Date(),
        ...(cancelled ? {} : { alarm: message(locale, "ics.alarm", { time: c.time }) }),
      };
      attachments.push({ filename: cancelled ? "reserva-cancelada.ics" : "reserva.ics", content: Buffer.from(buildIcs(event), "utf8").toString("base64") });
      if (cancelled) {
        blocks.push({ kind: "note", text: message(locale, "calendar.removed") });
      } else {
        blocks.push({
          kind: "button",
          label: message(locale, "calendar.add"),
          url: googleCalendarUrl(summary, location, c.booking.startsAt, c.booking.endsAt),
          style: "secondary",
        });
        blocks.push({ kind: "note", text: message(locale, base === "modification" ? "calendar.updated" : "calendar.attached") });
      }
    }
    if (cancelled) {
      blocks.push({ kind: "paragraph", text: message(locale, "cancellation.again") });
    } else {
      blocks.push({ kind: "paragraph", text: message(locale, "confirmation.change") });
      if (c.manageUrl) {
        blocks.push({ kind: "paragraph", text: message(locale, "confirmation.manageHint") });
        blocks.push({ kind: "button", label: message(locale, "confirmation.manage"), url: c.manageUrl, showUrl: true });
        blocks.push({ kind: "note", text: message(locale, "link.private") });
      } else if (c.hasEarlierLink) {
        blocks.push({ kind: "paragraph", text: message(locale, "modification.earlierLink") });
      }
    }
  } else {
    blocks.push({ kind: "paragraph", text: message(locale, id("where")) });
  }

  const footerNote = toVenue && venueName ? message(locale, "footer.notice", { venue: venueName }) : undefined;

  const layout: EmailLayout = {
    ...brandOf(venue),
    preheader: message(locale, id("preheader"), slots),
    heading: message(locale, id("heading")),
    blocks,
    footer: message(locale, "footer"),
    ...(footerNote ? { footerNote } : {}),
    ...(toVenue ? {} : { legal: legalFooter(locale, venue, "booking") }),
    lang: locale,
  };
  return {
    subject: subjectLine(locale, base, venueName, slots),
    text: renderEmailText(layout),
    html: renderEmailHtml(layout),
    attachments,
  };
}

// The `self_service_link` kind (ADR-0017), provisional like the templates above. It
// carries only what the engine wrote: dates, times, party sizes and links. No name, note or other text a guest typed.
export function buildLinkEmail(
  lines: readonly LinkLine[],
  requested: string,
  venue?: EmailVenue,
  /** A rotation (create replay, staff reissue) ends the earlier links. A resend changes none of them. */
  { replacesEarlier = false }: { replacesEarlier?: boolean } = {},
): BuiltEmail {
  const locale = resolveEmailLocale(requested, null);
  const venueName = venue?.name ?? "";
  const blocks: EmailBlock[] = [
    { kind: "paragraph", text: message(locale, lines.length > 1 ? "link.intro.many" : "link.intro") },
    ...lines.flatMap((l): EmailBlock[] => [
      {
        kind: "summary",
        rows: [
          { label: message(locale, "row.day"), value: formatEmailDay(l.date, locale) },
          { label: message(locale, "row.time"), value: l.time },
          { label: message(locale, "row.party"), value: String(l.partySize) },
        ],
      },
      { kind: "button", label: message(locale, "link.button"), url: l.url, showUrl: true },
    ]),
    { kind: "note", text: message(locale, "link.private") },
    { kind: "paragraph", text: message(locale, replacesEarlier ? "link.outro.replaced" : "link.outro") },
  ];
  const layout: EmailLayout = {
    ...brandOf(venue),
    preheader: message(locale, "link.preheader"),
    heading: message(locale, "link.heading"),
    blocks,
    footer: message(locale, "footer"),
    legal: legalFooter(locale, venue, "booking"),
    lang: locale,
  };
  return {
    subject: subjectLine(locale, "link", venueName, {}),
    text: renderEmailText(layout),
    html: renderEmailHtml(layout),
    attachments: [],
  };
}

/** What the waitlist join email says (C70): only what the engine stored, never the guest's name. */
export interface WaitlistJoinMail {
  date: string;
  window: { from: string; to: string } | null;
  partySize: number;
  /** The leave link, `/r/waitlist?lang=<locale>#<token>` on the widget origin. */
  url: string;
}

// The waitlist join kind (ADR-0021, section 3, C70). PROVISIONAL like the templates above: its text has had no professional
// review (ADR-0040). One email per successful join, sent after the commit.
export function buildWaitlistJoinEmail(mail: WaitlistJoinMail, requested: string, venue?: EmailVenue): BuiltEmail {
  const locale = resolveEmailLocale(requested, null);
  const venueName = venue?.name ?? "";
  const day = formatEmailDay(mail.date, locale);
  const slots = { day, dayShort: formatEmailDayShort(mail.date, locale), party: partyLabel(locale, mail.partySize) };
  const rows: EmailRow[] = [{ label: message(locale, "row.day"), value: day }];
  if (mail.window) rows.push({ label: message(locale, "row.window"), value: `${mail.window.from}–${mail.window.to}` });
  rows.push({ label: message(locale, "row.party"), value: String(mail.partySize) });
  const layout: EmailLayout = {
    ...brandOf(venue),
    preheader: message(locale, "waitlist.preheader", slots),
    heading: message(locale, "waitlist.heading"),
    blocks: [
      {
        kind: "paragraph",
        text: venueName ? message(locale, "waitlist.lead", { venue: venueName }) : message(locale, "waitlist.leadNoVenue"),
      },
      { kind: "summary", rows },
      { kind: "paragraph", text: message(locale, "waitlist.leaveHint") },
      { kind: "button", label: message(locale, "waitlist.leave"), url: mail.url, showUrl: true },
      { kind: "paragraph", text: message(locale, "waitlist.outro") },
    ],
    footer: message(locale, "footer"),
    legal: legalFooter(locale, venue, "waitlist"),
    lang: locale,
  };
  return {
    subject: subjectLine(locale, "waitlist", venueName, slots),
    text: renderEmailText(layout),
    html: renderEmailHtml(layout),
    attachments: [],
  };
}

/** The demo's sign-in mail. OpenCovers sends it itself, so it is fully branded: no venue stands behind it. */
export function buildMagicLinkEmail(locale: string, url: string): BuiltEmail {
  const { lang, text: t } = magicLinkMessages(locale);
  const layout: EmailLayout = {
    brand: { kind: "opencovers" },
    preheader: t.preheader,
    heading: t.heading,
    blocks: [
      { kind: "paragraph", text: t.intro },
      { kind: "button", label: t.button, url, showUrl: true },
      { kind: "paragraph", text: t.outro },
    ],
    footer: t.footer,
    lang,
  };
  return { subject: t.subject, text: renderEmailText(layout), html: renderEmailHtml(layout), attachments: [] };
}
