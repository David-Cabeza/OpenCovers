# ADR-0029: Contract rules for writes

- Status: Accepted (rule (a) built for staff reservation and waitlist writes; rule (d) built with three capabilities, [ADR-0035](0035-a-venue-that-does-not-accept-bookings.md), [ADR-0036](0036-the-guest-is-told-who-the-controller-is.md) and [ADR-0037](0037-a-venue-sets-how-long-it-keeps-guest-data.md); rules (b) and (c) not built)
- Date: 2026-11-26
- Deciders: David Cabeza (owner)

[ADR-0028](0028-move-a-reservation.md) specifies moving a reservation to another date or time (C83 to C92), since built in the HTTP API.

## Context

An integrator sent a new time to `modify`, got `200` and believed the booking had moved. Nothing had changed. The route passed six fields to the engine and dropped the rest, and `openapi.yaml` listed `date`, `time` and `zone` as fields of a modify.

Other writes had the same shape. Unknown fields were ignored. A party of zero or below was accepted. A malformed or missing body answered a plain-text `500`. A repeat of an idempotency key answers success whatever its body says. A client cannot ask what an instance supports.

The rule behind all four decisions: the engine never answers success to a write it did not fully understand or that is impossible.

## Decision

### (a) A body the write does not fully understand is refused. Built for staff reservation and waitlist writes, `PUT /config` and erasure (C94)

- Each write route declares its fields in one place, with the strict parser of `apps/api/src/lib/body.ts`.
- An unknown field, a wrong type, a number out of range, a body that is not a JSON object, malformed JSON or a missing body fails with `invalid_request` and writes nothing. Never `500`.
- The code stays `invalid_request`. An authenticated route names the fields in `details.fields`. A public route refuses without `details`, so every public refusal looks alike.
- A route with no fields accepts an empty body and refuses any field.
- Strict on input, tolerant on output: a client ignores response fields it does not know.
- A successful answer matches every field sent, the read-only fields of the configuration apart (below). Until a modify can move a booking, `date`, `time` and `zone` are accepted only when they equal what a read returns, and a different value is refused by name. The comparison runs under the reservation's row lock.
- The engine refuses at once, with no warning window. The project is before 1.0, and `GOVERNANCE.md` allows it with a changelog entry and a migration note.

Built for `PUT /config` and erasure on 2026-12-24 (C94):

- A field the configuration only reads is accepted with any value and ignored, not compared with the current value as this rule first said. The contract already promised so (C97, C112), and a client that sends back what it read would otherwise fail when the value had changed in between. A name the configuration does not read is refused, inside the read-only objects too.
- An erasure names exactly one of `guestId` and `principal`. With neither it used to answer `200` with zeros, and with both it ignored the `principal`.
- Both routes also refuse any query parameter, by name. `?dryRun=true` on an erasure used to erase for good.
- The owner decided to refuse from the first release, although a client that sends extra fields has to be fixed.

Not built: the same rule for the body of `PUT /online-booking`, the public routes and the self-service link reissue. The query of every route follows the amendment of 2026-12-25.

### (b) The same idempotency key with another body is an error. Not built

- The engine stores a fingerprint with each key: the first 16 bytes of an HMAC-SHA-256 under an instance secret that is not in the database, over the kind of write, the target id and the parsed fields. It never stores the body or a plain hash of it.
- The content of `dietary` stays out of the fingerprint, only whether the field was sent ([ADR-0027](0027-allergies-and-dietary-needs.md)).
- The fingerprint expires after 48 hours and is cleared by erasure and retention. The key itself stays.
- Same key and same fingerprint is a repeat, `200` with `Idempotent-Replayed: true`. Another fingerprint fails with `idempotency_key_reused`, `409`, and writes nothing. A modify that changes nothing stores its key.
- It ships in two steps: first a warning header, one version later the refusal.
- The fingerprint waits for a legal review before it is built.

### (c) Every write answers with the complete resulting state. Not built

- A successful write returns the whole resource it wrote, read inside its own transaction, with the version that write produced.
- A `200` guarantees that the answer matches every field sent.
- A waitlist add also returns the new `entry`, next to `entries`.
- Erasure, the link resend and the link reissue keep their own answers.

### (d) The venue's configuration declares what it supports. Built as C97, with one capability

- `GET /v1/venues/{venueId}/config` reads `contractVersion` and a short `capabilities` object, read-only, each tied to a conformance case. `dietaryEnabled` keeps its name.
- The first capability is `enforcesEnabled` (C108, [ADR-0035](0035-a-venue-that-does-not-accept-bookings.md)). It was added where an older engine fails silently: it books with `enabled` false.
- The second is `enforcesPrivacyNotice` (C109 and C110, [ADR-0036](0036-the-guest-is-told-who-the-controller-is.md)). An older engine turns online booking on with no notice and drops the controller fields without saying so.
- The third is `acceptsRetentionDays` (C111, [ADR-0037](0037-a-venue-sets-how-long-it-keeps-guest-data.md)). An older engine drops `retentionDays` from a save without saying so.
- Each value says what the instance supports and the venue has turned on. What a role may do stays `forbidden`.
- A capability exists only where a client must know before it asks, or where the failure would be silent.

### Amendment of 2026-12-24: MCP tool arguments

