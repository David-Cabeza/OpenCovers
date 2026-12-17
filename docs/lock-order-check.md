# The lock-order check

Every API test also checks the order in which the engine takes locks. The order is data in `apps/api/test/lock-order.ts`; `apps/api/test/lock-observer.ts` watches the pooled connections of the test process. After each statement that can lock, a second connection reads what the transaction holds (advisory locks from `pg_locks`, row locks from `pgrowlocks`). The test fails if the statement added a lock that comes earlier in the order than one already held, a stronger mode of a lock already held, or a lock the order does not know. No production code is involved.

## Switches

- `LOCK_ORDER=off` stops watching (the check's own tests in `lock-order.test.ts` are skipped).
- `LOCK_ORDER_REPORT=<file>` writes each problem as a JSON line (`file`, `test`, `problem`) and does not fail the test. Use it to list everything a change breaks.
- Cost: see the figures in the pull request that added the check; the observer makes one extra query per locking statement.

## Adding a lock to the order

A new advisory lock or a newly locked table fails the tests ("unknown lock") until it has a place.

1. Add the class to `LOCK_ORDER`. An advisory lock is `advisory:<text before the first ":" of its hashed key>`; a table is `row:<table>`. Place it where the writes that take it already take it: after everything they take earlier, before everything later. Classes in an inner list are taken in turn by one loop.
2. A row that is only ever locked under a lock on its parent row goes in `GUARDED` instead (with the parent class).
3. A table other rows reference (a foreign-key check takes FOR KEY SHARE on it) goes in `PARENTS`, with what a holder of its FOR UPDATE may still take.
4. If the order you need contradicts the existing one, fix the code, not the table. The comment above `LOCK_ORDER` and ADR-0044 say why the audit counter and the events come last.
5. A known problem that cannot close a cycle goes in `ACCEPTED` with rule, both lock classes, a stack frame and the reason. A known deadlock that is still open gets an `it.fails` reproduction in `lock-order-known.test.ts`, so that fixing it makes the test say so.

## What it does not see

A passing run says nothing about these:

- the order among rows of one table (two guests, two reservations): `property/pair-writers.test.ts` covers part of it;
- a wait that leaves no lock behind: a unique index or exclusion constraint behind a row another transaction inserted and has not committed;
- a row the transaction itself inserted (a venue it creates is dropped from what it holds, because nobody else can name it);
- what a deferred trigger locks at COMMIT (`table_allocations_follow_reservation`);
- a statement outside an explicit transaction, and the rest of a transaction after its own schema change;
- a lock first taken by a statement text that has already run four times, when no later statement is read;
- any path no test runs.

The accepted cases are listed in `ACCEPTED` with their reasons. One open deadlock is known: the guest backfill (`lib/guests.ts`, guest then reservation) against an erasure by contact, which only happens during `db:migrate` on a live database.
