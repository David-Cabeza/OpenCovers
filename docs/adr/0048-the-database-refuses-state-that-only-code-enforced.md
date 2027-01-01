# ADR-0048: The database refuses state that only code enforced

- Status: Accepted (the owner approved the direction on 2026-12-14; migration 0068 is merged, and 0070 is the validation step)
- Date: 2026-12-14
- Deciders: David Cabeza (owner)

## Context

The design rule of `CLAUDE.md` says the database enforces no-overlap and application code does not. An audit of the engine on 2026-12-14 listed the single-row invariants that hold today only because the code that writes them is careful. A write that skips that code (an operator's SQL, a migration, a future route, a bug) can store a row the engine then misreads:

- `reservations.status` and `waitlist.status` are `text` with no check. A test seeded the state `completed`, which does not exist.
- `venue_memberships.role` and `api_keys.role` are `text` with no check. The role gate (`app.ts`) denies a write only when the role is `read`, so any other value writes. It fails open.
- A party of 0, a table of 0 seats, and a reservation that ends when it starts have no check. The no-overlap constraint never conflicts with an empty range, so such a reservation holds a table without blocking it.

Constraint against doing it in one step: the migration runs at API start, on the hosted demo and on every real instance. A check that is validated against rows already stored fails when one row breaks it, and the API then does not start. Migration 0063 solved this for service times in two steps: add the check `NOT VALID`, validate it later. This record does the same.

## Decision

Migration `0068_database_checks` adds ten checks, all `NOT VALID`. A `NOT VALID` check is not run against stored rows, so the migration cannot fail on old data. It is run on every insert and every update of a row, so no new violation gets in.

| Check | Rule | Enforced before in |
| --- | --- | --- |
| `reservations_status` | `status` is `booked`, `seated`, `attended`, `no_show` or `cancelled` | `ALLOWED_TRANSITIONS` and `cancelReservation` in `lib/reservations.ts`, under a row lock; the column had no check |
| `reservations_party_size` | `party_size >= 1` | Input validation of the create and modify routes |
| `reservations_window` | `starts_at < ends_at` | The engine builds the window from a start and a positive duration |
| `reservations_late_only_booked` | `late_minutes` is null unless `status = 'booked'` (ADR-0043) | `NO_LATE_NOTICE` spread into every status change, and a comment in `schema.ts` |
| `tables_seats` | `seats >= 1` | Input validation of the table routes |
| `waitlist_status` | `status` is `waiting`, `seated` or `cancelled` | `lib/waitlist.ts` (`seat` and `cancel` read `waiting` first) |
| `waitlist_party_size` | `party_size >= 1` | Input validation of the waitlist routes |
| `waitlist_seated_reservation` | a `seated` entry has a `reservation_id` | `lib/waitlist.ts`, which sets both in one update |
| `venue_memberships_role` | `role` is `read`, `write` or `admin` | Input validation of invitations and memberships (`invitations_role` already checks the invitation) |
| `api_keys_role` | `role` is `read`, `write` or `admin` | The key routes (`oneOf`) |

Not in this record: `table_allocations.active` against the reservation status, and the window and venue of an allocation against its reservation. They span two rows and need a trigger or a composite key; they get their own record.

### Validating the checks

Validating is a separate, later step. Before it, an operator finds the rows that would stop it. On the hosted demo that is the sweep after the first deploy of 0068. On any other instance the operator runs the same query. Each line is one check with its count of offending rows. All zeros means the validation is safe.

```sql
SELECT 'reservations_status' AS "check", count(*) FROM reservations WHERE status NOT IN ('booked', 'seated', 'attended', 'no_show', 'cancelled')
UNION ALL SELECT 'reservations_party_size', count(*) FROM reservations WHERE party_size < 1
UNION ALL SELECT 'reservations_window', count(*) FROM reservations WHERE NOT (starts_at < ends_at)
UNION ALL SELECT 'reservations_late_only_booked', count(*) FROM reservations WHERE late_minutes IS NOT NULL AND status <> 'booked'
UNION ALL SELECT 'tables_seats', count(*) FROM tables WHERE seats < 1
UNION ALL SELECT 'waitlist_status', count(*) FROM waitlist WHERE status NOT IN ('waiting', 'seated', 'cancelled')
UNION ALL SELECT 'waitlist_party_size', count(*) FROM waitlist WHERE party_size < 1
UNION ALL SELECT 'waitlist_seated_reservation', count(*) FROM waitlist WHERE status = 'seated' AND reservation_id IS NULL
UNION ALL SELECT 'venue_memberships_role', count(*) FROM venue_memberships WHERE role NOT IN ('read', 'write', 'admin')
UNION ALL SELECT 'api_keys_role', count(*) FROM api_keys WHERE role NOT IN ('read', 'write', 'admin');
```

The follow-up is migration `0070_validate_database_checks`: `ALTER TABLE ... VALIDATE CONSTRAINT` for each check, inside a `DO` block that validates a check only when its count above is zero, as 0063 does. An instance with a leftover row then keeps that check `NOT VALID`. The two migrations do not stop its start, but a later write in the same start can (corrected on 2026-12-31). Migration 0072 and `backfillGuests` update the stored bookings that have a contact, and the database refuses that update on a booking that breaks a `reservations_*` check. The API then does not start, and `scripts/update.sh` does not go back by itself. If the booking has no guest record, the migrations stay applied and the previous release does not start either until the row is repaired. So the operator finds and fixes the rows before the upgrade, as the upgrade note in `docs/deploy.md` says. A row that stops nothing can be fixed later, with the `VALIDATE` run by hand. Validating takes a `SHARE UPDATE EXCLUSIVE` lock, which does not block reads or writes.

- The migration is safe on any stored data, so it does not depend on the sweep. The sweep of the hosted demo is run apart from this change, by the session that coordinates it. It tells whether the demo ends with all ten validated.
- All pending migrations run in one transaction. On a fresh install, or an upgrade from before 0068, 0068, 0069 and 0070 run together: the exclusive locks of 0068 are then held until the commit, and the lighter lock of the validation changes nothing. 0070 writes no row, so it queues no deferred trigger of 0069 and cannot fail with `pending trigger events`.
- A repair of a reservation's status or window has to move its allocations in the same transaction, or 0069 refuses it at commit.
- `test/database-checks-upgrade.test.ts` runs the upgrade with clean data, with one bad row for each check, and the statements of `docs/deploy.md` as written there.

A `NOT VALID` check still has one effect on old rows: an update that leaves a bad value in place is refused. An old row fails the check only if it is written again without fixing it.

## Consequences

- A new write that breaks one of these rules gets a `check_violation` from Postgres, whatever wrote it. The API turns an unexpected database error into a 500, so the routes keep their own validation and answer `invalid_request` first.
- A role outside the three no longer reads as "can write". The gate fails closed once the check holds.
- Until validation, old rows are unchecked. 0070 validates on every instance each check that no stored row breaks. A check that one does break stays unchecked for old rows until the operator repairs them.
- One test seeded the status `completed` (`bind-limit.test.ts`). It now seeds `attended`.
- The demo redeploys on this change and the migration runs at its start.

## Alternatives considered

- Add the checks validated, after a repair `UPDATE` as in 0063. Rejected: there is no right value to repair a bad status, a party of 0 or an empty window to, and a wrong guess changes a guest's booking.
- Add them validated and let startup fail on bad data. Rejected: a stopped API is worse than an unchecked old row.
- A Postgres enum for status and role. Rejected: changing an enum's values is harder than changing a check, and the other states in the schema (`waitlist_source`, `events_channel`) are checks already.
- Leave it to property tests. They find a bug in the code they exercise; a check holds against every writer, including the ones nobody wrote a test for.
