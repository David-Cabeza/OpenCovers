# ADR-0044: A venue numbers its own events

- Status: Accepted
- Date: 2026-12-08
- Deciders: David Cabeza

The owner approved the direction on 2026-12-08: each venue numbers its own events, and that number is the public id and the cursor. The same day the owner chose to keep every current number and count forward from it, rather than renumber from 1, and to treat the membership audit log in the same series. Steps 2 and 3 of the Rollout are built, with contract version 0.11.0, and C128 passes in [conformance-status.md](../contract/conformance-status.md). Step 2 (contract 0.10.0, migration `0061_venue_event_seq`) numbers the events: `events.seq`, `venue_sequences` and its `events` row, written only by `appendEvents`. Step 3 (contract 0.11.0, migration `0062_membership_audit_seq`) numbers the membership audit: `membership_audit.seq` and the `audit` row, written only by `recordMembershipAudit` in `apps/api/src/lib/membership-audit.ts`, which takes all of a transaction's audit entries in one call. To call it after every other lock, `removeMember` and `changeMemberRole` now write their `member_removed` or `role_changed` entry together with the `invite_revoked` entries at the end of the transaction, and `addToBlocklist` writes its `guest_blocked` entries in one call after its inserts. `transferCreator` writes one call per venue, in venue id order. Step 4 is built too: the `reservation.events` description and its `cursor` say the cursor is opaque and belongs to one venue, in the package release after 0.7.0, and `docs/contract/mcp.md` has a section on reading the feed.

One deviation from the Decision, made in step 2: `venue_sequences` has no foreign key to `venues`, unlike the sketch below. `events` has none either, so a cascade would have removed a venue's counter while its events stayed, and its next write would have restarted at 1 and collided with them. The demo purge deletes the counter with the sandbox's events: `venue_sequences` is in `VENUE_TABLES_IN_DELETE_ORDER` in `apps/api/src/demo/purge.ts`.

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

`events` gains `seq bigint not null`, with a unique index on `(venue_id, seq)`. `seq` is the venue's number for the event and the only one the API shows. `events.id` stays as the primary key and is never returned again. Nothing outside the engine reads it.

Every event that exists at the upgrade keeps its number: its `seq` is its current `id`. Events written after the upgrade are numbered by their venue alone, one up per event, with no gaps, because the number is assigned inside the writing transaction and a rollback gives it back. A venue created after the upgrade starts at 1.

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

### Where an existing venue starts counting

The counter of every venue that exists at the upgrade starts at the value the instance-wide sequence `events_id_seq` has reached, not at the venue's own highest id. A cursor, an endpoint's `last_event_id` or a reader's "highest id seen" may hold any number the instance has issued: an empty page or a new endpoint can carry a position taken from the instance. Starting each counter above all of them means no stored or remembered position can sit ahead of a venue's next event, so nothing is skipped and nothing repeats.

The cost is one jump in each venue's numbers at the upgrade, which shows where the instance counter stood at that moment. It is a single figure, of the kind the same reader could already see before the upgrade, and nothing after it counts other venues.

### The cursor

The feed cursor keeps its shape, `{venueId}:{seq}`. A cursor issued before the upgrade holds an old id, which is now the `seq` of the same event, so it keeps working and the reader continues where it stopped. `expired_cursor` keeps its meaning (the cursor is older than retention). A cursor of another venue or a malformed one still fails with `invalid_request`. No error code and no cursor format changes.

### The audit log

`membership_audit` gets the same treatment, with the `audit` row of `venue_sequences`: existing rows keep their number as `seq`, each venue's counter starts at the value `membership_audit_id_seq` has reached, and `seq` becomes `entries[].id` and the number in the cursor, whose shape stays `{venueId}:{seq}`. An audit cursor from before the upgrade keeps working.

The audit has no lock of its own today, and it does not need commit order: it is read newest first and C32 asks only that following `nextCursor` visits every entry once. The upsert on the `audit` row serializes a venue's audit writes until commit. The audit writes of one transaction go through one helper, called after every other lock of the transaction and before the events lock, so a holder of the `audit` row waits at most on the events lock, whose holder waits on nothing. Membership changes are rare, so the queue is short.

### The migration

One migration, made with `pnpm db:generate` and completed by hand before it is first applied. The API image runs `pnpm db:migrate` before it starts, so the old process is gone. The migration locks `events` and `membership_audit` against writes until it commits.

1. Add `events.seq` and `membership_audit.seq`, nullable, and set `seq = id` on every row.
2. Create `venue_sequences` and give every existing venue an `events` row and an `audit` row, at the current values of `events_id_seq` and `membership_audit_id_seq`.
3. Set both columns `not null` and create the unique indexes `(venue_id, seq)`.

No stored cursor is rewritten: `webhook_endpoints.last_event_id`, `venues.events_watermark` and `lastError` already hold numbers that are valid `seq` values.

Rolling the code back after this migration is not safe: older code inserts no `seq`. A rollback restores the backup.

### Compatibility

Nothing a reader holds stops working.

- **Webhook endpoints** resume at the event they would have been sent next, with no loss and no repeat.
- **Pull readers holding a cursor** continue from it.
- **Readers that remember the highest id they processed**, as `webhooks.md` suggests for deduplication, keep working: a venue's numbers after the upgrade are all higher than any number issued before it.
- **Contract version.** The meaning of the ids changes and the shapes do not, so `info.version` goes up by a minor that is not breaking. The changelog says that ids now count only the venue's writes and that a venue's numbers jump once at the upgrade. The MCP package passes the cursor through and needs no new version; its tool description and `docs/contract/mcp.md` say the cursor is opaque and belongs to one venue.

