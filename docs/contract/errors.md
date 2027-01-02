# Error vocabulary

Every error response is `{"code": "...", "message": "...", "retryable": true|false}`. The `code` is one of the values below and is the stable contract. The `message` is human-readable and may change.

`retryable` is `true` when repeating the same request, unchanged, may succeed later: after the `Retry-After` of a `429`, or with the same idempotency key for a write. It is `false` when the caller must change something first, such as the input, the credentials, or its view of the venue (a `slot_taken` means query availability again, not retry). Each code below says which it is.

## Request errors

- `invalid_request`: the request is malformed or fails validation. A body over 16 KB under `/v1/public/`, over 1 KB on `POST /v1/invitations/check` or over 256 KB elsewhere gets it, a `Host` header that names no valid host gets it, an address over 1,024 characters with percent escapes that are not UTF-8 gets it, and so does a staff write made with a session cookie whose body is not `application/json`. The logo upload has its own size limit (`logo_too_large`) and takes an image body: with a session cookie it gets `invalid_request` only for a type a page can send without a CORS preflight (`text/plain`, `application/x-www-form-urlencoded`, `multipart/form-data`) or a body with no type. A staff reservation or waitlist write also gets it for a field it does not take, a wrong type, a number out of range, a body that is not a JSON object, malformed JSON or a missing body (C94). `PUT /config` and erasure answer it the same way, `details.fields` included, and a range that is checked against the stored value names its field (C94). Every operation under `/v1` gets it for a query parameter it does not take, a value the parameter does not take, a required one left out or one sent twice, with the same `details.fields` and, for a closed list, its values in `allowed` (C155). A name that is not a plain identifier reads `?`, and the `message` says so. An erasure also gets it unless it names exactly one of `guestId`, `principal` and `unreadContact`. A modify that changes the date or the time without `version` gets it too, with the problem `missing` on the path `version` (C87). Its `details.fields` lists `{ "path", "problem" }`, with `problem` one of `unknown`, `missing`, `invalid` or `unchangeable`. It names at most 20 fields and parameters, says in `message` when there are more, and never repeats a sent value. `details` is absent when no single field is at fault, such as a body that is not an object. No route answers `unchangeable` today. Not retryable.
- `venue_not_found`: the venue does not exist, or the caller cannot see it. Indistinguishable from not found. Not retryable.
- `reservation_not_found`: the reservation does not exist, or the caller cannot see it. Not retryable.
- `waitlist_entry_not_found`: the waitlist entry does not exist, or the caller cannot see it. Not retryable.
- `guest_not_found`: the guest does not exist, belongs to another venue, was merged into another guest, or was cleared by retention. Indistinguishable from not found. Not retryable.

## Public profile

- `public_profile_incomplete`: the public profile cannot be turned on without a venue name, `street`, `locality` and `country`, or a `latitude` was given without a `longitude` (or the reverse). `409`. Nothing changed. Not retryable.

## Online booking and the self-service link

The guest-facing routes under `/v1/public/` and the `online-booking` settings. See [ADR-0017](../adr/0017-booking-widget-and-self-service-link.md). An unknown, rotated or disabled booking key answers `venue_not_found`, as an unknown venue does, and so does the key of a venue whose `enabled` is false (C108).

