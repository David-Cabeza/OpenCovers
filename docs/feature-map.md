# Feature map

What a person can do with OpenCovers, one flow at a time, and how each flow is checked. A flow is what a guest, a member of staff or an agent does from start to end, in the order they do it. It is not a contract case: [conformance-status.md](contract/conformance-status.md) lists the cases and the tests that cover each, and this page groups the ones that belong to one thing a user does.

Use it when you change behavior. Find the flow your change touches, run its check, and put the output in the pull request. The tests below prove that a rule holds; the run shows what happened.

## The flows

| # | Flow | Who | Operations (HTTP / MCP) | Contract cases | Tests that cover it | Run it today |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Book a table, and repeat the request safely | Guest, agent | `GET availability`, `POST reservations`, `GET reservations/{id}` / `reservation.availability`, `reservation.create`, `reservation.get` | C1, C2, C3 | `overlap-races`, `idempotent-replay-answers`, `reservations`, `cancel-erased-and-replay` | `scripts/smoke.mjs` (availability, create, repeat with the same key, read) |
| 2 | Change a booking, then cancel it | Staff, agent | `POST reservations/{id}/modify`, `POST reservations/{id}/cancel` / `reservation.modify`, `reservation.cancel` | C4, C9 | `reservations`, `modify-email` | `scripts/smoke.mjs` (modify, cancel) |
| 3 | Put a party on the waitlist and seat it | Staff, agent | `POST waitlist`, `POST waitlist/{id}/seat` / `waitlist.add`, `waitlist.seat` | C58, C76, C77, C78 | `public-waitlist-link`, `apps/mcp/test/server.test.ts` | `scripts/verify-flow.mjs` |
| 4 | Erase a guest's personal data | Admin | `POST erasure` / `reservation.erasure` | C5, C22, C129 | `erasure-waitlist`, `guests`, `erasure-blocking`, `authorization` | `scripts/verify-flow.mjs` |
| 5 | Keep one venue's data from another | Every caller | any venue route | C10 | `key-venues`, `venue-revocation` | `scripts/verify-flow.mjs` |

All test names are files in `apps/api/test/` unless a path says otherwise. The venue switch that stops bookings (C108, `venue-accepting`) changes flows 1 and 3, so a change to it re-runs both.

## What each flow must show

1. **Book.** Availability lists a slot. A create for it returns a reservation with an id and a version. The same request with the same idempotency key returns that reservation and writes nothing more. A read returns the same booking.
2. **Change and cancel.** A modify that changes a field raises the version by one. A cancel ends the booking and frees its tables, and the version rises again.
3. **Waitlist.** An added entry appears in the list. Seating it today turns it into a booking. An entry dated for another night is refused with `invalid_transition` and writes nothing (C77).
4. **Erasure.** It needs an `admin` key and a lesser key is refused with `forbidden`. The answer carries the counts of what was erased and `blockedUntil`. Afterwards no read returns a personal value of that guest, the booking keeps its date, party size and status, and the event feed holds a tombstone with a hash (C5, C129). No tool reads a sealed value.
5. **Isolation.** A key granted to one venue that asks for another gets `venue_not_found` (404), the same answer as for an unknown id. `key-venues` checks this for reads of `tables` and `floor`. Whether a write to another venue changes nothing is not shown by the tests named here; `scripts/verify-flow.mjs` shows it, by listing the other venue before and after a refused write.

## What a user sees

The five flows above are checked over HTTP. What a person sees is walked in a real browser by the [verify-opencovers](../.claude/skills/verify-opencovers/SKILL.md) skill: the staff app, the guest widget, the public site and the MCP server over stdio. Its [mapa.json](../.claude/skills/verify-opencovers/mapa.json) says which paths of the repository are which function, and its [feature list](../.claude/skills/verify-opencovers/features/README.md) says which functions are walked and why the others are not. `pnpm test` and CI fail on a new path the map does not know.

`.claude/skills/verify-opencovers/scripts/verify.sh run` runs every walk, and `verify.sh run waitlist` one of them. Each walk writes a `recorrido.json` with the commit, the result of each step and a screenshot or the text of what was answered. The `verify-screens` workflow runs some of the walks on a pull request that touches the apps or the skill; the others run on a contributor's machine, and in the workflow only when the branch changes their file. The public site's walk is the exception: the workflow also runs it when a change touches the site or the package files it shares with the apps, and on every push to `main`.

The widget has browser tests of its own in Chromium, Firefox and WebKit ([widget-browsers.md](widget-browsers.md)).

## Not in the map yet

- Webhooks and confirmation emails. Their cases are in the conformance status.
- Flows 1 and 2 in CI. `scripts/smoke.mjs` runs them by hand, and so does `verify.sh run http-api`. Flows 3 to 5 run with `scripts/verify-flow.mjs` against a throwaway database seeded by `pnpm --filter @opencovers/api verify:seed`; the `verify-flow` workflow runs it on every pull request, and keeps the output in the job summary.

## Keeping it true

A change that adds, removes or changes what a flow does updates its row here in the same pull request, with the contract files that [CLAUDE.md](../CLAUDE.md) already requires. A flow with a "Run it today" of "Not run end to end yet" is a gap in the verification, not a flow that does not work: its tests pass in CI.
