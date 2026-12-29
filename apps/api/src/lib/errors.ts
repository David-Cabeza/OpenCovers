import { MAX_REPORTED, type FieldProblem, type Problem } from "./body";

// retryable: repeating the same request, unchanged, may succeed later.
// False when the caller must change something first (inputs, credentials, state).
export const ERRORS = {
  invalid_request: { status: 400, retryable: false },
  invalid_invitation: { status: 400, retryable: false },
  invitation_not_found: { status: 404, retryable: false },
  invitation_redeemed: { status: 409, retryable: false },
  member_not_found: { status: 404, retryable: false },
  last_admin: { status: 409, retryable: false },
  unauthorized: { status: 401, retryable: false },
  forbidden: { status: 403, retryable: false },
  venue_creation_closed: { status: 403, retryable: false },
  reservation_not_found: { status: 404, retryable: false },
  waitlist_entry_not_found: { status: 404, retryable: false },
  venue_not_found: { status: 404, retryable: false },
  guest_not_found: { status: 404, retryable: false },
  guest_merged: { status: 409, retryable: false },
  guest_not_merged: { status: 409, retryable: false },
  unmerge_unavailable: { status: 409, retryable: false },
  slot_taken: { status: 409, retryable: false },
  no_suitable_table: { status: 409, retryable: false },
  table_required: { status: 409, retryable: false },
  // A move to `seated` at a table where another party still sits (C159).
  table_occupied: { status: 409, retryable: false },
  // A party of a later day, seated by its booking or as a walk-in (C159).
  not_today: { status: 409, retryable: false },
  invalid_transition: { status: 409, retryable: false },
  // A new booking by a key at a venue whose `enabled` is off (C108).
  venue_not_accepting: { status: 409, retryable: false },
  already_cancelled: { status: 409, retryable: false },
  notice_address_required: { status: 409, retryable: false },
  public_profile_incomplete: { status: 409, retryable: false },
  party_size_too_large: { status: 400, retryable: false },
  party_size_too_small: { status: 400, retryable: false },
  outside_hours: { status: 400, retryable: false },
  lead_time_violation: { status: 400, retryable: false },
  beyond_booking_horizon: { status: 400, retryable: false },
  date_blocked: { status: 400, retryable: false },
  guest_booking_limit: { status: 409, retryable: false },
  expired_cursor: { status: 400, retryable: false },
  table_not_found: { status: 404, retryable: false },
  floor_item_not_found: { status: 404, retryable: false },
  key_conflict: { status: 409, retryable: false },
  // A table or a service sent with `createOnly` under an id or name the venue already has (C79).
  already_exists: { status: 409, retryable: false },
  webhook_not_found: { status: 404, retryable: false },
  webhook_url_rejected: { status: 400, retryable: false },
  webhook_limit_reached: { status: 409, retryable: false },
  blocklist_entry_not_found: { status: 404, retryable: false },
  blocklist_limit_reached: { status: 409, retryable: false },
  rate_limited: { status: 429, retryable: true },
  transient: { status: 500, retryable: true },
  // A reservation write that waited too long for another write of the venue, or lost a deadlock. Nothing was written.
  venue_busy: { status: 503, retryable: true },
  // The next seven are in the vocabulary but no route emits them yet.
  booking_declined: { status: 409, retryable: false },
  idempotency_in_flight: { status: 409, retryable: true },
  unknown_outcome: { status: 503, retryable: true },
  email_required: { status: 400, retryable: false },
  confirmation_required: { status: 409, retryable: false },
  approval_required: { status: 409, retryable: false },
  stale_second_factor: { status: 403, retryable: false },
  // The public booking channel of ADR-0017. In the contract, not emitted until stages 2 to 4.
  online_booking_incomplete: { status: 409, retryable: false },
  online_booking_limit: { status: 409, retryable: false },
  self_service_link_invalid: { status: 404, retryable: false },
  self_service_closed: { status: 409, retryable: false },
  reservation_changed: { status: 409, retryable: false },
  // The public waitlist of ADR-0021 (stage 11): a join refused for a closed date, the waitlist off, email off or a cap.
  waitlist_unavailable: { status: 409, retryable: false },
  // Turning online booking on, or clearing the notice of one that is on (ADR-0036, C109).
  privacy_notice_required: { status: 409, retryable: false },
  // The digest sent to confirm the email identity is not the one stored now (ADR-0041, C115).
  email_identity_changed: { status: 409, retryable: false },
  // A body of a type the route under `/api/auth` does not take (lib/auth-body.ts).
  unsupported_media_type: { status: 415, retryable: false },
  // The venue logo upload of ADR-0042 (C118, C119).
  logo_too_large: { status: 413, retryable: false },
  logo_unsupported_type: { status: 415, retryable: false },
  logo_bad_dimensions: { status: 422, retryable: false },
  logo_upload_unavailable: { status: 409, retryable: false },
} as const satisfies Record<
  string,
  { status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 429 | 500 | 503; retryable: boolean }
>;

export type ErrorCode = keyof typeof ERRORS;

export function errorBody(code: ErrorCode) {
  return { code, message: code, retryable: ERRORS[code].retryable };
}

const PROBLEM_TEXT: Record<Problem, string> = {
  unknown: "Unknown",
  missing: "Missing",
  invalid: "Invalid",
  unchangeable: "Cannot change",
};

/** A name `checkFields` does not repeat reads `?`, so the sentence says that is meant and the answer is not broken. */
function problemText({ path, problem, allowed }: FieldProblem, noun: "field" | "query parameter"): string {
  if (problem === "unknown" && /(^|\.)\?$/.test(path)) {
    return `Unrecognized ${noun}, its name is not repeated here: ${path}`;
  }
  return `${PROBLEM_TEXT[problem]} ${noun}: ${path}${allowed ? `, which takes ${allowed.join(", ")}` : ""}`;
}

const NOTHING_TO_NAME = {
  field: "The body must be a JSON object",
  "query parameter": "The query must be UTF-8 text of at most 4096 characters",
};

/** `invalid_request` that names what is wrong (C94, C155). It carries names and the values taken, never a sent value. */
export function invalidBodyError(problems: FieldProblem[], noun: "field" | "query parameter" = "field") {
  if (problems.length === 0) return { ...errorBody("invalid_request"), message: NOTHING_TO_NAME[noun] };
  const fields = problems.slice(0, MAX_REPORTED);
  const sentences = fields.map((f) => problemText(f, noun));
  if (problems.length > fields.length) sentences.push("There are more, not named here");
  return { ...errorBody("invalid_request"), message: sentences.join(". "), details: { fields } };
}
