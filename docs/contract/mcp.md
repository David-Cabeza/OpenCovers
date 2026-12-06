# MCP tool catalog

The MCP server implements this catalog. It wraps the HTTP API and is scoped per agent key.

| Tool id | HTTP operation | Kind | Idempotency key |
| --- | --- | --- | --- |
| `reservation.availability` | GET /venues/{venueId}/availability | read | none |
| `reservation.availability_explain` | GET /venues/{venueId}/availability/explain | read | none |
| `reservation.agenda` | GET /venues/{venueId}/agenda | read | none |
| `reservation.list` | GET /venues/{venueId}/reservations | read | none |
| `reservation.search` | GET /venues/{venueId}/reservations/search | read | none |
| `reservation.get` | GET /venues/{venueId}/reservations/{id} | read | none |
| `reservation.create` | POST /venues/{venueId}/reservations | write | optional |
| `reservation.walk_in` | POST /venues/{venueId}/reservations/walk-in | write | optional |
| `reservation.modify` | POST /venues/{venueId}/reservations/{id}/modify | write | optional |
| `reservation.cancel` | POST /venues/{venueId}/reservations/{id}/cancel | write | optional |
| `reservation.status` | POST /venues/{venueId}/reservations/{id}/status | write | optional |
| `reservation.events` | GET /venues/{venueId}/events | read | none |
| `reservation.erasure` | POST /venues/{venueId}/erasure | admin | none |
| `waitlist.list` | GET /venues/{venueId}/waitlist | read | none |
| `waitlist.add` | POST /venues/{venueId}/waitlist | write | optional |
| `waitlist.seat` | POST /venues/{venueId}/waitlist/{id}/seat | write | optional |
| `waitlist.cancel` | POST /venues/{venueId}/waitlist/{id}/cancel | write | optional |
| `venue.getConfig` | GET /venues/{venueId}/config | read | none |
| `venue.setConfig` | PUT /venues/{venueId}/config | write | none |
| `venue.list` | GET /venues | read | none |
| `venue.floor` | GET /venues/{venueId}/floor | read | none |

Each tool id is the `operationId` of its path in `openapi.yaml`, for example `reservation.walk_in` for `POST /venues/{venueId}/reservations/walk-in`. `GET /venues/{venueId}/pacing` (`reservation.pacing`) and `GET /venues/{venueId}/tables` (`venue.listTables`) have no MCP tool; `venue.floor` returns the same tables with their state.

## Tool hints

Every tool sets `readOnlyHint`, `destructiveHint` and `idempotentHint` explicitly. A client that sees a write tool without `destructiveHint: false` must treat it as destructive, so none is left to the default. `idempotentHint` is true when the same call, key included, has no further effect. A write tool generates a fresh key when the caller omits it, so a retry is only idempotent when the caller passes the key back.

| Tool id | readOnly | destructive | idempotent | Reason |
| --- | --- | --- | --- | --- |
| `reservation.availability`, `reservation.availability_explain`, `reservation.agenda`, `reservation.list`, `reservation.search`, `reservation.get`, `reservation.events`, `waitlist.list`, `venue.getConfig`, `venue.list`, `venue.floor` | true | false | true | Reads. |
| `reservation.create`, `reservation.walk_in` | false | false | true | Adds a booking and removes nothing. A repeat with the same key returns the same booking. |
| `reservation.modify` | false | true | true | Overwrites fields and may release tables. A repeat with the same key changes nothing more. |
| `reservation.cancel` | false | true | true | Ends the booking and frees its tables. A repeat with the same key returns the cancelled booking. |
| `reservation.status` | false | false | true | Moves the status forward, and the feed keeps the history. |
| `reservation.erasure` | false | true | true | Removes personal data for good. Takes no key, and a repeat erases nothing more. |
| `waitlist.add` | false | false | true | Adds an entry. A repeat with the same key adds nothing and returns the list. |
| `waitlist.seat` | false | false | true | Turns an entry into a booking. A repeat with the same key returns the same booking. |
| `waitlist.cancel` | false | true | true | Removes an entry. A repeat with the same key changes nothing more. |
| `venue.setConfig` | false | true | true | Overwrites the venue configuration. Takes no key, and a repeat with the same values sets the same configuration. |