The same rule holds one step before the HTTP API. An MCP tool refuses an argument it does not list, and calls nothing (C142). It covers reads as well as writes, because a filter dropped in silence answers a different question ([ADR-0039](0039-the-mcp-server-explains-a-time.md), point 2). Most tools had dropped such arguments and answered success, so a misspelled `guestID` in an erasure erased nothing. The refusal names what was not listed and what is, so that the agent can correct the call by itself. The HTTP body of erasure and of `PUT /config` follows rule (a).

One name is an exception. A tool with no arguments, today `venue.list`, takes `random_string`, reads nothing from it and sends nothing of it. Public reports say that Cursor shows such a tool a required parameter of that name, which the model then fills, so a refusal would stop the first call a session makes and the agent could not remove the argument. We have not captured such a call from Cursor: the exception is a precaution. It hides nothing, because the tool reads no argument. Any other name is refused there, and `random_string` is refused by every tool that takes arguments.

### Amendment of 2026-12-24: MCP tool errors

An agent that gets only a code guesses the next step, and after a lost answer the guess can be a second booking. Every error of the API through MCP therefore carries the fields and their problem, the wait of a `429`, and one `Next:` line per code, and a lost answer gives the key to repeat the write with (C143). The text lives in the MCP server, not in the API: it names tools, and the HTTP contract does not change. A test of the API fails on a new code that has neither a `Next:` nor a reason why no tool gets it. The server says nothing of a body it cannot read, and repeats no key that is not a UUID, so no text of a proxy or of a caller reaches the model. It stops waiting after 45 seconds, before the 60 that MCP clients commonly wait, so that the key still arrives. A write with no key cannot be repeated safely by rule: a person may have changed the configuration since, and an erasure by principal or contact also takes what was booked since. Its `Next:` therefore says to read first, and leaves the decision to the person. A client may repeat an idempotent tool without reading any text, and the hint speaks for the tool and not for one call, so every write tool says `idempotentHint: false`: each takes its key or `version` as optional, or takes none. The `Next:` of `party_size_too_large` names no cause, because the API answers that code for the venue's limit, for named tables and for a zone, whether the call, the booking or the waitlist entry brought it.

### Amendment of 2026-12-25: query parameters

A filter dropped in silence answers another question than the one asked. `GET /reservations?status=zzz` returned every reservation, `reservations/search?status=zzz` returned none, and both read as a filtered list. The owner decided on 2026-12-23 to refuse unknown fields and filters, although an old integration may have to be fixed, and to say so in the release notes. Every operation under `/v1` therefore refuses a query it does not understand whole (C155).

- **One check, taken from the contract.** `apps/api/src/lib/query.ts` runs in front of every route and reads `contract-queries.ts`, which a script writes from `openapi.yaml`. A test fails when the copy is old. A route that the contract does not list takes no parameter, so a new one starts closed. A route keeps only what a schema cannot say: two parameters that exclude each other, a cursor of another venue, a limit of the venue.
- **It names the parameter on the public routes too.** Rule (a) gives a guest's body no `details`, so that a refusal says nothing about the challenge or the honeypot. What a query may hold is published and does not depend on the venue or the booking, so naming it says nothing new.
- **It comes before the credentials.** The answer is the same for everyone and for a venue that does not exist, so it does not say whether one exists.
- **A query that is too long or is not UTF-8 is refused whole.** 4096 characters is far more than any use of the contract needs. It names no parameter, and the cost of the check grows little with the length.
- **The pages a person opens stay tolerant.** A link in an email or an advert arrives with `utm_source` or `fbclid`. The widget's pages and files, which are not under `/v1`, ignore what they do not know. The widget builds the addresses it calls under `/v1` itself and passes on nothing of its own address.
- **`service` leaves the contract.** Availability and the agenda listed it and never applied it. It is refused like any unknown name, and comes back if it is built.
- **`zone` on availability needs `reservationId`.** It was ignored without it (ADR-0028). The MCP tool already refused it (C141).

Considered and rejected: a check written in each route, which is how these were missed; ignoring `utm_*` under `/v1`, where only programs call and the list of names never ends; and a warning in the answer, which nobody who misspelled a filter would read.

## Consequences

- A client that sent extra fields now gets `400` and has to stop sending them. `CHANGELOG.md` lists each case.
- A new field of a write needs one line in its field list. An engine older than a field now refuses it instead of dropping it, which a client can only know in advance once rule (d) is built.
- Until rule (b) is built, a repeat of a used key still answers `200` and applies nothing of its body, so a client that reuses a key for a new change is not told.
- A modify still does not check that a larger party fits the tables the booking holds. That comes with moving (ADR-0028), where a create and a modify share one placement function.
- Case numbers C83 to C93 are left for moving, and C95 to C97 for rules (b), (c) and (d).

## Alternatives considered

- A new error code for a rejected field: `invalid_request` already means a malformed request, and the detail fits in `details`.
- A warning window that answers `200` with a header naming the ignored fields: for `date` and `time` the `200` is the harm.
- Refusing `date`, `time` and `zone` outright: a client that sends the whole booking back, to change only the party size, would break although its answer would be true.
- A separate `move` operation instead of `modify` fields: the contract already published them, and ADR-0028 decides it.