- `online_booking_incomplete`: online booking cannot be turned on without a venue name and at least one service bookable online, meaning a service named in `services` (any service when it is null) that opens on at least one of the online `weekdays`. `409`. Nothing changed. Not retryable.
- `email_identity_changed`: the digest sent to `POST /venues/{venueId}/config/email-identity` is not the digest of the sender, the controller, the contact and the notice URL stored now, because one of them changed after the caller read it (C115). Read the configuration again, show the new values, then send the new `emailDefault.digest`. `409`. Nothing changed. Not retryable.
- `privacy_notice_required`: online booking cannot be on without the venue's privacy notice. The save would turn it on while the venue holds no `privacyNoticeUrl`, or would clear the URL of a venue that is on with one (C109). Send the URL, in the same body if it turns online booking on, or turn online booking off first to clear it. `409`. Nothing changed. Not retryable.
- `online_booking_limit`: the contact already holds the venue's `maxOpenBookingsPerContact` future `booked` bookings made online. Public create only. `409`. Nothing is booked. Not retryable.
- `self_service_link_invalid`: the self-service token does not work. It is missing or malformed, its id is unknown, its secret is wrong, or the link expired, was revoked, or belongs to an erased booking. One answer for every cause, which names no venue and no booking. `404`. Not retryable.
- `self_service_closed`: the booking can no longer be changed or cancelled through the link, because it is not `booked` or it starts within the venue's `selfServiceCutoffMinutes`. Reading through the link still works. `409`. Not retryable.
- `reservation_changed`: the `version` sent with a self-service modify, or with a staff modify (C87), is not the stored version, because the booking changed after the caller read it. Read it again, then send the change with the new version. A staff modify that sends no `version` is not checked, and one that changes the date or the time must send it. An undo of a status change must send it (C158). The acknowledgement of a late notice must send it, and a newer notice makes it fail with this code (C124). `409`. Nothing changed. Not retryable.
- `waitlist_unavailable`: the public waitlist join cannot take this entry. The venue's waitlist or email is off, the date is closed or outside the booking window, or a cap is reached (per contact, per contact and date, or per date in the venue). One answer for every cause, which does not say which. Public waitlist join only ([ADR-0021](../adr/0021-widget-day-status-zones-waitlist.md), C68 to C71). `409`. Nothing is written and no email is sent. Not retryable.

## Auth

- `unauthorized`: the caller is not authenticated. Not retryable.
- `forbidden`: the caller is authenticated but lacks the role for the operation, or made a write with a session cookie from an `Origin` the instance does not trust (`BETTER_AUTH_URL`, `TRUSTED_ORIGINS`). An API key that sends `venue.setConfig` a `retentionDays` other than the stored one gets it too, whatever its role (C111). Not retryable.
- `venue_creation_closed`: the instance does not let this account create a venue. Under `SIGNUP=first-user` and `SIGNUP=closed` only the owner may, so any other account, an invited one included, gets it with `403`. It is not `forbidden`, which is about a role in an existing venue. Nothing is created. Not retryable.
- `unsupported_media_type`: the body of a request under `/api/auth` is of a type the route does not take, or its `Content-Type` is missing or is not exactly one type. The routes take `application/json`. With `MCP_REMOTE=experimental`, the OAuth routes that take a form take `application/x-www-form-urlencoded` (C156). `415`. The body was not read. Send JSON. Not retryable.

## Rate limiting

- `rate_limited`: the caller sent too many requests of a limited kind. The response is `429` with a `Retry-After` header in whole seconds, the wait before retrying. The body is the same whatever the request named. The limited calls are sign-in and other writes under `/api/auth`, sign-up, invitation redemption, venue creation, and every request under `/v1/public/` (rules `public_read`, `public_booking`, `public_venue`, `public_resend` and `self_service`). The staff reads of availability, and of the reservation list and search, are limited per account or API key and venue, 120 a minute each (rules `staff_availability` and `staff_search`, C28). Reads under `/api/auth` other than the session read, and reads of the public logo, are limited too. The logo upload is limited per venue, 20 an hour, accepted or refused, counting only the venue admin's staff session (rule `logo_write`, C119). The venue export is limited per venue, 10 in 24 hours, counting only the venue admin's staff session and not an export refused as `venue_busy` (rule `venue_export`, C140). See [ADR-0007](../adr/0007-rate-limiting.md) and [ADR-0017](../adr/0017-booking-widget-and-self-service-link.md). Retryable.

## Availability and allocation

