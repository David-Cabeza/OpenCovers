# ADR-0049: Allocations follow their reservation in the database

- Status: Proposed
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

**B. Deferred constraint trigger.** One PL/pgSQL function, called by two `CONSTRAINT TRIGGER`s that are `DEFERRABLE INITIALLY DEFERRED`. One trigger runs after an insert or update on `table_allocations`. The other runs after an update of `status`, `venue_id`, `starts_at` or `ends_at` on `reservations`. At commit, the function looks for an allocation of the touched reservation that breaks N2 or N3 and raises `integrity_constraint_violation` naming `table_allocations_follow_reservation`. When an allocation fires the trigger, the function first reads its reservation `FOR SHARE`. That read waits for a concurrent status or window change of the same reservation to commit, so two transactions cannot each pass their check and commit the pair that breaks the rule. The schema, the exclusion constraint and the engine code do not change.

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

Not measured. The machine's Postgres stopped and the scratch space was cleared before these could run:

- The full suite on main under the same load. That run would show whether the upgrade and timing failures above also happen without the prototypes. They look load-bound: they are the same files in both runs, and the ones run again alone passed.
- `pnpm bench` (`booking_write`) for main, A and B, and the micro-benchmark of modify and status writes that was written for this.
- The property tests at nightly run counts (`PROPERTY_RUNS`), including pair-writers.

## Decision

Recommend B, the deferred constraint trigger, implemented in a follow-up unit. That unit is gated on the latency measurement this record lacks.

Why B over A:

- B changes no engine code and no table shape. The no-overlap constraint, the most important line in the schema, stays as it is. A rebuilds it and rewrites `table_allocations`.
- A changes when the exclusion constraint fires. The cascade from the reservation update checks the new window on the old tables, so modify had to be reordered. That is a change to the most delicate write path, found only because the move tests failed. Other orderings of this kind may exist where no test looks.
- A adds a five-column unique index on `reservations`. That makes `status` and the window key columns, so every status change maintains one more index and stops being a HOT update.
- A fixes a reservation moved by SQL quietly, by moving its allocations with it. B refuses it. Refusing a write around the engine is the stance ADR-0048 took.

### Follow-up unit (not in this change)

1. Migration `00NN_allocations_follow_reservation`: the function and the two constraint triggers as prototyped. No `NOT VALID` step exists for a trigger. It checks only the rows a transaction touches, which is what `NOT VALID` does for a check, so rows stored before it are not read.
2. Before the migration, and again before the ADR is accepted, run the offender query on the hosted demo and tell operators to run it. All zeros means no stored row breaks N2 or N3:

   ```sql
   SELECT 'n2_active' AS "rule", count(*) FROM table_allocations a JOIN reservations r ON r.id = a.reservation_id
     WHERE a.active <> (r.status IN ('booked', 'seated'))
   UNION ALL SELECT 'n3_window_venue', count(*) FROM table_allocations a JOIN reservations r ON r.id = a.reservation_id
     WHERE a.starts_at <> r.starts_at OR a.ends_at <> r.ends_at OR a.venue_id <> r.venue_id;
   ```

   A row this finds is repaired by hand, by making the allocation follow its reservation. The reservation is the record the guest and staff see.
3. Rewrite the seven test files above so their SQL moves the allocation with the reservation, or sets the status through the engine. Remove their `alloc_active_mismatch` and `alloc_window_mismatch` entries from `EXCEPTIONS`.
4. Add `test/database-allocations-follow.test.ts`: the fuzz and the two-transaction case from the prototype, plus one case per rule that names the refused constraint, as `database-checks.test.ts` does.
5. An upgrade test: migrate to the migration before, store an allocation that breaks N2, migrate, and check that the API starts and that a write to that allocation is refused.
6. Gates before merge: the full suite green in CI, the property tests at nightly run counts, and `pnpm bench` on main and on the branch, run one after the other on the same quiet machine. `booking_write` p50 must stay within the run-to-run spread of main (about 15 to 23 ms today, bound by waiting on the database). If it does not, this record goes back to Proposed with the number.

### What stays in the application

- The engine keeps writing allocations correctly. The trigger refuses a mistake. It does not repair one.
- `cancelReservation` deletes the allocations. N2 does not require that, so a cancelled reservation with an inactive allocation is allowed by the trigger and still listed by the sweep (`cancelled_with_allocation`).
- A `seated` reservation holds an active table (`seated_without_active_table`) and stays a sweep check. It is a rule about whether an allocation exists, which a row trigger on that allocation does not see.
- The sweep keeps `alloc_active_mismatch` and `alloc_window_mismatch`. They catch the trigger being missing or disabled.

## Consequences

- A write that breaks N2 or N3 fails at commit, from any writer. The error arrives on `COMMIT`, not on the statement. The engine maps it to a 500, and it should never fire from the engine's own paths.
- Each allocation insert or update, and each status or window change of a reservation, runs one indexed query at commit. Its cost is the open gate in step 6.
- A superuser can still bypass it with `session_replication_role = replica` or `ALTER TABLE ... DISABLE TRIGGER`. The same is true of every foreign key, which Postgres also implements as a trigger.
- Tests can no longer move a reservation by SQL and leave its allocation behind. Seven files change in the follow-up.
- This change is documentation only. Nothing is deployed and nothing migrates.

## Alternatives considered

- A, the composite foreign key with cascade. Rejected for the reasons in Decision. It does have one advantage: it holds by construction and needs no code in the database. If B's latency gate fails, A with the reordered modify is the fallback, at the cost of the table rewrite.
- A with a writable `active` and a `CHECK` against the copied status. Does not work: the cascade changes `status` without changing `active`, and a check cannot be deferred.
- Leave N2 and N3 to the sweep and the property tests. Rejected as the end state. They cover the paths the tests drive and nothing else. They stay as the fallback if neither option passes its gates.
- Make the exclusion predicate read the reservation's status directly. Not possible: an exclusion constraint compares columns of one row of one table.
