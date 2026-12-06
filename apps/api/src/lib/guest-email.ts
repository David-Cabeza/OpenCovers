import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { venueOnlineBooking, venues } from "../db/schema";
import { mailIdentity } from "../demo/limits";
import { resolveSender } from "./mailer";
import { publicAddress } from "./public-booking";
import type { Db } from "./venue";

// Guest email on by default once the venue has confirmed (ADR-0041, C115). Every reader of the switch asks here: the
// stored column says what the venue chose, and only `guestEmail` says whether mail goes out.

/** The version of the fixed footer text a confirmation was made against. */
export const EMAIL_TEMPLATE = "pie-v1";

export type NotificationsChoice = "on" | "off" | "default";
export type EmailMissing = "sender" | "controllerName" | "controllerContact" | "privacyNoticeUrl" | "confirmation";

export interface EmailDefault {
  ready: boolean;
  missing: EmailMissing[];
  confirmedAt: string | null;
  digest: string;
}

type VenueRow = typeof venues.$inferSelect;
/** What the rule reads of a venue. A save passes the values it is about to store. */
export type GuestEmailVenue = Pick<
  VenueRow,
  | "notificationsEnabled"
  | "resendApiKey"
  | "fromEmail"
  | "emailConfirmedAt"
  | "emailConfirmedDigest"
  | "publicProfileEnabled"
  | "publicStreet"
  | "publicPostalCode"
  | "publicLocality"
  | "publicPhone"
>;

export const isNotificationsChoice = (value: unknown): value is NotificationsChoice =>
  value === "on" || value === "off" || value === "default";

export const choiceOf = (stored: boolean | null): NotificationsChoice =>
  stored === null ? "default" : stored ? "on" : "off";

export const storedChoice = (choice: NotificationsChoice): boolean | null =>
  choice === "default" ? null : choice === "on";

/** The digest of what a confirmation covers (C115). Not the instance's sender, a key, or a name of a person. */
export function identityDigest(parts: {
  account: "venue" | "instance" | "none";
  fromEmail: string;
  controllerName: string | null;
  contact: string | null;
  privacyNoticeUrl: string | null;
}): string {
  return createHash("sha256")
    .update(JSON.stringify([parts.account, parts.fromEmail, parts.controllerName, parts.contact, parts.privacyNoticeUrl]))
    .digest("hex");
}

/**
 * Whether guest email goes out now, with what, and where the venue stands on the default. `sender` is null when
 * nothing is sent: the choice, the identity and the account every send goes through, in one place (C115, C112).
 */
export async function guestEmail(db: Db, venueId: string, venue: GuestEmailVenue) {
  const identity = await mailIdentity(db, venueId, venue);
  const resolved = resolveSender(identity.apiKey, identity.from);
  const [settings] = await db
    .select({
      controllerName: venueOnlineBooking.controllerName,
      controllerContact: venueOnlineBooking.controllerContact,
      privacyNoticeUrl: venueOnlineBooking.privacyNoticeUrl,
    })
    .from(venueOnlineBooking)
    .where(eq(venueOnlineBooking.venueId, venueId))
    .limit(1);
  const controllerName = settings?.controllerName ?? null;
  const privacyNoticeUrl = settings?.privacyNoticeUrl ?? null;
  // The contact of C110 as the public answers resolve it.
  const contact = settings?.controllerContact ?? publicAddress(venue as VenueRow) ?? venue.publicPhone ?? null;
  const digest = identityDigest({
    account: resolved?.account ?? "none",
    fromEmail: identity.from,
    controllerName,
    contact,
    privacyNoticeUrl,
  });
  const missing: EmailMissing[] = [];
  if (!resolved) missing.push("sender");
  if (controllerName === null) missing.push("controllerName");
  if (contact === null) missing.push("controllerContact");
  if (privacyNoticeUrl === null) missing.push("privacyNoticeUrl");
  if (venue.emailConfirmedDigest !== digest) missing.push("confirmation");
  const choice = choiceOf(venue.notificationsEnabled);
  const effective = choice === "on" || (choice === "default" && missing.length === 0);
  return {
    choice,
    effective,
    sender: effective ? resolved : null,
    emailDefault: {
      ready: missing.length === 0,
      missing,
      confirmedAt: venue.emailConfirmedAt?.toISOString() ?? null,
      digest,
    } satisfies EmailDefault,
  };
}