### Gaps

The engine produces consecutive numbers for events written after the upgrade, but the contract does not promise them. A venue's history still holds the old gaps and the jump at the upgrade until retention prunes them, so a reader could not rely on the rule for those events, and leaving it out keeps room to change the counter later. C11 keeps its no-gap rule for the reader: a reader never skips a committed event.

### What else it touches

- **The hosted demo.** A reset or an expiry deletes the sandbox's venue (`purgeVenue`), and `venue_sequences` goes with it by its cascade, so `VENUE_TABLES_IN_DELETE_ORDER` does not list it and the test that compares that list with the schema stays green. A new sandbox has a new venue id and starts at 1. Sandboxes send no webhooks (ADR-0022). This record adds no screen and no setting, so the demo template does not change.
- **Erasure.** Tombstones and the blanked rows do not change. The `erased` events that `erase` and the retention sweep append last (ADR-0026) are numbered like any other, in one call, so a long erasure still holds the lock only for its final insert and commit.
- **Retention.** `pruneEvents` deletes by `occurred_at` as today and stores the highest pruned `seq` as the watermark. `venue_sequences` is not pruned, so a venue never reuses a number after its events are pruned. Membership audit retention deletes rows and never touches the counter either.
- **Idempotent replays.** A replay writes no event and returns the stored result. No write answer carries an event id, so nothing changes there.
- **The events-insert test of ADR-0026** (`apps/api/test/events-commit-order.test.ts`, "event writes go through the one helper") stays and still finds only `events.ts`. It gains two checks: no other file under `src/` writes `venue_sequences`, and two venues writing in turn each read numbers 1 to n. Four tests insert events with raw SQL or `db.insert` and set no `seq` (`event-origin`, `move-history-upgrade`, `retention-setting`, `demo-reset`). They will go through `appendEvents` or set `seq` themselves.

## Rollout

Each step is one pull request on `main`:

1. This record. No code, no contract change.
2. Events: the migration, `appendEvents`, the feed, webhooks, the trace, retention, the contract and its version, the changelog note, and the tests. C11, C15, C65 and the new case below. The contract changes in this step, with the code, as CLAUDE.md asks.
3. The membership audit: its `seq`, the helper, C32 and the audit part of the new case.
4. The MCP tool description and `docs/contract/mcp.md`. No new tool, so the count stays at 21.

## Conformance

The contract files are not edited in this pull request. Step 2 and step 3 change them:

- **C11 Event feed.** A venue's ids grow only with that venue's writes: a write of another venue changes no id or cursor of this one. The no-gap rule for the reader stays. Consecutive numbers are not promised.
- **C15 Webhooks.** The body `id`, `OpenCovers-Event-Id` and the numbers in `lastError` are the venue's numbers. An endpoint that existed before the upgrade gets, after it, the event it would have been sent next.
- **C32 Member removal revocation and audit read.** `id` and the cursor number count only the venue's audit entries.
- **C65 Reservation trace.** `eventId` is the venue's number, the same as the feed's `id`.
- **New case, the next free number when step 2 opens: a venue's numbers do not count other venues.** Two venues created on the same instance write in turn. Each reads ids 1 to n in its feed, its webhook deliveries, its traces and its audit log, the same as if it were alone on the instance.
- `openapi.yaml`: the descriptions of `Event.id`, `TraceEntry.eventId`, `MembershipAuditEntry.id`, and the `cursor` parameters of the events and audit routes. `webhooks.md`: the delivery and deduplication sections. `conformance-status.md` follows the cases.

## Consequences

Easier: an event id written after the upgrade says nothing about other venues, on the demo or on a shared instance. A sandbox starts at 1, so a reset looks the same each time. No reader has to start again.

Harder: one more table and a migration. A venue's event writes take one more row update under the lock. The audit log, which had no lock, now serializes a venue's writes. Existing venues keep their old gaps until retention prunes them, and their numbers jump once at the upgrade.

## Alternatives considered

- **Accept it and document the limit.** No work, and the count of other venues' activity is small. Rejected: isolation is a design rule, the hosted demo is a shared instance by design, and the fix fits under a lock we already take. It stays the fallback if this record is turned down.
- **Opaque or encrypted cursors.** Encrypting the cursor alone hides nothing, because the same number is in each event's `id`, the webhook header and the trace. Encrypting every id too gives readers tokens they cannot order, while `webhooks.md` tells them to keep the highest id, and it brings a key to manage and rotate. Rejected.
- **A database sequence per venue.** Each venue creation would be DDL, and every demo sandbox would create and drop a sequence, filling the catalog. `nextval` is not rolled back, so numbers would have gaps, and the ADR-0026 lock would still be needed for commit order. Rejected.
- **`max(seq) + 1` under the lock, with no counter table.** No new table and no row update, only a read of the unique index. Retention can delete every event of a venue, after which `max` would restart and reuse numbers that readers have already seen, so it would have to read `greatest(max(seq), events_watermark)` in the same statement. That works, but it ties correctness to the watermark staying right. The counter makes reuse impossible for the cost of one upsert. A close second.
- **A counter column on `venues`.** That row is locked by other writes (`createWebhook` takes it `for update`, `purgeVenue` too), so the events lock holder could wait on it, against ADR-0026's lock order. Rejected for the separate table.
- **Renumber every venue from 1.** A clean history with no old gaps. Rejected by the owner on 2026-12-08: every stored webhook position and pull cursor would have to be rewritten or expire, and a receiver that remembers the highest id it saw would drop every new event as already processed. Keeping the numbers costs only gaps that readers have already seen.