- `venue_not_accepting`: the venue's `enabled` is false, so it takes no new booking from a key: a create, a walk-in or a seat from the waitlist. `409`. Nothing was written and no idempotency key is stored. Tell the guest the restaurant is not taking bookings here. Do not retry until the venue turns it on, and then the same key books. A repeat of a write that had succeeded answers its result, and a staff session is never refused. The public routes answer `venue_not_found` instead (C108). Not retryable.
- `slot_taken`: the requested time is no longer available and no other eligible table remains. An undo of `no_show` or `attended` gets it when another booking has taken one of the tables (C158). A public create gets it whenever no free tables of one zone seat the party at that time (C127), because the public channel never uses the overbooking ceiling. Not retryable.
- `party_size_too_large`: the party exceeds the venue's capacity, or the maximum of the service that covers the time. Not retryable.
- `party_size_too_small`: the party is below the minimum of the service that covers the time. Not retryable.
- `no_suitable_table`: no free tables of one zone seat the party (C127), and the venue's overbooking ceiling leaves no room for it. A modify that would leave a booking without tables beyond that ceiling fails with it too. Not retryable.
- `table_required`: the reservation holds no table, so it cannot be seated. Staff assign a table with a modify first. A modify that would leave a seated reservation without tables fails with it too, and so does the undo of `attended` when the venue has deleted them all (C158). Not retryable.
- `table_occupied`: another party still sits at a table of the reservation, so this one cannot be seated there (C159). `409`. Nothing was written and no idempotency key is stored. Staff mark the other party `attended` once it has left, or give this reservation another table with a modify, and then seat it. Only a move to `seated`, and the undo of `attended` (C158), answer it: naming such a table in a create, a walk-in or a modify answers `slot_taken`. Not retryable.
- `not_today`: the party would sit now, and the reservation, or the walk-in, is for a later night than the current one (C100) and starts more than 30 minutes from now, or the walk-in is for an earlier night (C159). `409`. Nothing was written and no idempotency key is stored. Move the reservation to the current night with a modify and then seat it, or wait until 30 minutes before its start. For a guest who is here now, send the walk-in without `date` and `time`. Not retryable.
- `outside_hours`: the time is outside the venue's hours or on a weekday the service does not open, off the slot grid, or after the last seating. Not retryable.
- `lead_time_violation`: the booking is too close to the requested time. On the public channel it also covers a start earlier than now, whatever the lead time, so a past date or an earlier time today fails with it (C62). Staff create is unaffected, and a walk-in is never held to it. Not retryable.
- `beyond_booking_horizon`: the night of the start (C100, C103) is further ahead of the current night than the venue's `maxAdvanceDays`. Not retryable.
- `date_blocked`: the venue takes no bookings on the night of the start (C103). Not retryable.
- `guest_booking_limit`: the guest already holds the venue's `maxActivePerGuestPerDay` active bookings on that night (C103). A create, a move to another night (C84) and a staff correction of a booking's contact (C4) get it. Availability does not know the guest, so it applies it only when it names a `reservationId`, for a night other than that reservation's own (C92). Not retryable.
- `booking_declined`: the venue does not accept bookings for this contact. Show the guest a neutral message and send them to the venue directly. `409`. The body has no details: no reason, no date, no actor, and nothing about other entries. Create, a staff correction of a booking's contact (C4) and the public waitlist join (C72) only, because availability does not know the guest. A walk-in, a staff waitlist add and a seat from the waitlist are never declined. Not retryable.

`GET /availability/explain` returns `venue_not_accepting` (to a key, C108), `outside_hours`, `lead_time_violation`, `beyond_booking_horizon`, `date_blocked`, `party_size_too_small`, `party_size_too_large`, and `no_suitable_table` as reason codes in a `200` answer, with the same meaning.

