// What an email may say about the venue: only fields the venue itself set and the engine validated (name, public
// profile address and phone, theme colors and logo). Everything is optional and left out cleanly when missing.
// A guest's own text is never part of it.

import { accentFor, type EmailAccent } from "./email-layout";
import { effectiveLogoUrl, type VenueLogo } from "./logo";
import type { Theme } from "./online-booking";
import { publicAddress } from "./contact";

export interface EmailVenue {
  name: string;
  /** The address as one line, e.g. `Calle Mayor 1, 28013 Madrid`, when the venue set a street or a locality. */
  address?: string;
  /** A plain map search URL for the address, with no tracking parameters. */
  mapUrl?: string;
  phone?: { display: string; href: string };
  /** The effective logo (C121): the uploaded one, else the theme's, and only an https URL. */
  logoUrl?: string;
  accent: EmailAccent;
  /** What the venue stored about who answers for a guest's data (C110), for the first layer of C116. Null when unset. */
  controller: { name: string | null; contact: string | null; privacyNoticeUrl: string | null };
}

/** The venue's own words about its data controller, as stored (C110). Fields that are unset are null. */
export interface EmailController {
  controllerName: string | null;
  controllerContact: string | null;
  privacyNoticeUrl: string | null;
}

interface VenueRow {
  name: string;
  publicStreet: string | null;
  publicLocality: string | null;
  publicPostalCode: string | null;
  publicPhone: string | null;
}

const clean = (value: string | null | undefined): string => (value ?? "").replace(/\s+/g, " ").trim();

/** The venue facts for an email, from its row, the theme of its online-booking settings and its uploaded logo. */
export function emailVenue(row: VenueRow, theme: Theme = {}, controller?: EmailController, upload: VenueLogo | null = null): EmailVenue {
  const name = clean(row.name);
  const street = clean(row.publicStreet);
  const town = [clean(row.publicPostalCode), clean(row.publicLocality)].filter(Boolean).join(" ");
  const address = [street, town].filter(Boolean).join(", ");
  const phone = clean(row.publicPhone);
  const tel = phone.replace(/[^0-9+]/g, "");
  const logo = effectiveLogoUrl(theme, upload);
  return {
    name,
    ...(address ? { address, mapUrl: mapSearchUrl([name, address].filter(Boolean).join(", ")) } : {}),
    ...(tel.replace(/\D/g, "").length >= 5 ? { phone: { display: phone, href: `tel:${tel}` } } : {}),
    ...(logo ? { logoUrl: logo } : {}),
    accent: accentFor(theme.colors, theme.darkColors),
    controller: {
      name: clean(controller?.controllerName) || null,
      contact: clean(controller?.controllerContact) || null,
      privacyNoticeUrl: clean(controller?.privacyNoticeUrl) || null,
    },
  };
}

/**
 * The controller fields of an email for a venue: the stored name and notice URL, and the contact of C110 as
 * resolved (its own contact, else the public address, else the public phone). The name is not defaulted: a venue
 * with none leaves block 1 of C116 out.
 */
export function emailController(
  venue: Parameters<typeof publicAddress>[0] & { publicPhone: string | null },
  settings: Partial<EmailController> | null | undefined,
): EmailController {
  return {
    controllerName: settings?.controllerName ?? null,
    controllerContact: settings?.controllerContact ?? publicAddress(venue) ?? venue.publicPhone,
    privacyNoticeUrl: settings?.privacyNoticeUrl ?? null,
  };
}

/** A Google Maps search for `query`: a plain link, no tracking. */
export function mapSearchUrl(query: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}
