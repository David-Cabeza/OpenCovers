# ADR-0054: Migrate the server to Rust, piece by piece

- Status: Accepted. The tests are converted now ([amendment of 2026-12-23](#amendment-2026-12-23-the-tests-move-to-a-url)). Rust is written after commitment C1
- Date: 2026-12-22
- Deciders: David Cabeza

## Context

The server (`apps/api`) is TypeScript. We will rewrite it in Rust without losing the behavior its tests hold today.

The tests cannot run against another implementation yet. On 2026-12-22, 197 of the 198 test files in `apps/api/test` imported `src/` directly, and 44 used mocks, spies or fake timers.

## Decision

1. Commitment C1 of the [roadmap](../../ROADMAP.md) comes first. No Rust is written until C1 is met.
2. The first step is to convert the tests so they run against a URL, so the same tests judge TypeScript and Rust.
3. We migrate the server one piece at a time.
4. We delete the TypeScript of a piece only when Rust passes the tests of that piece. Until then it stays.

## Consequences

- A test that reaches into TypeScript internals has to be rewritten, or given an equivalent, before it can judge Rust.
- Two implementations share one database for a while. They must agree on lock order, idempotency and event versions. The lock-order check watches only TypeScript today.
- Authentication and OAuth rest on Better Auth. Replacing it is likely the hardest piece.
- A change to the contract may have to be made twice while a piece exists in both languages.

## Open

- How the server is split into pieces, and their order.
- ~~How a test sets up state and controls time through a URL.~~ Decided on 2026-12-23, below.

## Alternatives considered

- **Rewrite the whole server and switch at once.** Nothing is checked until the end.
- **Start now, alongside C1.** One maintainer cannot give both the attention they need.

## Amendment 2026-12-23: the tests move to a URL

The owner decided that the conversion does not wait for C1. It runs alongside it, in parts. Writing Rust still waits for C1.

### What is decided

**A contract case** lives in `apps/api/test/contract/`. It imports `vitest`, Node and `kit.ts`, never `src/`, and knows the server by its URL and public HTTP API. These are the cases the conformance kit (C6) starts from.

**State** is set up through the public API. A case signs in a staff account, creates its own venue, adds services, tables, settings and keys, and asserts on what the API answers. So a case never cleans another's rows, and no seeding route has to exist in any server. One thing cannot be made that way, the instance's first `admin` key with the `*` grant. The harness writes it to the database, and against a URL the operator passes it or the cases that need it are skipped.

**Time** is controlled from outside the server. A case writes an instant to the file named by `OPENCOVERS_TEST_CLOCK_FILE`, and the server takes it as the present until the file is emptied. For the TypeScript server, the harness loads `test/harness/server-preload.ts` into the process, which replaces `Date`. `src/` has no code for it. `.dockerignore` leaves `apps/api/test` out of the image, and `test/test-hooks.test.ts` checks both, and that the server started as the image starts it stays on the real clock. A Rust server gives the file the same meaning in a build the release image does not use. PostgreSQL's `now()` stays real, as it did under fake timers. A case that only needs its day to be ahead takes a date relative to today and needs no clock, so it runs against any server. A case that needs the clock is skipped where there is none. A server given by URL has one clock for every file, so a run with a clock file takes the files one at a time. The kit's staff session lasts a week by the server's clock: a case that moves it further signs in and sets up first, then uses keys.

**The harness** starts the server in its own process when there is no URL, on the worker's database, so `pnpm test` runs the cases as before. The state invariants, the lock-order check and the block on mail still apply to that server. `OPENCOVERS_TEST_URL=https://... pnpm --filter @opencovers/api test:contract` runs the cases against a server already running, and opens no database. `test/contract/kit.ts` lists what that server needs. A run creates accounts, venues and bookings and deletes none, so the kit refuses an address that is not this machine's unless `OPENCOVERS_TEST_ALLOW_REMOTE=1`. A URL run names at its end the cases it skipped and the variable each wanted.

**State the API cannot make** (history in the past, a transaction held open by a trigger) needs the database. While two implementations share one schema, a test may write it, but such a test is not a contract case and does not go in `contract/`.

A test moves only when every assertion has an equivalent. One that asserts something no answer carries stays where it is.

### Inventory

`node scripts/test-inventory.mjs` prints it (`--files` names each file). Before the first part, 216 of 217 test files imported `src/`, 192 prepared or read the database, 181 called code below HTTP, 73 configured the server, 47 used doubles and 26 controlled the clock. After the second part, 216 of 227 import `src/`, 189 prepare or read the database, 182 call code below HTTP, 75 configure the server, 49 use doubles and 21 control the clock. A file can have several. Counting each file once, by the hardest thing in its way, gives the order of conversion (the files left after the second part):

| Order | Files | What stops them | What converting them takes |
| --- | --- | --- | --- |
| 1 | 23 | None of the below. Most speak HTTP already and seed through the database | Seed through the API. Five make no request and stay: `contract-routes` and `caddyfile` check the app's route list against a file, `dietary-startup` reads what the process prints as it starts, `event-park` and `lock-order` test the suite's own database checks |
| 2 | 64 | Call the engine's functions | Call the route instead. What no route shows stays |
| 3 | 4 | Need the clock | `setClock`. These four are what the second part left, and they stay (below) |
| 4 | 44 | Need a configured server | The harness starts the server with the file's environment (not built yet) |
| 5 | 43 | Use a double of an outside service or of a module | A stand-in the server reaches over the network (not designed yet) |
| — | 23 | Unit and static tests, no app | Nothing to run against a URL. Rust needs its own before the TypeScript goes |
| — | 16 | Test the schema or a migration | The same |

The first part took the double-booking races and the reservation and availability tests, ahead of this order, because a wrong answer there costs the most.

The second part took the files that needed the clock. A file of the same name in `contract/` now holds what the API can make and show, and the rest stayed:

| File in `apps/api/test` | Stays, because no route makes or shows it |
| --- | --- |
| `booking-policy` | A write past the database's bounds. A booking for a day gone by (see Left open) |
| `cancel-erased-and-replay` | Tombstones, stored idempotency keys, the replay flag, erasing one booking |
| `clock-change` | The calculation of an instant, with no server |
| `night-reads` | Pacing at one-minute slots (the API takes 5 and up), an attendance marked at a chosen instant, a deleted event |
| `service-config-bounds` | The time helpers, the database checks, bad values already stored |
| `service-night` | The calculation of a night, with no server |
| `turn-times-party-limits` | A create with a duration of its own, which no route takes |

`service-weekdays` moved whole. Where a test booked a time off the slot grid (04:59), the case walks the guest in, since a walk-in is the one write that takes it.

### Left open

- The kit signs in through `/api/auth`, which the contract leaves out. For C6, either those two routes enter the contract or the kit takes a session it is given.
- Where the kit is published, and under which licence. The cases are under `apps/api`, so they have its licence today ([LICENSING.md](../../LICENSING.md)).
- The other race files (`overlap-races`, `overbooking-races`, the property tests) hold writers with database triggers. They are converted with the first tests that need the database.
- Whether a booking may be made for a day gone by. The server takes one from staff today. The test of that stays outside `contract/`.
