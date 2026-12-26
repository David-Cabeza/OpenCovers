import { ApiError, type Field, type Keyless, NoAnswer, type Sent } from "./client.js";

export type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

interface Failed {
  sent: Sent;
  fields?: Field[];
  retryAfter?: number;
}

// A key that is not one this server or a client generates may hold anything, so it is named and not repeated.
const PLAIN_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** For a read and for a write with a key, the only calls that may simply be sent again. */
function repeat({ idempotencyKey }: Sent): string {
  if (idempotencyKey === undefined) return "send the same call again";
  return PLAIN_KEY.test(idempotencyKey)
    ? `repeat the same call with idempotencyKey "${idempotencyKey}"`
    : "repeat the same call with the same idempotencyKey you sent";
}

const pause = ({ retryAfter }: Failed) => (retryAfter === undefined ? "a few seconds" : `${retryAfter} seconds`);

/** The next step when nobody knows whether the call was carried out. A keyless write never gets here. */
function unconfirmed(failed: Failed): string {
  const { sent } = failed;
  if (!sent.write) return `Wait ${pause(failed)} and send the same call again. If it fails again, tell the person.`;
  return `Wait ${pause(failed)} and ${repeat(sent)}. Do not send it as a new call. If it fails again, tell the person the write is unconfirmed.`;
}

// Without a key the API cannot tell a repeat from a new write, and the venue may have changed since the first one.
const READ_FIRST: Record<Keyless, string> = {
  "venue.setConfig":
    "Read venue.getConfig before you send it again. If it shows your change, it is done. If it does not, someone may have changed it since: tell the person what it reads now, and send your change only if they still want it.",
  "reservation.erasure":
    "Read reservation.search for the days of their bookings before you send it again: a booking with empty guest fields is erased. Send the same call again only if you sent a guest record id and guest.guestId still shows it. Never with a principal or a contact: a second call also erases what was booked since. Otherwise tell the person what the reads show and let them decide.",
};

/** The codes whose own text sends nothing again, so a keyless write may get them as they are. */
const KEEPS_KEYLESS = new Set(["unauthorized", "forbidden", "venue_not_found"]);

const NOTICE_ADDRESS =
  "Nothing was changed. Ask the person for the notice address, to go as noticeAddress with the same change; do not make one up.";

/** What to say of a keyless write that failed with a code, before what to read. */
function keylessLead(code: string, failed: Failed): string {
  if (code === "invalid_request") return "Nothing was written. Correct the arguments. ";
  if (code === "notice_address_required") return `${NOTICE_ADDRESS} `;
  if (code === "venue_busy" || code === "rate_limited") return `Nothing was written. Wait ${pause(failed)}. `;
  return "";
}

// Without it, "book another time" after a refused move reads as a second booking.
const KEEP_BOOKING = "If the booking already exists, change it with reservation.modify and its version, and never make a second one.";

const ONE_ZONE =
  "Take them all from one zone, which venue.floor gives for each table. If only tables of two zones together seat the party, tell the person and join them only if they ask for it.";

const OTHER_TIME = `Nothing was written. Ask reservation.availability_explain about that date, time and party size (with reservationId when you are moving a booking) and offer its nearest times, or tell the person if it has none. Book one only when the person accepts. ${KEEP_BOOKING}`;

const PARTY_TOO_SMALL =
  "Nothing was written: the venue does not take so small a party then. Tell the person. reservation.availability with the same party size shows the times that do. Do not change the party size on your own.";

// The API answers one code for every limit on the party, so this names none.
const PARTY_TOO_LARGE =
  'Nothing was written. This error does not say which limit refused the party, so do not tell the person why. Do not make a second booking, and do not change or split the party. Read venue.floor (seats and zone of every table) and reservation.availability for that date and party size (with reservationId and zone "" for a booking that exists), tell the person what can take the party, and do only what they accept. A booking that exists is changed with reservation.modify and its version: tables that add up to the party (with zone "" too if one is outside the zone of the booking), zone "" alone for any zone, or another time. With no booking yet, send reservation.create or reservation.walk_in with no zone, and with tables that add up to the party or none; if the guest was on the waitlist, then remove the entry with waitlist.cancel.';

