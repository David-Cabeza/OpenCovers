import { createHmac } from "node:crypto";
import {
  getCountries,
  getCountryCallingCode,
  isSupportedCountry,
  parseIncompletePhoneNumber,
  parsePhoneNumberFromString,
  type CountryCode,
} from "libphonenumber-js";
import { ZONE_COUNTRIES } from "./zone-countries";
import type { ContactKey } from "../db/stored-types";
export type { ContactKey };

/** The longest contact any write takes. A longer address does not fit the guest index and used to answer 500. */
export const MAX_CONTACT_LENGTH = 254;

const EMAIL = /^[^\s@]+@[^\s@]+$/;

export function normalizeContact(
  raw: string,
  defaultCountry: CountryCode | null,
): ContactKey | null {
  if (raw.includes("@")) {
    const email = raw.trim().normalize("NFC").toLowerCase();
    return EMAIL.test(email) ? { kind: "email", value: email } : null;
  }
  const phone = parsePhoneNumberFromString(raw, {
    defaultCountry: defaultCountry ?? undefined,
    extract: false,
  });
  return phone?.isValid() ? { kind: "phone", value: phone.number } : null;
}

const CALLING_CODES = new Set<string>(getCountries().map((country) => getCountryCallingCode(country)));

/** No calling code is the start of another. */
const callingCodeOf = (digits: string) =>
  [1, 2, 3].map((length) => digits.slice(0, length)).find((code) => CALLING_CODES.has(code)) ?? "";

/** How a phone starts where people also dial it without its area code, and how many digits they dial then. */
const LOCAL_DIGITS: Record<string, number> = {
  1242: 7, 1246: 7, 1264: 7, 1268: 7, 1284: 7, 1340: 7, 1345: 7, 1441: 7, 1473: 7, 1649: 7, 1664: 7, 1670: 7, 1671: 7,
  1684: 7, 1721: 7, 1758: 7, 1767: 7, 1784: 7, 1868: 7, 1869: 7,
  26120: 7, 3780549: 6, 441481: 6, 441534: 6, 441624: 6, 6723: 5,
};

/** Every way of typing a normalized phone without its country code, as digits: the whole number, never only its end. */
export function numbersOf(phone: string): string[] {
  const digits = phone.slice(1);
  if (digits.startsWith("54")) {
    // In Argentina a mobile is dialled with a 15 after its area code, or without it, and stored with a 9.
    const line = lineOf(phone).slice(3);
    return [line, `9${line}`, ...[2, 3, 4].map((area) => `${line.slice(0, area)}15${line.slice(area)}`)];
  }
  const local = Object.keys(LOCAL_DIGITS).find((start) => digits.startsWith(start));
  return [digits.slice(callingCodeOf(digits).length), ...(local ? [digits.slice(-LOCAL_DIGITS[local]!)] : [])];
}

/** The phone line. An Argentine mobile is the same line with the 9 and without it. */
export function lineOf(phone: string): string {
  return phone.replace(/^\+549/, "+54");
}

/** What `text` says in the country of `phone`: a phone, or null when nobody there would read one in it. */
export function readWhere(text: string, phone: string): string | null {
  const country = parsePhoneNumberFromString(phone)?.country;
  return (country && normalizeContact(text, country)?.value) ?? null;
}

/** A phone has at most this many digits. */
const MOST_DIGITS = 15;

const digitGroups = (text: string) => text.split(/\P{Nd}+/u).map(asciiDigits).filter((group) => group !== "");

/** Every run of digits in `text` that ends where a group of digits ends, whatever is before it or between its groups. */
export function* digitRuns(text: string): Generator<string> {
  let before = "";
  for (const group of digitGroups(text)) {
    before = (before + group).slice(-MOST_DIGITS - 5);
    for (let length = 4; length <= Math.min(MOST_DIGITS, before.length); length++) yield before.slice(-length);
  }
}

/**
 * Whether `text` holds `number`, one of the ways of typing `phone`, as a number of its own. What is before it can be its
 * prefix or something else, never the rest of a longer number: 345 678 is not in 712 345 678.
 */
