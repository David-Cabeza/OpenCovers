# ADR-0049: Allocations follow their reservation in the database

- Status: Accepted
- Date: 2026-12-16
- Deciders: David Cabeza (owner)

## Context

The no-double-booking rule rests on one exclusion constraint, `table_allocations_no_overlap` (migration 0016). It compares the `venue_id`, `table_id` and window of an allocation, and only rows where `active` is true. Those values are copies of the reservation. Two rules about the copies are kept only by `lib/reservations.ts`:

- N2: an allocation is `active` exactly when its reservation is `booked` or `seated`. `setStatus` clears `active` on `attended` and `no_show`, and `cancelReservation` deletes the allocations.
- N3: an allocation has the venue and window of its reservation. `createReservation` and `modifyReservation` write both from the same values.

If a write breaks either rule, the constraint checks the wrong rows and nothing reports it. An active allocation left on a finished reservation blocks a free table. An inactive allocation, or one with an old window, lets a second booking take a held table. ADR-0048 moved the single-row rules into checks and left these two, which span two tables, to this record.

The test sweep (`test/invariants.ts`, `alloc_active_mismatch` and `alloc_window_mismatch`) already runs both rules after every API test. It covers the paths the tests exercise. It does not cover an operator's SQL, a migration, or a code path no test reaches.

## Options measured

Both options were built as throwaway prototypes on private databases on 2026-12-15 and run against the API suite and a fuzz. Neither prototype is in this change.

**A. Composite foreign key with `ON UPDATE CASCADE`.** `reservations` gets a unique key on `(id, venue_id, starts_at, ends_at, status)`. `table_allocations` gets a `status` column and a foreign key on those five columns to that key, `ON UPDATE CASCADE`. `active` becomes `GENERATED ALWAYS AS (status IN ('booked', 'seated')) STORED`, so the exclusion predicate `WHERE (active)` follows the copied status. A plain `CHECK` tying a writable `active` to the copied status does not work. A cascade that changes `status` would leave the old `active` in place, and a check cannot be deferred to the end of the statement.