/**
 * What to do after each code of the API that a tool can get, to reach a correct call without writing twice.
 * apps/api/test/mcp-errors.test.ts fails on a code of the API that is neither here nor declared out of reach there.
 */
export const NEXT: Record<string, string | ((failed: Failed) => string)> = {
  invalid_request: ({ fields }) =>
    fields
      ? "Nothing was written. Correct the fields named above and send the call again: missing means add it, invalid means change its value, unknown means leave it out. Do not guess a value: read it or ask the person."
      : "Nothing was written. Check every argument against the tool's description. If you chose the idempotencyKey and already used it for another write, send a new one.",
  unauthorized: "The API key is not valid. Stop and tell the person.",
  forbidden: "This key may not do this. Stop and tell the person.",
  venue_not_found: "Call venue.list and take venueId from it. If the venue the person means is not listed, tell them. Never guess an id.",
  reservation_not_found: "Take the id from reservation.agenda or reservation.search. Do not create a booking in its place.",
  waitlist_entry_not_found: "Take the id from waitlist.list. If the guest is not there, check reservation.agenda before you add them again.",
  reservation_changed:
    "this call wrote nothing. Read the reservation again with reservation.get. If it already shows your change, stop. If someone else changed what you were changing, ask the person before you send yours. Otherwise send the change with the new version.",
  invalid_transition:
    "Nothing was written: the current status or date does not allow this. Read it with reservation.get, or waitlist.list with the entry's date, and tell the person what it shows. Do not create a booking to get around it.",
  already_cancelled: "Nothing was written: the booking is already cancelled. There is nothing more to do, tell the person.",
  table_required:
    `Nothing was written: a seated booking needs a table. Take from venue.floor free tables whose seats add up to the party, send them in tables with reservation.modify and the version from reservation.get, and then call reservation.status again if you were seating. ${ONE_ZONE} If the free ones do not seat the party, tell the person.`,
  table_occupied:
    `Nothing was written: another party still sits at a table of this booking. venue.floor shows who, as the reservationId of that table. Do not mark that party on your own: ask the person whether it has left. If it has, mark it attended with reservation.status and then seat this booking again. If it has not, give this booking free tables that seat its party with reservation.modify and the version from reservation.get, and then seat it. ${ONE_ZONE}`,
  not_today:
    "Nothing was written: seating happens now, and this is not for the night running now, which ends at the day change of the venue and not at midnight. If the guests of a booking have come early, ask the person whether to move it to now. If so, send with reservation.modify the date and a time of the service running now, and the version from reservation.get, and then call reservation.status again. If not, it can be seated from 30 minutes before its time. For a guest without a booking who is here now, send reservation.walk_in without date or time. For one who comes another day, use reservation.create.",
  slot_taken: `Nothing was written: the table or the time is taken. For a guest who is here now, send reservation.walk_in without tables, so the engine picks tables free for the whole visit: venue.floor shows only this minute. For a booking that exists, name free tables that seat the party in reservation.modify (with zone "" too if one is outside the zone of the booking), and if that is refused too, tell the person. ${ONE_ZONE} waitlist.seat takes no table, so leave the entry waiting and tell the person. For a later time, call reservation.availability (with reservationId when you are moving a booking), offer another time, and take it only when the person accepts. ${KEEP_BOOKING}`,
  no_suitable_table: `Nothing was written: no tables fit this party then. If the party is already seated, do not offer another time: take from venue.floor free tables whose seats add up to the party and send them in tables, with the partySize if you were changing it, in one reservation.modify with the version from reservation.get, and if the free ones do not seat it, tell the person. ${ONE_ZONE} If it is not seated, call reservation.availability for the same date and party size (with reservationId when you are changing a booking) and offer another time, or tell the person the guest cannot be seated now. Do not change the party size or split the booking on your own. ${KEEP_BOOKING}`,
  party_size_too_large: PARTY_TOO_LARGE,
  party_size_too_small: PARTY_TOO_SMALL,
  outside_hours: OTHER_TIME,
  lead_time_violation: OTHER_TIME,
  beyond_booking_horizon: OTHER_TIME,
  date_blocked: OTHER_TIME,
  guest_booking_limit:
    "Nothing was written: this guest already holds the most bookings the venue allows for that night. Read reservation.agenda for that night and tell the person. Do not book under another name or contact.",
  booking_declined:
    "Nothing was written. Tell the person the venue cannot take this booking and that the guest should contact it. Do not retry, and do not use another name or contact.",
  venue_not_accepting:
    "Nothing was written: the venue is not taking bookings. Tell the person. Do not retry until they say it is on again.",
  notice_address_required: NOTICE_ADDRESS,
  expired_cursor: "Call reservation.events again without cursor. Older events are gone: reservation.search shows the bookings as they are now.",
  rate_limited: ({ sent, retryAfter }) =>
    `Nothing was written. Wait ${retryAfter === undefined ? "a minute" : `${retryAfter} seconds`} and then ${repeat(sent)}.`,
  venue_busy: (failed) => `Nothing was written. Wait ${pause(failed)} and then ${repeat(failed.sent)}.`,
  idempotency_in_flight: (failed) => `Wait ${pause(failed)} and then ${repeat(failed.sent)}.`,
  transient: unconfirmed,
  unknown_outcome: unconfirmed,
  // Outside the contract: only a hosted demo sends it.
  demo_limit_reached: "Nothing was written: this demo sandbox is full. Tell the person. Do not retry.",
};