export function holdsNumber(text: string, number: string, phone: string): boolean {
  const typed = new RegExp(`${[...number].join(" ?")}(?!\\d)`, "g");
  const prefix = new RegExp(`(^| )(?:(?:00|011|0011|010|810) ?)?(?:${callingCodeOf(phone.slice(1))} ?)?0? ?$`);
  return text.split(/\p{L}+/u).some((part) => {
    const digits = digitGroups(part).join(" ");
    return [...digits.matchAll(typed)].some(({ index }) => {
      const before = digits.slice(Math.max(0, index - 2 * MOST_DIGITS), index).replace(prefix, "$1");
      return before === "" || (before.endsWith(" ") && (number.length > 7 || !/(?:^| )\d{3,6} $/.test(before)));
    });
  });
}

/** The numbers someone typed in `text`, each from its first digit. A digit alone before one can be a party size. */
export function typedNumbers(text: string): Set<string> {
  const found = new Set<string>();
  for (const run of text.split(/[^\p{Nd}\s.()\p{Pd}]+/u)) {
    const groups = digitGroups(run);
    for (const first of groups[0]?.length === 1 ? [0, 1] : [0]) {
      let number = "";
      for (const group of groups.slice(first)) {
        number += group;
        if (number.length > MOST_DIGITS) break;
        if (number.length >= 8) found.add(number);
      }
    }
  }
  const all = asciiDigits(text.slice(0, MAX_CONTACT_LENGTH));
  if (all.length >= 5 && all.length < 8) found.add(all);
  return found;
}

/** The digits of `raw`, in any script, as ASCII. */
function asciiDigits(raw: string): string {
  return parseIncompletePhoneNumber(raw).replace("+", "");
}

/** A normalized contact back as a key: only an email holds an `@`. */
export function contactKeyOf(value: string): ContactKey {
  return { kind: value.includes("@") ? "email" : "phone", value };
}

/** What a row stores of its contact: "" when nobody could read it, so that null only marks a row nobody tried to read. */
export function storedReading(raw: string, read: ContactKey | null): string | null {
  return raw === "" ? null : (read?.value ?? "");
}

declare const blocklistHashBrand: unique symbol;
export type BlocklistHash = string & { readonly [blocklistHashBrand]: true };

export interface BlocklistKey {
  readonly id: string;
  readonly secret: Buffer;
}

export interface BlocklistDigest {
  kind: ContactKey["kind"];
  keyId: string;
  hash: BlocklistHash;
}

export function blocklistKey(secret: Buffer): BlocklistKey {
  const id = createHmac("sha256", secret)
    .update("opencovers-blocklist-key-id")
    .digest("hex")
    .slice(0, 16);
  return { id, secret };
}

/** ADR-0018: HMAC of the normalized contact under a key derived per venue. */
export function blocklistHash(
  key: BlocklistKey,
  venueId: string,
  contact: ContactKey,
): BlocklistDigest {
  const venueKey = createHmac("sha256", key.secret)
    .update(`opencovers-blocklist-v1:${venueId}`)
    .digest();
  const hash = createHmac("sha256", venueKey)
    .update(`${contact.kind}:${contact.value}`)
    .digest("hex") as BlocklistHash;
  return { kind: contact.kind, keyId: key.id, hash };
}

export function toCountryCode(value: unknown): CountryCode | null {
  return typeof value === "string" && isSupportedCountry(value) ? value : null;
}

export function venueCountry(venue: {
  phoneCountry: string | null;
  timezone: string;
}): CountryCode | null {
  return toCountryCode(venue.phoneCountry ?? ZONE_COUNTRIES[venue.timezone]);
}

/** The venue columns the public address reads, so this module needs no database types. */
type PublicAddressFields = {
  publicProfileEnabled: boolean;
  publicStreet: string | null;
  publicPostalCode: string | null;
  publicLocality: string | null;
};

/** The public profile's address as one line (C64), or null while the profile is off or holds no street. */
export function publicAddress(venue: PublicAddressFields): string | null {
  const street = venue.publicStreet?.trim();
  if (!venue.publicProfileEnabled || !street) return null;
  const city = [venue.publicPostalCode?.trim(), venue.publicLocality?.trim()].filter(Boolean).join(" ");
  return city ? `${street}, ${city}` : street;
}
