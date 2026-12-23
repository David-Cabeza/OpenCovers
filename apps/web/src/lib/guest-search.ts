/** What the guest list is filtered by. The API takes a name prefix or a whole contact, so never both here. */
export type GuestSearch =
  | { name?: never; contact?: never }
  | { name: string; contact?: never }
  | { contact: string; name?: never };

const PHONE_CHARACTERS = /^[+\d\s().-]+$/;
// Fewer digits than this is no phone number: "12" is more likely the start of a name.
const MIN_PHONE_DIGITS = 6;

/** Reads typed text as the filter it means. The server normalizes a contact, so it is sent as typed. */
export function guestSearch(text: string): GuestSearch {
  const value = text.trim();
  if (value === "") return {};
  const phone = PHONE_CHARACTERS.test(value) && value.replace(/\D/g, "").length >= MIN_PHONE_DIGITS;
  return value.includes("@") || phone ? { contact: value } : { name: value };
}