A modify that moves a booking answers the codes of a staff create for the new slot, in the create's order, and adds no new code ([ADR-0028](../adr/0028-move-a-reservation.md), C84). Named tables outside the booking's zone answer `invalid_request` on a change of date, time or zone, and on a change of party size for tables the booking does not hold yet; a change of tables alone takes any table of the venue (C85). With `reservationId` (C92), the explanation can also return `guest_booking_limit` as a reason, and both availability reads answer `reservation_not_found` for a reservation the venue does not hold.

The agenda and the floor answer `invalid_request` for `night` sent with `date`, and search for `nightStart` or `nightEnd` sent with `dateStart` or `dateEnd` (C101).

## Guest

- `email_required`: the operation needs a guest contact and none was given. Not retryable.
- `confirmation_required`: the guest must confirm before the write is applied. Not retryable.
- `approval_required`: a human must approve before the write is applied. Not retryable.

## State

- `already_cancelled`: the reservation is already cancelled. Not retryable.
- `invalid_transition`: the requested status change is not allowed from the current status. The cancel of a reservation that is `attended` or `no_show` gets it, and `already_cancelled` is only for one that is cancelled (C9). So do a move to `no_show` before the hour of the reservation (C157), and an undo when there is no status change to undo (C158). A change of `date`, `time` or `zone` of a reservation that is not `booked` gets it too (C86). So does a `lateMinutes`, or an acknowledgement of a late notice, on a reservation that is not `booked`, and an acknowledgement when there is no notice (C123 and C124). An availability read whose `reservationId` names one gets it too (C92). Not retryable.
- `guest_merged`: a guest in a merge or unmerge is already merged into another guest. Not retryable.
- `guest_not_merged`: the guest to unmerge is not merged. Not retryable.
- `unmerge_unavailable`: the merge cannot be undone because its audit entry is missing or was cleared by erasure or retention. Not retryable.

## Invitations

- `invalid_invitation`: the token does not redeem. The id is unknown, the secret is wrong, or the invitation is expired, used, revoked, or bound to another email. One answer for every cause. Not retryable.
- `invitation_not_found`: the invitation does not exist, or belongs to another venue. Indistinguishable from not found. Not retryable.
- `invitation_redeemed`: the invitation is already redeemed, so it cannot be revoked. Not retryable.

A sign-up with a bad `X-Invitation-Token` fails on the auth route with `403` and the code `INVALID_INVITATION`. Auth routes are outside this contract.

## Members

- `member_not_found`: the user is not a member of this venue. An unknown id and a member of another venue only give the same answer. On `POST /v1/account/transfer-creator` it means the target is not a member of any venue the caller administers. Not retryable.
- `last_admin`: the removal or role change would leave the venue with no `admin`, so nothing changed. An admin removing themselves is the same case when no other admin remains. Not retryable.

## Idempotency and outcome

- `idempotency_in_flight`: a write with this key is already running. Retryable. Send it again with the same key after a short wait. The engine does not return it today: a duplicate sent while the first request runs waits for it and then replays its result (`apps/api/src/lib/idempotency.ts`, concurrent cases in `apps/api/test/idempotent-writes.test.ts`). A client still handles it, because the code is part of the contract.
- `unknown_outcome`: the engine cannot tell whether the write landed. The client must retry with the same key or read back. Retryable. The engine does not return it today either.
- `transient`: the engine or something it depends on failed: any error it does not report under another code. `500`. The body says nothing about the cause. A write may or may not have been made, so repeat it with the same idempotency key where it takes one. Retryable.
- `venue_busy`: a create, walk-in, modify, cancel, status change or seat from the waitlist, on any channel, or a config save that changes `overbookingCeiling` (C24) or turns `enabled` off (C108), waited 5 seconds for another write of the venue and gave up, or any other write waited 10 seconds for one (C1), or the database aborted it to break a deadlock. `503`. Nothing was written and no idempotency key is stored, so send the same request, with the same key where it takes one, after a short wait. It is not `slot_taken`: the engine has not decided whether the table is free. The venue export (C140) answers it, with `Retry-After: 60`, when an export of the venue is already running or the instance runs `EXPORT_CONCURRENCY` exports; it wrote no audit entry. Retryable.