## Retries

Every tool marked `optional` above takes an optional `idempotencyKey` and sends it as the `Idempotency-Key` header. When the caller omits it, the server generates a new key for that call. To retry a write after a timeout or an error, send the same `idempotencyKey` as the first call. The engine then returns the first call's result and writes nothing more, even when the first call is still running, because a duplicate waits for it. A retry with a new key, or with no key, is a new write and may create a second booking or waitlist entry.

Keys are scoped to the venue. A key used before for another kind of write, or for another reservation or waitlist entry, fails with `invalid_request`. A repeat of a create, walk-in, or `waitlist.add` key returns the first result even when the other arguments differ. A call that fails stores no key, so the same key can be sent again once the cause is fixed. Over HTTP the reservation routes and the waitlist seat require the header, and the waitlist add and cancel accept it, because callers that predate it send none. `reservation.erasure` and `venue.setConfig` take no key. A repeat of either changes nothing more.

The HTTP API refuses a reservation or waitlist write that carries a field it does not take or a value out of range, such as a `partySize` over 10000, with `invalid_request` (C94). The tool error carries the code, not the names in `details.fields`. The HTTP modify moves a booking (C83), but `reservation.modify` takes no `date`, `time`, `zone` or `notifyGuest` yet, so a booking cannot be moved through the tool. It does not take `version` (C87) either, so a modify through the tool is not checked against a version. A party size or table change through the tool gets the HTTP checks of a `booked` reservation (C85) and the email rule of C90. Planned and not built ([ADR-0028](../adr/0028-move-a-reservation.md)): a later package release lets `reservation.modify` take `date`, `time`, `zone`, `version` and `notifyGuest` with the meaning they have over HTTP, and `reservation.availability` take `reservationId`, with no new tool. The HTTP availability reads already take `reservationId` (C92). `reservation.availability` drops an argument it does not list, so a `reservationId` passed to it is not sent and the answer counts that reservation's own tables. `reservation.cancel`, `reservation.status`, `waitlist.seat` and `waitlist.cancel` drop an argument they do not list before they call the API.

Each slot of `reservation.availability` carries `date`, the date to send with its `time` to `reservation.create` or `reservation.walk_in` (C36). For a service that runs past midnight it is the day after the date asked for the times after midnight. The descriptions of the three tools say so, from version 0.4.0. The `date` argument of `reservation.availability` says it is the day the service opens. The `date` argument of `reservation.create` and `reservation.walk_in` says it is the calendar date of the time, so that 00:30 on Friday night takes Saturday's date also when the time did not come from `reservation.availability`, and that the `serviceDate` of the answer is the night booked.

Every reservation the tools return carries `serviceDate`, its night, passed through from the HTTP API ([ADR-0031](../adr/0031-service-night.md), C100). `venue.getConfig` returns `dayChangeTime`, and `venue.setConfig` returns the API's `warnings` (C99); it does not take `dayChangeTime`, as ADR-0031 plans no change to it.

`reservation.agenda` takes `date` or `night`, and `reservation.search` takes `dateStart` and `dateEnd` or `nightStart` and `nightEnd`, sent as those query parameters (C101). `date`, `dateStart` and `dateEnd` are calendar dates, and `night`, `nightStart` and `nightEnd` are service nights, the `serviceDate` of the reservations. All of them are optional in the tool schemas, and the HTTP API refuses a call that sends neither one or both with `invalid_request`. The night arguments reach users with version 0.4.0: version 0.3.0 requires `date`, `dateStart` and `dateEnd`.