const NO_ADVICE =
  "This version of the tools has no advice for this code. Do not send the call again with other values. Read the current state and tell the person the code.";

function advice(err: ApiError): string {
  const failed: Failed = { ...err.details, sent: err.details.sent ?? { write: false } };
  const { keyless } = failed.sent;
  if (keyless && !KEEPS_KEYLESS.has(err.code)) return keylessLead(err.code, failed) + READ_FIRST[keyless];
  const row = Object.hasOwn(NEXT, err.code) ? NEXT[err.code]! : err.retryable || err.status >= 500 ? unconfirmed : NO_ADVICE;
  return typeof row === "string" ? row : row(failed);
}

function retrySuffix(retryable: boolean | undefined): string {
  if (retryable === undefined) return "";
  return retryable ? " (retryable)" : " (not retryable)";
}

function fieldsSuffix(fields: Field[] | undefined): string {
  if (!fields) return "";
  return ` (fields: ${fields.map(({ path, problem }) => (problem ? `${path} ${problem}` : path)).join(", ")})`;
}

function waitSuffix(retryAfter: number | undefined): string {
  return retryAfter === undefined ? "" : ` (retry after ${retryAfter} s)`;
}

function message(err: unknown): string {
  if (err instanceof ApiError) {
    const { fields, retryAfter } = err.details;
    return `API error ${err.status}: ${err.code}${retrySuffix(err.retryable)}${fieldsSuffix(fields)}${waitSuffix(retryAfter)}\nNext: ${advice(err)}`;
  }
  if (err instanceof NoAnswer) {
    const code = err.sent.write ? "unknown_outcome" : "transient";
    const status = err.status === undefined ? "" : ` (HTTP ${err.status})`;
    const doubt = err.sent.write ? " The write may or may not have happened." : "";
    const next = err.sent.keyless ? READ_FIRST[err.sent.keyless] : unconfirmed(err);
    return `No usable answer${status}: ${code} (retryable)${waitSuffix(err.retryAfter)}.${doubt}\nNext: ${next}`;
  }
  return err instanceof Error ? err.message : String(err);
}

export function fail(err: unknown): ToolResult {
  return { isError: true, content: [{ type: "text", text: message(err) }] };
}
