# ADR-0044: A venue numbers its own events

- Status: Proposed
- Date: 2026-12-08
- Deciders: David Cabeza

The owner approved the direction on 2026-12-08: each venue numbers its own events, and that number is the public id and the cursor. The open questions at the end need an answer before this record is accepted. Nothing in this record is built.

## Context

A venue's data is isolated (CLAUDE.md). The event feed breaks that in one small way: its ids count the writes of every venue on the instance.

`events.id` is one `bigserial` for the whole instance (`apps/api/src/db/schema.ts`). Only `appendEvents` (`apps/api/src/lib/events.ts`) inserts into `events`, and it takes ids from that one sequence. The API then shows the id unchanged:

| Where | What the caller sees | Code |
| --- | --- | --- |
| `GET /v1/venues/{venueId}/events` | `events[].id`, and `nextCursor` as `{venueId}:{id}` | `app.ts` (the events route), `getEvents` in `lib/reservations.ts` |
| MCP `reservation.events` | the same body, passed through | `apps/mcp/src/index.ts` |
| Webhook delivery | `id` in the body and the `OpenCovers-Event-Id` header | `deliverEvent` in `lib/webhooks.ts`, `docs/contract/webhooks.md` |
| `GET /v1/venues/{venueId}/webhooks` | `lastError`, which names the id of the event that failed (`event 1042: HTTP 500`) and the range dropped by retention (`events after X up to W expired`) | `deliverEvent`, `deliverEndpoint` in `lib/webhooks.ts` |
| `GET /v1/venues/{venueId}/reservations/{reservationId}/trace` | `entries[].eventId` (C65), which the staff app uses as a list key | `lib/reservation-trace.ts`, `apps/web/src/lib/reservation-trace.ts` |
| Stored state | `webhook_endpoints.last_event_id` (each endpoint's cursor) and `venues.events_watermark` (the highest id retention pruned, behind `expired_cursor`) | `lib/webhooks.ts`, `pruneEvents` in `lib/reservations.ts` |

`membership_audit.id` has the same shape: one `bigserial` for the instance, returned as `entries[].id` by `GET /v1/venues/{venueId}/audit` and inside its `nextCursor` (`{venueId}:{id}`, `lib/membership-audit.ts`). The third `bigserial`, `guest_audit.id`, is never returned: the guest merge stores it in `idempotency_keys.version` and reads it back only inside the engine.

So a reader of one venue sees jumps in its ids, and each jump is the number of events other venues wrote in between. On an instance with one owner that says nothing new. On the hosted demo, where every visitor has a sandbox on one instance (ADR-0022), and on an instance shared by several owners, a reader learns how much the other venues are booking, and when. It learns no venue, reservation, guest or content. The contract never promised these numbers: `Event.id` says "Stable and monotonic within a venue", and C11 asks for monotonic ids with no gap for the reader. The count of other venues' writes is a side effect of the implementation.

[ADR-0026](0026-event-commit-order.md) already gives each venue an order of its own. `appendEvents` takes `pg_advisory_xact_lock(hashtextextended('events:<venueId>', 0))`, holds it to commit, and inserts all of a write's events in one statement as its last step. Within a venue, commit order is id order. A number that belongs to the venue can be handed out under that same lock and keep the same guarantee.

Decision drivers:

- A venue's ids, cursors and webhook payloads depend only on that venue's writes.
- ADR-0026 holds unchanged: within a venue, a reader never passes a number that commits later.
- A webhook endpoint does not lose or repeat an event across the upgrade.
- The holder of the events lock still waits on nothing.
- Few new moving parts. The project is pre-alpha with few external readers.

## Decision

### The number

`events` gains `seq bigint not null`, with a unique index on `(venue_id, seq)`. `seq` is the venue's number for the event. It starts at 1 for a new venue and goes up by one per event, with no gaps, because it is assigned inside the writing transaction and a rollback gives its numbers back.

`events.id` stays as the primary key and is never returned again. Nothing outside the engine reads it.

A new table holds the last number handed out:

```
venue_sequences (
  venue_id   text   references venues on delete cascade,
  name       text   check (name in ('events', 'audit')),
  last_value bigint not null,
  primary key (venue_id, name)
)
```

`appendEvents` keeps its lock and its single insert. After the lock it moves the `events` row of the venue forward by the number of rows it writes, and numbers its rows from there in their ordinal order:

```
insert into venue_sequences (venue_id, name, last_value) values ($venue, 'events', $count)
on conflict (venue_id, name) do update set last_value = venue_sequences.last_value + $count
returning last_value
```

The rows then get `seq = last_value - count + n`, where `n` is the ordinal the insert already uses. Only `appendEvents` touches that row, and only while it holds the venue's events lock, so the row lock never waits and the holder of the events lock still waits on nothing. Both statements run inside the lock, so the lock is held a little longer, by one upsert of one row in the same commit. No new flush.

`seq` is the public id everywhere the table above lists: `events[].id` of the feed and of `reservation.events`, the webhook body `id` and `OpenCovers-Event-Id`, `lastError`, and `eventId` of the trace. The feed reads `where venue_id = $1 and seq > $after order by seq`, served by the new unique index. A webhook endpoint stores a `seq` in `last_event_id`, a new endpoint starts at the venue's current `last_value`, and `venues.events_watermark` holds the highest `seq` that retention pruned. `pruneEvents` and the `expired_cursor` check compare `seq` with it as they compare `id` today.

### The cursor

The feed cursor becomes `{venueId}:e{seq}`. The letter makes a cursor issued before the upgrade, `{venueId}:{id}`, easy to tell apart. An old cursor fails with `expired_cursor`, the code a reader already handles by starting again from the latest events (`errors.md`, and the staff app's message). No new error code, so the closed list of codes does not change. A cursor of another venue or a malformed one still fails with `invalid_request`.

### The audit log

`membership_audit` gets the same treatment, with the `audit` row of `venue_sequences`. `seq` becomes `entries[].id`, and the cursor becomes `{venueId}:a{seq}`. An old audit cursor fails with `invalid_request`, as a malformed one does today. Only an admin reads this log and the staff app follows a cursor within one page view, so nothing outlives the upgrade.

The audit has no lock of its own today, and it does not need commit order: it is read newest first and C32 asks only that following `nextCursor` visits every entry once. The upsert on the `audit` row serializes a venue's audit writes until commit. The audit writes of one transaction go through one helper, called after every other lock of the transaction and before the events lock, so a holder of the `audit` row waits at most on the events lock, whose holder waits on nothing. Membership changes are rare, so the queue is short.

### The migration and backfill

One migration, made with `pnpm db:generate` and completed with the backfill before it is first applied. The API image runs `pnpm db:migrate` before it starts, so the old process is gone. The migration still locks `events`, `membership_audit` and `webhook_endpoints` against writes until it commits.

1. Add `events.seq` and `membership_audit.seq`, nullable.
2. Number the existing rows per venue in their current id order: `row_number() over (partition by venue_id order by id)`. Within a venue the id order is the commit order (ADR-0026), so the new numbers keep it.
3. Translate every stored id to the venue's new number: an id `x` becomes the highest `seq` of the venue among rows with `id <= x`, or 0 when there is none. This applies to `webhook_endpoints.last_event_id` and `venues.events_watermark`. An endpoint keeps its exact place: the next event it is sent is the one it would have been sent before. A watermark keeps its meaning, the last number that was pruned. A venue whose events were all pruned starts again at 0, and its next event is 1.
4. Fill `venue_sequences` with the highest `seq` per venue and name.
5. Set both columns `not null` and create the unique indexes `(venue_id, seq)`.

Rolling the code back after this migration is not safe: older code inserts no `seq`. A rollback restores the backup.

### Compatibility

- **Webhook endpoints.** Step 3 moves their stored cursors, so delivery resumes at the right event, with no loss and no repeat.
- **`lastError` already stored.** It names old ids until the next error replaces it. The migration sets it to null on every endpoint whose `failures` is 0, and leaves a failing endpoint's message, which the next attempt rewrites.
- **Pull readers holding a cursor.** Their next call fails with `expired_cursor` and they start again from the latest events, as after a long outage. The reasoning is in the open questions: a window that still translated old cursors would keep the instance-wide counter readable for as long as it lasts.
- **Readers that remember the highest id they processed.** `webhooks.md` suggests this for deduplication. After the upgrade the numbers of a venue are much lower, so such a reader would drop every new event as already seen. The release notes tell readers to reset what they stored when they upgrade. This is the main cost of renumbering, and the first open question.
- **Contract version.** The id values, the cursor shape and the old cursors' answer change, so `info.version` goes up by a minor, marked breaking in the changelog, as ADR-0023's amendment did while the project is pre-alpha. The MCP package passes the cursor through and needs no new version; its tool description and `docs/contract/mcp.md` say the cursor is opaque and belongs to one venue.

### What else it touches

- **The hosted demo.** A reset or an expiry deletes the sandbox's venue (`purgeVenue`), and `venue_sequences` goes with it by its cascade, so `VENUE_TABLES_IN_DELETE_ORDER` does not list it and the test that compares that list with the schema stays green. A new sandbox has a new venue id and starts at 1. Sandboxes send no webhooks (ADR-0022). This record adds no screen and no setting, so the demo template does not change.
- **Erasure.** Tombstones and the blanked rows do not change. The `erased` events that `erase` and the retention sweep append last (ADR-0026) are numbered like any other, in one call, so a long erasure still holds the lock only for its final insert and commit.
- **Retention.** `pruneEvents` deletes by `occurred_at` as today and stores the highest pruned `seq` as the watermark. `venue_sequences` is not pruned, so a venue never reuses a number after its events are pruned, which `max(seq) + 1` alone would do. Membership audit retention deletes rows and never touches the counter either.
- **Idempotent replays.** A replay writes no event and returns the stored result. No write answer carries an event id, so nothing changes there.
- **The events-insert test of ADR-0026** (`apps/api/test/events-commit-order.test.ts`, "event writes go through the one helper") stays and still finds only `events.ts`. It gains two checks: no other file under `src/` writes `venue_sequences`, and two venues writing in turn each read numbers 1 to n. Four tests insert events with raw SQL or `db.insert` and set no `seq` (`event-origin`, `move-history-upgrade`, `retention-setting`, `demo-reset`). They will go through `appendEvents` or set `seq` themselves.

## Rollout

Each step is one pull request on `main`:

1. This record. No code, no contract change.
2. Events: the migration and backfill, `appendEvents`, the feed and its new cursor, webhooks, the trace, retention, the contract and its version, the changelog upgrade note, and the tests. C11, C13, C15, C65 and the new case below. The contract changes in this step, with the code, as CLAUDE.md asks.
3. The membership audit: its `seq`, the helper, the audit cursor, C32 and the audit part of the new case.
4. The MCP tool description and `docs/contract/mcp.md`. No new tool, so the count stays at 21.

## Conformance

The contract files are not edited in this pull request. Step 2 and step 3 change them:

- **C11 Event feed.** Ids are numbered per venue from 1, and a write of another venue changes no id or cursor of this one. The no-gap rule stays. If the second open question is answered yes, it also says that ids follow each other by one after the oldest retained event.
- **C13 Cursor expiry.** Adds: a cursor issued before the upgrade fails with `expired_cursor`.
- **C15 Webhooks.** The body `id`, `OpenCovers-Event-Id` and the numbers in `lastError` are the venue's numbers. An endpoint that existed before the upgrade gets, after it, the event it would have been sent next.
- **C32 Member removal revocation and audit read.** `id` and the cursor are numbered per venue. An audit cursor from before the upgrade fails with `invalid_request`.
- **C65 Reservation trace.** `eventId` is the venue's number, the same as the feed's `id`.
- **New case, the next free number (C128 today): a venue's numbers do not count other venues.** Two venues write in turn. Each reads ids 1 to n in its feed, its webhook deliveries, its traces and its audit log, the same as if it were alone on the instance.
- `openapi.yaml`: the descriptions of `Event.id`, `TraceEntry.eventId`, `MembershipAuditEntry.id`, and the `cursor` parameters of the events and audit routes. `webhooks.md`: the delivery, deduplication and retention sections. `errors.md`: `expired_cursor` also covers a cursor from before the upgrade. `conformance-status.md` follows the cases.

## Consequences

Easier: an event id says nothing about other venues, on the demo or on a shared instance. A reader can see that it missed nothing when the next id is its last one plus one. A sandbox starts at 1, so a reset looks the same each time.

Harder: one more table, a migration that rewrites stored cursors, and an upgrade that asks pull readers and some webhook receivers to start again. A venue's event writes take one more row update under the lock. The audit log, which had no lock, now serializes a venue's writes.

We accept that a reader's old cursor stops working once, while the project is pre-alpha.

## Alternatives considered

- **Accept it and document the limit.** No work, and the count of other venues' activity is small. Rejected: isolation is a design rule, the hosted demo is a shared instance by design, and the fix fits under a lock we already take. It stays the fallback if this record is turned down.
- **Opaque or encrypted cursors.** Encrypting the cursor alone hides nothing, because the same number is in each event's `id`, the webhook header and the trace. Encrypting every id too gives readers tokens they cannot order, while `webhooks.md` tells them to keep the highest id, and it brings a key to manage and rotate. Rejected.
- **A database sequence per venue.** Each venue creation would be DDL, and every demo sandbox would create and drop a sequence, filling the catalog. `nextval` is not rolled back, so numbers would have gaps, and the ADR-0026 lock would still be needed for commit order. Rejected.
- **`max(seq) + 1` under the lock, with no counter table.** No new table and no row update, only a read of the unique index. Retention can delete every event of a venue, after which `max` would restart and reuse numbers that readers have already seen, so it would have to read `greatest(max(seq), events_watermark)` in the same statement. That works, but it ties correctness to the watermark staying right. The counter makes reuse impossible for the cost of one upsert. A close second.
- **A counter column on `venues`.** That row is locked by other writes (`createWebhook` takes it `for update`, `purgeVenue` too), so the events lock holder could wait on it, against ADR-0026's lock order. Rejected for the separate table.
- **Keep the current values and number forward.** See the first open question.

## Open questions for the owner

1. **Renumber from 1, or keep the current numbers and count forward?** The approved direction renumbers. The other way keeps every existing `seq` equal to the current `id` and numbers each venue's new events from its own highest one. Every current id, cursor, stored webhook position and receiver's "highest id seen" stays valid, so the backfill becomes `seq = id`, step 3 of the migration goes away, the cursor needs no new shape, no reader has to start again, and the version change is not breaking. Numbers written after the upgrade count only the venue. What stays visible is the old gaps, which the same reader has already seen, until retention prunes them. This record recommends keeping the current numbers, unless a clean start at 1 is worth the forced restart.
2. **Promise numbers that follow each other by one?** The engine will produce them. Promising them in C11 lets a reader detect a gap. Not promising them leaves room to change the counter later.
3. **Old cursors: `expired_cursor` at once, or a transition window?** A window would translate an old cursor through the internal id. Anyone could then send made-up old cursors and learn where the instance-wide counter stood at each of their own events, so the window keeps the effect this record removes. This record recommends no window. If the answer to question 1 is to keep the current numbers, the question goes away.
4. **The audit log in the same series, or later?** It has the same shape and far fewer writes. This record puts it in step 3.