**B. Deferred constraint trigger.** One PL/pgSQL function, called by two `CONSTRAINT TRIGGER`s that are `DEFERRABLE INITIALLY DEFERRED`. One trigger runs after an insert or update on `table_allocations`. The other runs after an update of `status`, `venue_id`, `starts_at` or `ends_at` on `reservations`. At commit, the function looks for an allocation of the touched reservation that breaks N2 or N3 and raises `integrity_constraint_violation` naming `table_allocations_follow_reservation`. When an allocation fires the trigger, the function first reads its reservation `FOR SHARE`. At `READ COMMITTED`, that read waits for a concurrent status or window change of the same reservation to commit, so two transactions cannot each pass their check and commit the pair that breaks the rule. Above `READ COMMITTED` this does not hold (see [Isolation level](#isolation-level)). The schema, the exclusion constraint and the engine code do not change.

| | Baseline (main) | A: composite FK | B: constraint trigger |
| --- | --- | --- | --- |
| Fuzz, random SQL writes (seed 42) | 1,500 transactions, 339 left N2 or N3 broken | 3,000 transactions, 0 broken, 1,282 refused | 3,000 transactions, 0 broken, 1,766 refused |
| Two transactions: status to `no_show`, and insert of an active allocation | both commit, N2 broken | the insert is refused (foreign key) | the insert is refused at commit (trigger) |
| Full API suite (8 workers on a loaded machine, load average about 10 on 16 cores) | not completed (see below) | 13 failed tests in 19 files | 17 failed tests in 20 files |
| Failures caused by the prototype | | 8 tests in 4 files (move, availability property): the cascade moved the window on the old table first and hit the exclusion constraint, so modify answered `slot_taken`. Moving the delete of the old allocations before the reservation update fixed all 156 tests in those files. 2 files insert allocations without `status`, and the export plan has an undecided column. | 14 tests in 7 files (`dietary`, `late-notice`, `link-resend`, `move-reservation`, `public-booking`, `public-hardening`, `self-service`). Each moves a reservation or sets its status by SQL without its allocation, which the invariant sweep lists as an exception today. The trigger refused all of them. |
| Failures not caused by it | | 11 upgrade test files (60 s hook timeouts; two that were run again alone passed), `erasure-lock-order` (timed out waiting for its interleaving) | 11 upgrade test files (same timeouts), 2 `webhooks` timing tests |
| Engine code changed | | `schema.ts` (new column), the allocation inserts of create and modify, `setStatus` (stops writing `active`), and the order of modify's writes | none |
| Schema rewrite | `active` dropped and re-added as a generated column, which rewrites the table. The exclusion constraint is dropped and rebuilt. A unique index is added on `reservations`. | none |
| Pair-writers and simultaneous-creates properties (default runs) | | passed | passed |

The fuzz gave each transaction one to three raw SQL writes from twelve kinds: change a reservation's status, window or venue, or an allocation's `active`, window, venue, owner or (A) status; insert or delete an allocation. After each commit it counted N2 and N3 violations. On main the same fuzz finds violations within a few transactions, so it can detect what it looks for.

The prototypes were not timed. What was measured is the implementation of B, under [Measured on the implementation](#measured-on-the-implementation).

## Decision

B, the deferred constraint trigger, gated on a latency measurement, which it passed.

Why B over A:

- B changes no engine code and no table shape. The no-overlap constraint, the most important line in the schema, stays as it is. A rebuilds it and rewrites `table_allocations`.
- A changes when the exclusion constraint fires. The cascade from the reservation update checks the new window on the old tables, so modify had to be reordered. That is a change to the most delicate write path, found only because the move tests failed. Other orderings of this kind may exist where no test looks.
- A adds a five-column unique index on `reservations`. That makes `status` and the window key columns, so every status change maintains one more index and stops being a HOT update.
- A fixes a reservation moved by SQL quietly, by moving its allocations with it. B refuses it. Refusing a write around the engine is the stance ADR-0048 took.

### Implementation

1. Migration `0069_allocations_follow_reservation`: the function and the two constraint triggers as prototyped, plus the isolation refusal above and `SET search_path FROM CURRENT`, so that a writer with an empty `search_path` (a data load) is checked and not refused by a missing table name. No `NOT VALID` step exists for a trigger. It checks only the rows a transaction touches, which is what `NOT VALID` does for a check, so rows stored before it are not read.
2. Before the migration, and again before the ADR is accepted, run the offender query on the hosted demo and tell operators to run it. All zeros means no stored row breaks N2 or N3:

   ```sql
   SELECT 'n2_active' AS "rule", count(*) FROM table_allocations a JOIN reservations r ON r.id = a.reservation_id
     WHERE a.active <> (r.status IN ('booked', 'seated'))
   UNION ALL SELECT 'n3_window_venue', count(*) FROM table_allocations a JOIN reservations r ON r.id = a.reservation_id
     WHERE a.starts_at <> r.starts_at OR a.ends_at <> r.ends_at OR a.venue_id <> r.venue_id;
   ```

   A row this finds is repaired by hand, by making the allocation follow its reservation. The reservation is the record the guest and staff see. The hosted demo returned 0 and 0 over 392 allocations on 2026-12-16. `docs/deploy.md` carries the query and the repair statement, and an upgrade test runs both as written there.
3. The seven test files above write through `test/stored-reservations.ts`, which moves the allocations with the reservation, or set the status through the engine. Their `alloc_active_mismatch` and `alloc_window_mismatch` entries are gone from `EXCEPTIONS`.
4. `test/database-allocations-follow.test.ts`: one case per rule that names the refused constraint, the two-transaction cases in both orders, the refusal above `READ COMMITTED`, and a fuzz of 1,500 transactions.
5. `test/database-allocations-follow-upgrade.test.ts`: the upgrade from 0068 with stored rows that break N2 and N3.
6. Gates before merge: the full suite green in CI, the property tests at nightly run counts, and `pnpm bench` on main and on the branch, run one after the other on the same quiet machine. `booking_write` p50 must stay within the run-to-run spread of main. If it does not, this record goes back to Proposed with the number.

### Measured on the implementation

2026-12-16, PostgreSQL 16.16 in a private container with default settings, Node 22, 16 cores.

- `pnpm bench`, 8 runs per side, alternating, with no other test run overlapping. `booking_write` p50, median of the runs: 15.4 ms on main (15.2 to 16.0) and 15.5 ms with the triggers (15.3 to 15.8). p95 18.2 ms on both. No answer other than 200. The write is bound by waiting on the database (about 6.7 ms of it is CPU in the API). The gate passes.
- A micro-benchmark of the writes, 6 runs per side, p50 main to branch: create 13.80 to 13.86 ms, move 14.54 to 14.62, seat 10.27 to 10.25, finish 10.16 to 10.30, cancel 10.84 to 11.11. With 16 writers on one venue: 129 to 128 creates a second and 240 to 234 status changes a second. The function took 0.06 ms a call (2,891 calls, `pg_stat_user_functions`).
- The full suite, run locally: no failure and no hook timeout. CI runs it on the pull request.
- The property tests at nightly run counts. All but pair-writers: 107 of 107 at 60 runs. Pair-writers: 24 of 24 at 10 runs, with seeds 101 and 303. With seeds 1026437467 and 202 the case `status against any writer` hangs, here and on main alike: the test draws two holds on one row and blocks on its own first one.
- The fuzz: 1,500 transactions, 840 committed, 612 refused by the rule, none left N2 or N3 broken.

### What stays in the application

- The engine keeps writing allocations correctly. The trigger refuses a mistake. It does not repair one.
- `cancelReservation` deletes the allocations. N2 does not require that, so a cancelled reservation with an inactive allocation is allowed by the trigger and still listed by the sweep (`cancelled_with_allocation`).
- A `seated` reservation holds an active table (`seated_without_active_table`) and stays a sweep check. It is a rule about whether an allocation exists, which a row trigger on that allocation does not see.
- The sweep keeps `alloc_active_mismatch` and `alloc_window_mismatch`. They catch the trigger being missing or disabled.

## Isolation level

The prototype had a gap, found when the implementation began (2026-12-16, PostgreSQL 16.16). A transaction at `REPEATABLE READ` or `SERIALIZABLE` takes its snapshot. Another, at `READ COMMITTED`, inserts an active allocation and commits, and its check passes because the reservation is still `booked`. The first then sets the status to `no_show` and commits. Its check reads the old snapshot, which has no such allocation, so both commit and N2 is broken. It gets no serialization error, because the other side only locked the reservation (`FOR SHARE`) and did not update it.

No engine path can reach it. The engine writes at `READ COMMITTED`, and every engine write that touches an allocation also updates its reservation, so a writer above that level gets `40001`. It takes two writers from outside the engine on one reservation.

Decision (owner's delegate, 2026-12-16): the function refuses the write when `transaction_isolation` is `repeatable read` or `serializable`, under the same constraint name and with a message that says why. `read uncommitted` is `read committed` in PostgreSQL and is accepted. The refusal covers every write that fires the triggers, a harmless one too. No code in the repository writes these columns above `READ COMMITTED`: the only raised level is the read-only venue export (ADR-0047). `docs/deploy.md` tells operators that raising `default_transaction_isolation` makes bookings, status changes, cancellations and moves fail.

Also considered:

- Claim the rule for `READ COMMITTED` writers only and change nothing. Rejected: the write succeeds and nothing says so.
- Option A. A composite foreign key holds at both higher levels (`40001` on a two-table model of it, not on the full schema). Its other costs stand.
- Have the allocation trigger update the reservation row, so the other writer gets a serialization error. Not tested. It adds a write to every allocation insert.

## Consequences

- A write that breaks N2 or N3 fails at commit, from any writer whose triggers fire. The error arrives on `COMMIT`, not on the statement. The engine maps it to a 500, and it should never fire from the engine's own paths.
- A write to these columns above `READ COMMITTED` fails, whether it breaks a rule or not. With `default_transaction_isolation` raised, the engine's own writes fail with a 500.
- A row stored before the migration is not read, and it can make later engine writes fail. A `booked` or `seated` reservation whose allocation has another window or venue answers 500 to seating, no-show and finishing. Cancelling works. The repair in `docs/deploy.md` comes before the upgrade.
- A later migration that updates allocations, or a reservation's status, venue or window, and then alters either table in the same run fails with `pending trigger events`, and the API does not start. Migrations run in one transaction, so it puts `SET CONSTRAINTS ALL IMMEDIATE` after such an update.
- By reading the code, no engine path waits at the check: each one that writes an allocation already holds its reservation row (`FOR UPDATE`, or the row it inserted). The pair-writers property passed with it. A writer from outside that updates an allocation without locking its reservation can deadlock with a status change or a modify, which then answers `venue_busy`.
- Each allocation insert or update, and each status or window change of a reservation, runs one indexed query at commit.
- A superuser can still bypass it with `session_replication_role = replica` or `ALTER TABLE ... DISABLE TRIGGER`. The same is true of every foreign key, which Postgres also implements as a trigger.
- Tests can no longer move a reservation by SQL and leave its allocation behind.
- Migration 0069 applies on the next start of the API. It reads no stored row.

## Alternatives considered

- A, the composite foreign key with cascade. Rejected for the reasons in Decision. It does have one advantage: it holds by construction and needs no code in the database. If B's latency gate fails, A with the reordered modify is the fallback, at the cost of the table rewrite.
- A with a writable `active` and a `CHECK` against the copied status. Does not work: the cascade changes `status` without changing `active`, and a check cannot be deferred.
- Leave N2 and N3 to the sweep and the property tests. Rejected as the end state. They cover the paths the tests drive and nothing else. They stay as the fallback if neither option passes its gates.
- Make the exclusion predicate read the reservation's status directly. Not possible: an exclusion constraint compares columns of one row of one table.
