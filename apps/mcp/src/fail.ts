import { ApiError, type Field, NoAnswer, type Sent } from "./client.js";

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

function repeat({ idempotencyKey }: Sent): string {
  if (idempotencyKey === undefined) return "send the same call again";
  return PLAIN_KEY.test(idempotencyKey)
    ? `repeat the same call with idempotencyKey "${idempotencyKey}"`
    : "repeat the same call with the same idempotencyKey you sent";
}

/** The next step when nobody knows whether the call was carried out. */
function unconfirmed({ sent }: Failed): string {
  if (!sent.write) return "Wait a few seconds and send the same call again. If it fails again, tell the person.";
  if (sent.idempotencyKey === undefined) {
    return "This write takes no idempotencyKey. After venue.setConfig, read venue.getConfig and send the change again only if it is not there. reservation.erasure is safe to send again: it erases nothing twice, and counts 0 for what an earlier call erased.";
  }
  return `Wait a few seconds and ${repeat(sent)}. Do not send it as a new call. If it fails again, tell the person the write is unconfirmed.`;
}

// Without it, "book another time" after a refused move reads as a second booking.
const KEEP_BOOKING = "If the booking already exists, change it with reservation.modify and its version, and never make a second one.";

const OTHER_TIME = `Nothing was written. Ask reservation.availability_explain about that date, time and party size (with reservationId when you are moving a booking) and offer its nearest times, or tell the person if it has none. Book one only when the person accepts. ${KEEP_BOOKING}`;

const PARTY_SIZE =
  "Nothing was written: the venue does not take this party size then. Tell the person. reservation.availability with the same party size shows the times that do. Do not change the party size or split the booking on your own.";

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
    "this call wrote nothing. Read the reservation again with reservation.get. If it already shows your change, stop. Otherwise send the change with the new version only if it still makes sense.",
  invalid_transition:
    "Nothing was written: the current status or date does not allow this. Read it with reservation.get, or waitlist.list with the entry's date, and tell the person what it shows. Do not create a booking to get around it.",
  already_cancelled: "Nothing was written: the booking is already cancelled. There is nothing more to do, tell the person.",
  table_required:
    "Nothing was written: a seated booking needs a table. Take a free one from venue.floor, send it in tables with reservation.modify and the version from reservation.get, and then call reservation.status again if you were seating.",
  slot_taken: `Nothing was written: the table or the time is taken. For a guest who is here now, take a free table from venue.floor (tables in reservation.walk_in, or in reservation.modify for a booking that exists); waitlist.seat takes no table, so leave the entry waiting and tell the person. For a later time, call reservation.availability (with reservationId when you are moving a booking), offer another time, and take it only when the person accepts. ${KEEP_BOOKING}`,
  no_suitable_table: `Nothing was written: no tables fit this party then. Call reservation.availability for the same date and party size (with reservationId when you are changing a booking) and offer another time, or tell the person the guest cannot be seated now. Do not change the party size or split the booking on your own. ${KEEP_BOOKING}`,
  party_size_too_large: PARTY_SIZE,
  party_size_too_small: PARTY_SIZE,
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
  notice_address_required:
    "Nothing was changed. Ask the person for the notice address and send it as noticeAddress in the same venue.setConfig call. Do not make one up.",
  expired_cursor: "Call reservation.events again without cursor. Older events are gone: reservation.search shows the bookings as they are now.",
  rate_limited: ({ sent, retryAfter }) =>
    `Nothing was written. Wait ${retryAfter === undefined ? "a minute" : `${retryAfter} seconds`} and then ${repeat(sent)}.`,
  venue_busy: ({ sent }) => `Nothing was written. Wait a few seconds and then ${repeat(sent)}.`,
  idempotency_in_flight: ({ sent }) => `Wait a few seconds and then ${repeat(sent)}.`,
  transient: unconfirmed,
  unknown_outcome: unconfirmed,
  // Outside the contract: only a hosted demo sends it.
  demo_limit_reached: "Nothing was written: this demo sandbox is full. Tell the person. Do not retry.",
};

const NO_ADVICE =
  "This version of the tools has no advice for this code. Do not send the call again with other values. Read the current state and tell the person the code.";

function nextStep(err: ApiError): string {
  const failed: Failed = { ...err.details, sent: err.details.sent ?? { write: false } };
  const row = Object.hasOwn(NEXT, err.code) ? NEXT[err.code]! : err.retryable || err.status >= 500 ? unconfirmed : NO_ADVICE;
  return `\nNext: ${typeof row === "string" ? row : row(failed)}`;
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
    return `API error ${err.status}: ${err.code}${retrySuffix(err.retryable)}${fieldsSuffix(fields)}${waitSuffix(retryAfter)}${nextStep(err)}`;
  }
  if (err instanceof NoAnswer) {
    const code = err.sent.write ? "unknown_outcome" : "transient";
    const status = err.status === undefined ? "" : ` (HTTP ${err.status})`;
    const doubt = err.sent.write ? " The write may or may not have happened." : "";
    return `No usable answer${status}: ${code} (retryable)${waitSuffix(err.retryAfter)}.${doubt}\nNext: ${unconfirmed(err)}`;
  }
  return err instanceof Error ? err.message : String(err);
}

export function fail(err: unknown): ToolResult {
  return { isError: true, content: [{ type: "text", text: message(err) }] };
}
