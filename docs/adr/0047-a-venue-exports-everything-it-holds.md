# ADR-0047: A venue exports everything it holds

- Status: Accepted (the owner's answers are under [Answers](#answers-of-the-owner))
- Date: 2026-12-10
- Deciders: David Cabeza (owner)

This record specifies the export of [issue #692](https://github.com/David-Cabeza/OpenCovers/issues/692), which the owner approved on 2026-12-10. Step 2 of the [rollout](#rollout) built it in the engine: the route, `EXPORT_PLAN` in `apps/api/src/lib/export.ts` and its test, the bounds, the operator command `venue:export` and migration `0067_venue_exported_audit`, with the contract at `0.14.0` and C137 to C140 PASS in [conformance-status.md](../contract/conformance-status.md). Step 3, the Export card of the staff app, is not built. What step 2 did differently from the text below is under [Notes from the building step](#notes-from-the-building-step).

## Context

The Saturday Gate of [ROADMAP.md](../../ROADMAP.md) says no real guest data enters an instance until a venue can export everything it holds. The law asks a processor to return or delete the data when the service ends (GDPR art. 28.3.g). Clause 13 of the processor agreement ([contrato-encargo-tratamiento.md](../legal/contrato-encargo-tratamiento.md)) and the founding offer say today that the provider hands the data over by hand, as an encrypted copy of the instance database.

Amended 2026-12-29: that agreement template is withdrawn, and one on the European Commission's standard clauses will replace it. Where this record says clause 13 or 13.2, read the part of the new agreement on returning and deleting the data when the service ends.

A venue can already read most of its data through the API, one paged route at a time: reservations, guests, waitlist, events, the membership audit log, tables, services, settings. Nothing gives it all of it at once, from one moment, in a file that opens without OpenCovers. Some of it has no read of its own, such as the history of a guest record (only its direct merges are listed), the sent-email log and the tombstones.

Limits that bound the design, as they stand on `main`:

- The database pool holds `DATABASE_POOL_MAX` connections, 10 unless set, with a 10-second wait for a connection (`apps/api/src/demo/settings.ts`). The demo already reserves up to 3 for sandbox builds and requires 3 to stay free.
- Request bodies are capped at 256 KB outside `/public/`. Nothing caps a response body.
- The rate limiter keeps its counters in the process (ADR-0007). A per-venue rule exists: `logo_write`, charged after the route has decided who may call it (C119).
- The design rule of `CLAUDE.md`: every write carries an idempotency key and produces a monotonic version. The reservation and waitlist writes take one ([ADR-0029](0029-contract-rules-for-writes.md)), and so does the logo upload ([ADR-0042](0042-venue-logo-upload.md)).
- The membership audit log (`membership_audit`) records one of ten actions, enforced by the check `membership_audit_action`. Its columns hold ids, a role and day counts, never a value.
- Erased values are sealed in `blocked_data` and only the operator command `blocked:export` opens them ([ADR-0045](0045-erased-data-is-blocked-before-it-is-destroyed.md)). Decision 14 of that record says a venue that leaves a hosted instance gets its blocked data, opened. Nothing removes a venue today.
- Allergies and diets (`reservations.dietary`) are health data ([ADR-0027](0027-allergies-and-dietary-needs.md), [ADR-0046](0046-allergies-on-for-real-guests.md)). ADR-0046 lists where the value must never go: lists, search, events, traces, webhooks, emails, logs.

## Decision

### The route

`POST /v1/venues/{venueId}/export` answers one JSON document with everything the venue holds, read in one consistent snapshot, streamed as it is read. Its body is empty or `{}`. Any field fails with `invalid_request`, as rule (a) of ADR-0029 says for a route with no fields.

### 1. Allergies and diets are in

The `dietary` value of each reservation is exported as stored, with `recordedAt`, `recordedBy` and `consentVersion`.

Why: the venue is the controller and the value is its record of what a guest declared. ADR-0045 (decision 8) keeps it sealed for years because it protects the guest and the venue if a reaction happens. An export without it would not be "everything it holds", and the venue would have to ask the operator for the rest. An admin already sees each value in the staff app.

Safeguards, and only these:

- Only the staff session of a venue admin exports (decision 2).
- Each export is in the venue's audit log (see [The audit entry](#the-audit-entry)).
- The document says it holds health data: `containsHealthData` is true when at least one exported reservation has a `dietary` value. The staff app shows that before the download, in its own step.
- The value reaches no log line. The export log counts rows only.

Alternatives: leave `dietary` out (the export is no longer complete, and the venue loses the evidence ADR-0045 keeps); an opt-in or opt-out switch on the request (one more choice for the admin, and the file is the venue's own either way; see the open questions); a second file for health data (two files to keep together, no gain in protection once both are on the same laptop).

### 2. Only the staff session of a venue admin may ask

An API key of every role fails with `forbidden`, an `admin` key and a key granted every venue (`*`) included. No MCP tool exports. A `read` or `write` session fails with `forbidden`. A session with no membership in the venue fails with `venue_not_found`.

Why: the export is every guest's data, health data and the team's emails in one call. An `admin` key lives in an integration's or an agent's configuration, where a leak is more likely than a stolen browser session. A `*` key would reach every venue of the instance. The logo upload, the email identity confirmation and the late-notice acknowledgement already take only a staff session for acts with this weight. A key can still read the same data page by page through the routes it already has, so this does not remove a capability from integrators. It keeps the one-call bulk copy, and the parts no read returns, behind a person.

Alternatives: also an `admin` key granted the venue by name (the leak case above; there are no key scopes to narrow it); an MCP tool (an agent would put the whole file in a model's context); an operator command only (the venue could not take its own data without asking the operator, which is the state this record ends).

### 3. Synchronous and streamed, with hard bounds

The engine answers in the same request. It does not build the file in memory and does not store it.

1. It checks the caller (decision 2), the rate limit and the concurrency bounds below.
2. It writes the audit entry in its own short transaction and commits it.
3. It opens one `REPEATABLE READ READ ONLY` transaction. Every section is read in that snapshot, so a booking and its events, allocations and guest agree with each other. The snapshot starts after the audit entry commits, so the export holds its own audit entry.
4. It reads each table of the venue in pages of 1,000 rows by primary key and writes each page to the response as it goes. Memory stays bounded by one page.
5. It ends the document with `counts` and `complete: true`, then commits.

The bounds:

| Bound | Value | When it is exceeded |
| --- | --- | --- |
| Exports of one venue at a time | 1 | `503` `venue_busy` with `Retry-After: 60`. Nothing is written. |
| Exports of the instance at a time | `EXPORT_CONCURRENCY`, 2 unless set | The same `503` `venue_busy`. The API refuses to start when `EXPORT_CONCURRENCY` plus the demo's build concurrency leaves fewer than 3 connections of `DATABASE_POOL_MAX`. |
| Exports per venue | 10 in 24 hours, rule `venue_export`, `RATE_LIMIT_VENUE_EXPORT` to change it | `429` `rate_limited` with `Retry-After`. Nothing is written. Charged only after the caller passed decision 2, as `logo_write` is. |
| Length of the snapshot | 10 minutes | The engine stops writing and closes the stream. |
| A client that stops reading | 60 seconds with no page sent (`idle_in_transaction_session_timeout`) | The same. |
| One page query | 30 seconds (`statement_timeout`) | The same. |

A stream cut short has no `counts` and no `complete`, and it is not valid JSON, so no JSON reader takes it for a whole export. The status line was already `200`, so the document is the only signal. The audit entry stays: it records that the venue's data was asked for and that bytes left. The caller tries again later, or asks the operator.

Why these numbers: an export holds one pool connection for its whole length, and a snapshot holds back vacuum. Two at a time leave the pool for bookings. The size of a real venue is an estimate, not a measurement: 100 bookings a day kept 400 days is about 40,000 reservations, and a few events each, roughly 100 MB of JSON. At 1 MB/s that is under two minutes, inside the 10-minute cap with room. The building step measures the time and size of a seeded venue of that size and states the result in the pull request.

Alternatives: a background job that writes a file and mails a link (it stores a second full copy of the guest data at rest, with its own expiry, deletion and link secret, for a size we do not have yet); build the whole file in memory with a row cap (memory grows with the venue, and a venue over the cap gets nothing); paged export requests (the caller would stitch pages from different moments, which loses the snapshot).

**The export is not a write of the venue's data, and takes no `Idempotency-Key`.** It changes nothing a client reads back except its own audit entry. A repeat must write a new entry, because each download is a new disclosure. Replaying a stored answer would mean keeping a copy of the export. It is a `POST` and not a `GET` because it has an effect, the audit entry and the rate-limit charge, and so that a session request passes the staff write guards: a trusted `Origin` and `application/json` (CLAUDE.md, the contract's write rules). A cross-site page cannot start an export through the admin's cookie.

### 4. Hashes of erased data

- **Tombstones are in.** A tombstone is the SHA-256 of a reservation id, not guest data (ADR-0045, decision 9). It is already in the event feed and in webhooks. The export carries the `tombstones` rows and the `tombstoneHash` of each event.
- **The blocklist's keyed hash is out.** `guest_blocklist.hash` is an HMAC of the email or phone under the instance secret `BLOCKLIST_KEY`. Outside this instance nobody can match it to a contact without that key, and another instance has another key. So it is useless to the venue and still pseudonymous personal data. The entry is exported with its id, kind, key id, reason, author and date, as the blocklist read returns it.
- **Sealed values are out.** Only `blocked:export` opens `blocked_data` (ADR-0045, decision 3). The export says that sealed data exists and until when: `blocked.rows`, the number of the venue's sealed rows not yet destroyed, and `blocked.lastDestroyAfter`, the latest destroy date, or null. It names no subject, no reason and no value.

Alternatives: export the blocklist hash (no use without the key; minimisation says leave it); leave the tombstones out (they are already public to every reader of the feed, and a venue that compares its webhook history with the export needs them); say nothing about blocked data (the venue would believe the file is all that exists).

### The file

One JSON document, UTF-8, `application/json`. It opens in any text editor, `jq`, a browser, Python or a spreadsheet's JSON import. JSON and not CSV because several columns are structured (`dietary`, `placement`, `theme`, `turnTimes`, arrays of weekdays) and one file keeps one snapshot. A venue that wants CSV converts a section, for example `jq -r '.reservations[] | [.id, .date, .partySize, .guestName] | @csv'`.

Name: `Content-Disposition: attachment; filename="opencovers-{venueId}-{YYYYMMDD}T{HHMMSS}Z.json"`, the snapshot time in UTC.

Layout, in this order, small sections first and the two largest last:

```json
{
  "format": "opencovers-venue-export",
  "formatVersion": 1,
  "contractVersion": "0.14.0",
  "venueId": "…",
  "exportedAt": "2027-01-15T10:00:00.000Z",
  "exportedBy": "user id",
  "auditEntryId": "57",
  "containsHealthData": false,
  "venue": {},
  "onlineBooking": {},
  "logo": {},
  "services": [], "tables": [], "floorItems": [],
  "members": [], "invitations": [], "apiKeys": [], "webhooks": [],
  "guests": [], "guestAudit": [],
  "reservations": [], "tableAllocations": [], "waitlist": [],
  "blocklist": [], "tombstones": [], "sentEmails": [],
  "audit": [], "events": [],
  "blocked": { "rows": 0, "lastDestroyAfter": null },
  "counts": { "services": 0, "…": 0 },
  "complete": true
}
```

- Each section holds the rows of one table, or of one table and its join, with the columns the [table below](#every-table) exports. A key is the column's name in `apps/api/src/db/schema.ts` (camelCase). `venue_id` is left out of every section: the document names its venue once, at the top.
- A timestamp is ISO 8601 in UTC with milliseconds. A `date` is `YYYY-MM-DD`. A `jsonb` value is JSON. An absent value is `null`, never a missing key.
- `events[].id` and `audit[].id` are the venue's own numbers (`seq`, ADR-0044), as the feed and the audit read return them. The internal serial ids are not exported.
- Rows are ordered by primary key, and `events` and `audit` by their number.

**Versioning.** `formatVersion` is an integer, 1 at the start. A new section or a new key does not change it: a reader ignores keys it does not know, as for every answer of the contract. Removing or renaming a key, or changing what a value means, raises it by one and is listed in `CHANGELOG.md`. `contractVersion` says which engine wrote the file.

**The logo is in.** `logo` holds the `venue_logos` row with its bytes in `data`, base64. A logo is at most 200 KB (C118), so at most about 270 KB of text. The engine may be the only place that holds the stored file. `logo` is null when the venue never uploaded one, and its image fields are null after a removal.

### Every table

Every table of `apps/api/src/db/schema.ts`, 40 of them, and the decision for each. "Exported" rows are the venue's own. "Excluded" rows belong to the venue and are left out on purpose. "Not venue data" rows belong to the instance or to an account, not to one venue.

| Table | Decision | Section | Columns left out | Why |
| --- | --- | --- | --- | --- |
| `venues` | Exported | `venue` | `resend_api_key`, `events_watermark` | The Resend key is a secret. The watermark is the engine's record of where it pruned the feed. |
| `venue_online_booking` | Exported | `onlineBooking` | none | `booking_key` is a public lookup handle, not a secret (contract, public routes). |
| `venue_logos` | Exported | `logo` | none | `bytes` as base64 `data`. |
| `services` | Exported | `services` | none | |
| `tables` | Exported | `tables` | none | |
| `floor_items` | Exported | `floorItems` | none | |
| `venue_memberships` | Exported | `members` | none | Joined with the member's `user` row: `userId`, `name`, `email`, `role`, as `GET /members` returns them. |
| `user` | Exported, members only | `members` | `email_verified`, `image`, `created_at`, `updated_at`, `first_signup` | An account can belong to several venues. Only the name and email of this venue's members go out, never their other venues. `first_signup` marks the instance's owner. An account that is not a member appears only as an id where a row names it. |
| `invitations` | Exported | `invitations` | `token_hash` | Secret. |
| `api_keys` | Exported, keys granted this venue by name | `apiKeys` | `hash` | The hash is the revoke handle and is left out with the key. Each key carries `keyId` instead, the 12-character reference the events already hold in `actor` (`keyIdOf`). A key granted only `*` is the instance's, not listed, as `GET /keys` does not list it. |
| `grants` | Exported with its key | `apiKeys` | `key_hash`, `venue_id` | Only the grant that names this venue: its `grantedBy`. The key's other grants are other venues'. |
| `webhook_endpoints` | Exported | `webhooks` | `secret` | Secret. |
| `guests` | Exported | `guests` | none | |
| `guest_audit` | Exported | `guestAudit` | `id` | The merge and erasure history, with the prior state of a merge. `id` is an instance-wide counter. `left_ids` is left out: it ties an erased guest to rows that can be another person's. |
| `reservations` | Exported | `reservations` | none | `dietary` included (decision 1). |
| `table_allocations` | Exported | `tableAllocations` | none | |
| `waitlist` | Exported | `waitlist` | none | |
| `guest_blocklist` | Exported | `blocklist` | `hash` | Decision 4. |
| `tombstones` | Exported | `tombstones` | none | Decision 4. |
| `sent_emails` | Exported | `sentEmails` | none | Which email went for which booking version. No address and no content is stored. |
| `membership_audit` | Exported | `audit` | `id` | `seq` goes out as `id` (ADR-0044). |
| `events` | Exported | `events` | `id` | `seq` goes out as `id` (ADR-0044). |
| `idempotency_keys` | Excluded | | | The engine's replay state. A key is a client's string with no meaning outside the engine, and `public:` keys belong to the guest channel. |
| `venue_sequences` | Excluded | | | Two counters. The numbers they hand out are in `events` and `audit`. |
| `email_outbox` | Excluded | | | The engine's queue of mails that are due ([ADR-0060](0060-a-mail-that-fails-is-sent-later.md)). `sentEmails` holds what left. |
| `self_service_links` | Excluded | | | A secret's hash and the life of that secret. |
| `waitlist_links` | Excluded | | | The same. |
| `blocked_data` | Excluded | `blocked` (count only) | | Decision 4. Only `blocked:export` opens it. |
| `blocked_data_access` | Excluded | | | The operator's record of opening sealed data. ADR-0045 keeps it out of the venue's audit read: the operator answers for it. |
| `demo_sandbox` | Not venue data | | | The demo's record of a visitor account: its normalized email and reset times. |
| `session` | Not venue data | | | Session tokens. |
| `account` | Not venue data | | | Passwords and provider tokens. |
| `verification` | Not venue data | | | Sign-in and verification tokens. |
| `oauth_client` | Not venue data | | | The instance's OAuth clients and their secrets (ADR-0014). |
| `oauth_resource` | Not venue data | | | Instance OAuth configuration. |
| `oauth_client_resource` | Not venue data | | | Instance OAuth configuration. |
| `oauth_refresh_token` | Not venue data | | | Tokens. |
| `oauth_access_token` | Not venue data | | | Tokens. |
| `oauth_consent` | Not venue data | | | An account's consent to an OAuth client. |
| `oauth_client_assertion` | Not venue data | | | Replay protection for client assertions. |

No table holds passkeys today. If an authentication plugin adds one, the test below fails until it is decided.

### The test that keeps the table true

The building step adds one source of truth, `EXPORT_PLAN` in `apps/api/src/lib/export.ts`: for each SQL table name, either `{ exported, section, columns, omit }` with a reason for each omitted column, or `{ excluded | notVenueData, reason }`. The export reads its column lists from it, so the plan and the export cannot disagree. A test, `apps/api/test/export-plan.test.ts`, fails when the plan and the database disagree:

1. **Schema.** Every `pgTable` exported by `schema.ts` (found with drizzle's `is(value, PgTable)` and `getTableConfig`) has a plan entry, and no plan entry names a table that is gone. For an exported table, its columns are exactly the exported columns plus the omitted ones: a new column fails with a message that names the table and the column, and says to decide it in `EXPORT_PLAN` and in this table.
2. **Database.** After the migrations, `information_schema.columns` of the `public` schema of `opencovers_test` lists the same tables and columns as `schema.ts`. A migration that adds a column the schema file does not declare fails here.
3. **Behaviour.** A fixture fills every exported table for two venues, A and B, with a sentinel string in every text column, and the test checks that it wrote at least one row to every exported table, so a newly exported table without a fixture fails. The export of A holds every exported column of every section, none of B's sentinels, and none of the secrets the fixture wrote: an API key and its hash, a webhook secret, a Resend key, invitation and link tokens and their hashes, a session token, an OAuth token, and the sealed bytes of a blocked row.

### The operator command

`pnpm --filter @opencovers/api venue:export -- --venue VENUE_ID --reason "REFERENCE"` writes the same document, from the same function and `EXPORT_PLAN`, to standard output. It exits non-zero with nothing written when the venue or the reason is missing or the venue is unknown. It writes the `venue_exported` audit entry with `actorUserId` null, which in this action means the operator, so the venue sees that its data was taken. The reason is written to the operator's log line with the venue id and the entry id: the audit log holds ids and counts, never free text. The rate limit and the concurrency bounds of the route do not apply to it, since it runs outside the API process. The snapshot and statement time limits do.

### The audit entry

`membership_audit` gains the action `venue_exported`, with `actorUserId` the admin who asked and every other field null. Its shape needs no new column: who and when is the record. The check constraint `membership_audit_action` lists the actions, so the building step changes it through `pnpm db:generate`: one migration that drops the check and adds it with the new value. No data moves. The `MembershipAuditEntry` union in `apps/api/src/lib/membership-audit.ts` and the `action` enum of the contract gain the value. The entry is kept and pruned like every audit entry.

### Isolation

The venue middleware already answers `venue_not_found` to a caller outside the venue. Every query of the export filters on the venue id. The rows that more than one venue shares are cut this way:

- An account in several venues: its name and email, never its other memberships.
- A key granted several venues: its principal, role and author, and only the grant that names this venue.
- A key granted `*`: not listed. It is the instance operator's.
- Accounts, sessions, OAuth rows and the demo's sandbox rows: not exported.
- An id of another account inside a venue row, such as `invitedBy` or `actorUserId`, stays an id.
- `ownerPrincipal`, `principal` and `createdBy` hold what the engine stored when the row was written, a key's principal or a staff member's email, and go out as stored. They are the venue's record of who acted, a former member included.

### The answer

`200` with `Content-Type: application/json; charset=utf-8`, the `Content-Disposition` above, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`. The engine does not compress it. A proxy may.

### Logging

One line per export when it ends: the venue id, the audit entry id, `complete` or `cut` with its cause (`timeout`, `client_gone` or `error`), the row count of each section and the duration. Never a value, a name, an email, the file name or a part of the document. An error is logged through `loggable` as elsewhere.

### The demo

With `DEMO_MODE=1` the export works as on any instance, with the same bounds. A sandbox holds invented data and the small caps of ADR-0022, so its export is small. It shows a visitor the feature. `demo_sandbox` is not exported.

### What decision 14 of ADR-0045 gets

When a venue leaves a hosted instance, the operator delivers two JSON files: this export, the live data, and the output of `blocked:export`, the sealed data opened. The removal of a venue, when it is built, calls the same export function with the operator as the actor, and then destroys. This record builds no removal. Once the export is built, clause 13.2 of the processor agreement can name it instead of a copy of the database. That text belongs to the session that owns the legal documents.

### Contract version

`info.version` stays `0.13.0` in this step, as for ADR-0042 and ADR-0045: the additions are `x-planned`, and `contractVersion` in the code must equal `info.version`. The step that builds the route raises both to `0.14.0`.

## Rollout

Each step is one pull request on `main`.

1. This record, the contract entry and C137 to C140. No code, no migration.
2. The engine: the operator command `venue:export` (see [The operator command](#the-operator-command)), the migration of the audit action, `EXPORT_PLAN` and its test, the route, the rate rule, the concurrency bounds and their startup check, the snapshot and the stream, the log line, the `venue_busy` and `rate_limited` lines of `docs/contract/errors.md`, the contract at `0.14.0`, and C137 to C140 PASS. The pull request states the measured time and size of a seeded venue of 40,000 reservations.
3. The staff app: an Export card in Settings for admins, with the health-data step, and the site and legal texts. Owned by the sessions that own those files.

## Consequences

Easier: a venue takes everything it holds without asking anyone, in a file it can open, and the processor agreement can point at a feature instead of a manual copy. A new table cannot ship without someone deciding whether it leaves with the venue.

Harder: every new table and column needs a line in `EXPORT_PLAN`. A health-data file now exists outside the engine, on the admin's machine, where the engine protects nothing. The audit entry and the warning are all the engine can do about that. An export holds a pool connection for up to 10 minutes. A large venue on a slow link may hit the cap and have to ask the operator.

We accept that an `admin` key cannot export, and that an agent must page through the reads to copy a venue.

## Alternatives considered

- **ZIP of CSV files.** Opens in a spreadsheet, but needs a ZIP writer (a dependency or a hand-written container), puts JSON inside cells for the structured columns, and splits one snapshot into many files.
- **JSON Lines.** Streams well, but a reader must know which line is which table, and no common tool opens it as one document.
- **A background job and a download link.** See decision 3.
- **An export per section** (only reservations, only guests). Several files from several moments, and the audit trail would not show what left together. A later filter can be added without changing this format.
- **Letting `GET` do it.** A cross-site page could start an export through the admin's cookie and spend the venue's budget.
- **Including the operator's access log of sealed data.** ADR-0045 keeps it for the operator. See the open questions.

## Notes from the building step

Step 2 kept the decisions above. Where the text left a detail open, or the code needed a small change, it did this:

- **`exportedBy` is null for the operator's command**, as `actorUserId` of its audit entry is. The contract marks it nullable.
- **A plan entry carries `decision`**: `exported` with `section`, `columns` and `omit`, or `excluded` or `notVenueData` with `reason`. The fields are the ones this record names.
- **`venue_id` is omitted in every exported table**, with its reason in `omit`, as "The file" says. `venues.id` stays: it is the row's own id. The `user` row's `id` is omitted because the member's `userId` already holds it.
- **A busy refusal gives its rate charge back.** A `503` `venue_busy` wrote and sent nothing, so it does not spend one of the venue's 10 exports. A body with a field is refused before the charge.
- **The demo's build concurrency counts only with `DEMO_MODE=1`.** Elsewhere no sandbox is built, so the startup check is `DATABASE_POOL_MAX` minus `EXPORT_CONCURRENCY`, at least 3.
- **A reader idle for 60 seconds is cut with cause `timeout`**, as the snapshot limit and the statement limit are. `client_gone` is a reader that closed the connection. The engine runs its own 60-second timer and sets `idle_in_transaction_session_timeout` behind it.
- **The measurement.** A seeded venue of 40,000 reservations (with 120,000 events, 40,000 allocations, 40,000 sent-email rows, 15,000 guests and their history, 2,000 waitlist entries and 500 tombstones) exports in 3.0 to 3.8 seconds over HTTP on localhost, 90,159,409 bytes (86 MiB), first byte after 20 to 70 ms. Machine: an AMD Ryzen 7 5800X (16 threads, 31 GB) under WSL2, PostgreSQL 16.16 in Docker on the same machine, the API on Node 26 through `tsx`, with other work loading the machine (load average 14 to 18). The API process's CPU limits it: 3.3 s of user CPU for a 3.5 s export, while Postgres renders the two largest sections in 0.54 s. Over a real link the reader's bandwidth decides: at 2 MB/s it took 42.5 s, and the 10-minute cap is reached below about 150 KB/s for this size. The API's resident memory stayed flat while a slow reader had taken 4 to 26 MB, so the stream follows the reader. The bounds stand.
- **Each row is rendered as JSON by Postgres** (`json_build_object` over the plan's columns), and the engine joins the rows of a page. No row is parsed in the API process.

## Answers of the owner

Answered on 2026-12-10.

1. **Health data switch.** None. The request has no option to leave `dietary` out.
2. **Keys.** No API key exports, an `admin` key included.
3. **Operator command.** Yes. The building step also adds `pnpm --filter @opencovers/api venue:export -- --venue VENUE_ID --reason "REFERENCE"`, so that clause 13 can be met when the venue's admins have lost access.
4. **The sealed-data access log.** `blocked_data_access` stays out of the file.
5. **The bounds.** Accepted as proposed, to be revisited with the building step's measurement.
6. **Idempotency.** Confirmed: the export takes no `Idempotency-Key`.