## Notices and erasure

- `notice_address_required`: the venue has no notice address, so the engine cannot be turned on or the address cannot be cleared while on. Not retryable.
- `stale_second_factor`: the second factor used for erasure is no longer valid. Not retryable.

## Feed

- `expired_cursor`: the event cursor is older than the venue's retention period. Not retryable.

## Services and tables

- `table_not_found`: the table does not exist, or belongs to another venue. Indistinguishable from not found. `404`. Not retryable.
- `already_exists`: `venue.upsertService` or `venue.upsertTable` with `createOnly` true named a service, or sent a table `id`, that the venue already has (C79). `409`. Nothing changed. A repeat of an add that was saved gets it too. Not retryable.

## Floor items

- `floor_item_not_found`: the floor plan item does not exist, or belongs to another venue. Indistinguishable from not found. `404`. Not retryable.

## Keys

- `key_conflict`: the key is already registered with another `principal` or `role`, so nothing changed. A key value is registered once per instance. The answer does not say which field differs, who holds the key or which venues it reaches. Register a new random key instead. `POST /v1/venues/{venueId}/keys` and `POST /v1/auth/keys` only (C81). `409`. Not retryable.

## Webhooks

- `webhook_not_found`: the webhook does not exist, or belongs to another venue. Indistinguishable from not found. Not retryable.
- `webhook_url_rejected`: the URL is not https, carries credentials, cannot be resolved, or resolves to a blocked address. The message does not say which. Not retryable.
- `webhook_limit_reached`: the venue already has the maximum of 5 webhook endpoints. Not retryable.

## Guest blocklist

- `blocklist_entry_not_found`: the blocklist entry does not exist, or belongs to another venue. Indistinguishable from not found. `404`. Not retryable.
- `blocklist_limit_reached`: the add would take the venue past 10,000 blocklist entries, so nothing was added. `409`. Not retryable.

## Venue logo

`PUT /venues/{venueId}/online-booking/logo` of [ADR-0042](../adr/0042-venue-logo-upload.md) (C117 to C119). Built from contract version `0.9.0`.

- `logo_too_large`: the body of `PUT /venues/{venueId}/online-booking/logo` is over 204,800 bytes, even when it is also over the general body limit. `413`. Nothing was stored. Send a smaller file. Not retryable.
- `logo_unsupported_type`: the bytes are not a whole PNG or JPEG, or the `Content-Type` does not agree with them. SVG, WebP and GIF are refused. `415`. Nothing was stored. Not retryable.
- `logo_bad_dimensions`: the image is under 64 or over 1024 pixels on a side. `422`. Nothing was stored. Not retryable.
- `logo_upload_unavailable`: this instance takes no logo upload: it runs the hosted demo, it has no widget host, or its operator set no `LOGO_TAKEDOWN_CONTACT`. `GET /online-booking` says which in `logoUpload.unavailableReason`. `409`. Nothing was stored. Not retryable.

## Late notice

The late notice of [ADR-0043](../adr/0043-guest-running-late.md) (C123 to C126) adds no code. A `lateMinutes` outside 1 to 30, one that is not an integer, and one whose expected arrival is already past, all fail with `invalid_request` and name `lateMinutes` in `details.fields`, with no value. An API key that calls the acknowledge route gets `forbidden`, and the route answers `reservation_changed` for a stale `version` and `invalid_transition` for no notice or a reservation that is not `booked`. The refusals of `lateMinutes` and the acknowledge route are built from contract version `0.8.0` (C123, C124).

## Hosted demo only

Under `/v1`, one code is outside this vocabulary. A write that a cap of the sandbox refuses answers `409` with `{"code": "demo_limit_reached", "message": "demo_limit_reached", "kind": "...", "retryable": false}`, where `kind` names the cap. Nothing was written. The blocklist cap is the exception and answers `blocklist_limit_reached`.