While a venue's `enabled` is false, `reservation.create`, `reservation.walk_in` and `waitlist.seat` fail with `venue_not_accepting` (409, not retryable) and `reservation.availability` reads nothing free, because every tool acts with a key (C108). Tell the person the venue is not accepting bookings, and do not retry until it is turned on. `venue.list` says it in `enabled`, and `venue.getConfig` adds `capabilities.enforcesEnabled` from an engine that holds to it (C97). The same object reads `enforcesPrivacyNotice` from an engine where online booking needs a privacy notice (C109). Online booking settings have no MCP tool, so no tool can get `privacy_notice_required`. Reading, modifying, cancelling and changing the status of existing reservations work as before, and so does the waitlist. `venue.setConfig` with `enabled` turns it on or off with an `admin` key.

`reservation.availability_explain` takes `venueId`, `date` (the calendar date of the time, which for a slot of `reservation.availability` is that slot's `date`), `time`, `partySize` and an optional `zone`, sends them to `GET /venues/{venueId}/availability/explain` and returns the answer unchanged: `available`, `reasons` with a code, a message and details, and up to 3 `nearest` times ([ADR-0039](../adr/0039-the-mcp-server-explains-a-time.md), C113). It rejects any argument it does not list, `reservationId` included, because no tool moves a booking yet. The answer is a snapshot and holds nothing (C3). It does not depend on who the guest is, so a create with a guest can still fail, and the create's error is the one to act on. The tool reaches users with version 0.6.0; version 0.5.0 does not have it.

`reservation.list` returns only the reservations that belong to the key's principal, as `GET /venues/{venueId}/reservations` does, not every booking of the venue. `reservation.agenda` and `reservation.search` are not limited by principal. The description of `reservation.list` says so and points to them, from version 0.4.0.

A tool error reads `API error <status>: <code>` followed by ` (retryable)` or ` (not retryable)`, taken from the `retryable` field of the HTTP error. See [errors.md](errors.md).

Reservation writes and `waitlist.seat` return the reservation. `waitlist.add` and `waitlist.cancel` return the waiting entries. Erasure needs an `admin` key, and a key without it gets `forbidden`. It returns the counts of erased reservations, guest records, and waitlist entries, and `blocklistEntriesKept`, the guest blocklist entries that match the erased guests and stay in place. Reads never mutate.

`reservation.create` fails with `booking_declined` (409, not retryable) when the guest's contact is on the venue's guest blocklist (ADR-0018). Tell the guest the venue cannot take the booking and to contact the venue directly. Do not retry with the same contact. `reservation.walk_in` and `waitlist.seat` are never declined.

The waitlist also holds entries guests made through the public waitlist join of [ADR-0021](../adr/0021-widget-day-status-zones-waitlist.md), section 3, which no tool reaches. Every entry the waitlist tools return carries `date` (null for the same-day queue), `windowStart`, `windowEnd` and `source` (`staff` or `widget`), as `WaitlistEntry` in `openapi.yaml` says. `waitlist.list` takes an optional `date` (`YYYY-MM-DD`): without it, it returns tonight's queue, the waiting entries with a null date or the current night's (C105); with it, the waiting entries of that night, plus the same-day queue when it is the current night. `waitlist.add` still makes a same-day entry with no date, and its description says that it takes no date or time and is not for a later night. `waitlist.seat` fails with `invalid_transition` for an entry whose date is not the current night, and for a later night the agent books with `reservation.create` and then removes the entry with `waitlist.cancel` (C76, C77).

Reads return `guest.guestId` when the reservation is linked to a guest record of the venue. `reservation.erasure` takes that id as `guestId`. A `guestId` that is not a guest record is read as a contact. That fallback is deprecated and kept for one version. `erasedGuests` counts guest records deleted, so a contact that matches no record reports 0. Erasure by `principal` also deletes the guest records whose every visit that principal owned, and keeps a guest who still has a visit owned by another principal.

`venue.setConfig` needs an `admin` key. A `read` or `write` key fails with `forbidden`. `venue.setConfig` accepts `phoneCountry`, an ISO 3166 alpha-2 code or null. It is the country used to read a guest phone without a country code. Null means the country of the venue's time zone. It also accepts `overbookingCeiling`, an integer from 0 to 1000 with a default of 0, the most covers the venue accepts without tables at one time. A booking accepted under it reads back with `tables: []` until staff assign tables with `reservation.modify`. The ceiling in force when a write commits is the one that binds it, so a `venue.setConfig` that changes the value waits for the bookings that already counted, and fails with `venue_busy` after 5 seconds, saving nothing (C24).

`venue.setConfig` also accepts the booking policy, all off by default. `maxAdvanceDays` is an integer from 0 to 1000 or null, the furthest night ahead of the current night that a booking may fall on. `maxActivePerGuestPerDay` is an integer from 1 to 100 or null, the most active bookings one guest, found by contact, may hold on a night. `blockedDates` is a list of at most 366 dates (`YYYY-MM-DD`) or `{ from, to }` ranges, in the venue time zone, that replaces the stored list, and an empty list clears it. A create that breaks one fails with `beyond_booking_horizon`, `date_blocked` or `guest_booking_limit`, and `reservation.availability` shows those times as unavailable. All three count service nights (C100, C103): with a day change at `05:00`, 00:30 on a Saturday belongs to Friday. The tool descriptions say so, from version 0.4.0. A change never alters a booking that already exists.

`venue.getConfig` returns `mailSender`, whose mail account the venue's mail leaves through: `venue`, `instance` or `none` when nothing is sent (C112). It carries no key.

`venue.getConfig` returns `notificationsChoice` (`on`, `off` or `default`), `notificationsEnabled`, which is the effective value, and `emailDefault` (`ready`, `missing`, `confirmedAt`, `digest`), and `capabilities.defaultsGuestEmail` says whether the instance holds to them ([ADR-0041](../adr/0041-guest-emails-on-by-default.md), C115). `venue.setConfig` accepts `notificationsChoice` with an `admin` key. No tool confirms the sender and the identity: `POST /venues/{venueId}/config/email-identity` takes only a staff session of a venue admin, so an agent cannot turn guest email on under `default`, and tell the person to confirm it in the staff app. An agent that belongs to an integrator that sends its own guest email writes `notificationsChoice` `off`. The engine builds C115. Version 0.6.0 of the package does not take `notificationsChoice` yet: the MCP step of ADR-0041 adds it.

`venue.getConfig` returns `retentionDays`, how many days the venue keeps guest data. `venue.setConfig` does not take it: only a staff session of a venue admin changes it, and over HTTP a key that sends another value gets `forbidden` (C111).

`reservation.status` with `seated` needs the reservation to hold at least one table. A booking without tables fails with `table_required`, and the tool returns `API error 409: table_required`. Assign a table with `reservation.modify` first. A table that another booking holds fails with `slot_taken`.

`reservation.create`, `reservation.walk_in`, and `reservation.modify` accept an optional `consent` of `unknown`, `granted`, or `denied`. Reads return it as `guest.consent`, with `guest.consentRecordedAt` once a guest has answered.

The same three tools accept an optional `rating`, an integer from 1 to 5, or null on modify to clear it. Reads return it as `rating` and `ratingRecordedAt`.

The same three tools accept an optional `commentary`, a short note for staff of up to 500 characters. An empty string on modify clears it. Reads return it as `commentary`. It is not for health data, so do not put allergies, medical conditions, or diet needs in it. Allergies and diets go in `dietary`.

Not built in the MCP tools yet ([ADR-0027](../adr/0027-allergies-and-dietary-needs.md), C82 is partial). Version 0.6.0 does not take `dietary`: its write tools refuse a call that passes it with an input validation error (`Unrecognized key`) and write nothing. Its reads return what the HTTP API returns, `dietary` included. The same three tools will accept an optional `dietary`, the `DietaryInput` of `openapi.yaml`: `allergens` and `diets` from closed lists, an optional `note` of up to 200 characters, and `consented: true`, your attestation that the guest authorized this use. Null on modify clears it, and a modify whose only field is `dietary: null` is accepted on any status. `reservation.get`, `reservation.agenda` and the reservation that `reservation.create`, `reservation.walk_in`, `reservation.modify`, `reservation.cancel` and `reservation.status` return carry it, as over HTTP. `reservation.list`, `reservation.search`, `reservation.events` and `waitlist.seat` never do. Absent means nothing was declared, never "no allergies". With the instance switch `DIETARY` off, a value fails with `API error 400: invalid_request (not retryable)` and no tool returns the field. Read `dietaryEnabled` with `venue.getConfig` before you ask a guest. It is health data: the value reaches the AI provider behind your MCP client, and the legal review of ADR-0027 has not answered for that yet.

Planned and not built ([ADR-0043](../adr/0043-guest-running-late.md), C126): a later package release lets `reservation.modify` take `lateMinutes`, an integer from 1 to 30 or null, and `version`. `lateMinutes` counts minutes after the reserved start, not from now, and it does not hold the table. Until then the tool refuses a call that passes either field with an input validation error. The tool error for a refused value carries the names of `details.fields`, never a value. There is no tool that acknowledges a notice: only a staff session does (C124), so the tool count stays 21. Reads return `lateMinutes`, `lateReportedAt` and `lateAcknowledgedAt` once the engine builds them.

`reservation.create` and `reservation.modify` accept an optional `reconfirmation` of `none`, `requested`, `confirmed`, `declined`, or `no_answer`. `reservation.walk_in` does not. Reads return it as `reconfirmation` and `reconfirmationRecordedAt`. It only stores the guest's answer. It sends nothing and never cancels the booking.

The MCP server is scoped per agent key. A key sees only the venues it is granted, and the grant limits which tool ids it may call.

## Finding the venue and reading the floor

`venue.list` takes no argument and returns the venues the key holds a grant for, each with `id`, `name`, `timezone`, `enabled` and the key's `role` (C106, [ADR-0033](../adr/0033-key-venue-discovery.md)). A key granted every venue (`*`) lists every venue of the instance. Its description tells the assistant to call it first, and every `venueId` argument says to take the id from it and never to guess one from a venue's name. The server's MCP `instructions` say the same. A venue the user names that is not in the list is one the key does not reach, and a call with a guessed id fails with `API error 404: venue_not_found (not retryable)`.

`venue.floor` takes `venueId`, `date` or `night`, and `time`, all but `venueId` optional, and sends them to `GET /venues/{venueId}/floor` (C107). `time` left out is the current time in the venue's time zone, and `date` and `night` both left out are today. It returns `{ tables }`, every table of the venue by name with `id`, `name`, `seats`, `zone` and `occupied`, and for an occupied table `reservationId` and `partySize`. It drops `guestName` and the layout of the HTTP answer, so an assistant receives no guest name from it. Join a table to its booking with `reservationId` and `reservation.get` or `reservation.agenda`. `occupied: false` means free at that moment: no `booked` or `seated` reservation holds the table then, by its start and planned end. Free is not bookable. A booking needs the table for its whole turn, inside a service's hours and the venue's rules, and `reservation.availability` answers that. A seated party still at the table after its planned end reads as free, and a booking under the overbooking ceiling holds no table. The tool description says so. The two tools reach users with version 0.5.0; version 0.4.0 does not have them.

`reservation.create`, `reservation.walk_in` and `waitlist.add` take the guest as flat `guestName` and `guestContact`, as released in 0.1.0, or as a `guest` object with `name` and `contact`, the shape of the HTTP API. `reservation.create`, `reservation.walk_in` and `reservation.modify` also take `consent` flat or as `guest.consent`. Both forms send the same guest. A field given in both forms with different values fails the call with `guest.<field> and <flat name> disagree` and writes nothing. These four tools reject any argument they do not list, including an unknown key inside `guest`, so a misspelled or mis-shaped guest field fails the call, naming the key, instead of booking with no guest.
