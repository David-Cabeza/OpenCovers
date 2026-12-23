# Known gaps and open decisions

Facts that no test enforces, so someone has to know them. Each was checked against the code on 2026-12-22. Delete an entry in the pull request that closes it. Scoped work that anyone can pick up belongs in an issue, and the plan is in [ROADMAP.md](../ROADMAP.md).

## Open decisions

The owner decides these.

- **Note length unit.** The API counts UTF-16 code units (`lib/dietary.ts`, `lib/commentary.ts`), and `maxLength` in `openapi.yaml` counts characters. A note with emoji is refused before it reaches the documented limit.
- **Minimum Node version.** The repository says 22.9. The Hono release the API uses declares 22.12.
- **ADR-0021 and ADR-0022** still say Proposed, although what they describe is built.
- **Hono updates from Dependabot.** A `@dependabot ignore this major version` comment on pull request #741 was made against Hono 5. It is stored on GitHub, not in `.github/dependabot.yml`, and may still hold back 5.x updates. `@dependabot unignore` lifts it.

## Behavior gaps

- The events feed reads its cursor with `parseInt`, so `{venueId}:5abc` is accepted instead of answering `invalid_request` (`apps/api/src/app.ts`).
- The guest list cursor keeps milliseconds and `last_visit_at` can hold microseconds (a future visit is clamped to `now()`), so paging can skip a guest at a page boundary (`lib/guests.ts`). Found by reading, not reproduced.
- A mail that fails to send, or is in flight when the API stops, is lost: there is no outbox and nothing sends it later. Only a request with no answer, or with its key in flight, is tried again (`lib/mailer.ts`, ADR-0056).
- Nothing limits how long a whole transaction lasts: PostgreSQL 16 has no setting for it. One that keeps sending short statements keeps its locks (ADR-0056).
- The database limits travel as startup parameters (`db/client.ts`). A connection pooler between the API and PostgreSQL has to pass them on, or it refuses the connection or drops the limits. No pooler was tried.
- A create refused with `no_suitable_table` does not say whether the table was just taken or the party never fits. `reservation.availability_explain` answers that.
- A guest search travels in the address. `GET /v1/venues/{venueId}/guests?name=` and `?contact=` carry a guest's name, email or phone, so they can land in the logs of a proxy, which erasure and retention never reach. ADR-0018 keeps the blocklist's contact in a request body for this reason. The Guests screen of the staff app searches this way. The shipped Caddyfile writes no access log, but Caddy's error log holds the whole address of a request that fails, such as a `502` while the API restarts (seen on 2026-12-23 with Caddy 2.11.9). A log filter in the Caddyfile would cover this proxy; moving the search into a body needs a contract change. See [Guest searches and proxy logs](deploy.md#guest-searches-and-proxy-logs).
- The staff app has no password change or reset screen, and the API sends no reset mail. Whoever enables reset must add its path to `REVOKES_OAUTH_GRANTS` in `lib/auth.ts`.
- `/health` does not report which version or commit is running.
- `/health/retention` reads a status the API keeps in memory (`lib/retention-status.ts`). A restart clears a failure until the next pass, an hour later. An API restarted more often than hourly never runs retention and never reports it. A failure that the next pass clears can fall between two probes.
- A booking widget left open keeps last night's date bounds until a read answers `past_date`. There is no timer and no refresh on tab focus. This is accepted.

## Not covered by a test or a check

- **Night hours.** A test that depends on the venue's current day can pass all day and fail between 00:00 and 05:00 Europe/Madrid. No CI job runs the suite at those hours. Fix the clock in the test (`vi.useFakeTimers`) or use `nightOf`.
- **Test types.** `pnpm typecheck` skips the tests of `apps/api` and `apps/widget`. Including them on 2026-12-22 gave 17 errors in the widget and about 1,500 in the API, most of them untyped `res.json()`.
- **Web test timeouts.** `apps/web` keeps Vitest's 5 second default, and typing-heavy tests have timed out on a loaded machine.
- **Real devices.** Touch gestures on the Service screen and table dragging in the floor editor were tried with simulated events only. The demo's "Reset my demo" button was not tried on a phone or with a screen reader.
- **Email placement.** Demo email has landed in the Outlook junk folder. The cause is not established. Check it before mail goes to real guests.

## Traps when working on the repository

- A pull request does not have to be up to date with `main` to merge, so two green pull requests can leave `main` red. Check the `ci` run on `main` after a merge.
- A merge that changes only API or web tests still redeploys the demo.
