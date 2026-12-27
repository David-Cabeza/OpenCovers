# Known gaps and open decisions

Facts that no test enforces, so someone has to know them. Each was checked against the code on 2026-12-22. Delete an entry in the pull request that closes it. Scoped work that anyone can pick up belongs in an issue, and the plan is in [ROADMAP.md](../ROADMAP.md).

## Open decisions

The owner decides these.

- **Text length unit.** The API counts UTF-16 code units (`lib/dietary.ts`, `lib/commentary.ts`, `text` in `lib/body.ts`), and `maxLength` in `openapi.yaml` counts characters. A note or a table name with emoji is refused before it reaches the documented limit. In the staff app only the name and zone of a table and the name of a service say that an emoji counts as two or more, and only when the text has one that does. The note boxes show the count and the limit and do not explain it.
- **Minimum Node version.** The repository says 22.9. The Hono release the API uses declares 22.12.
- **ADR-0021 and ADR-0022** still say Proposed, although what they describe is built.
- **Hono updates from Dependabot.** A `@dependabot ignore this major version` comment on pull request #741 was made against Hono 5. It is stored on GitHub, not in `.github/dependabot.yml`, and may still hold back 5.x updates. `@dependabot unignore` lifts it.

## Behavior gaps

- The guest list cursor keeps milliseconds and `last_visit_at` can hold microseconds (a future visit is clamped to `now()`), so paging can skip a guest at a page boundary (`lib/guests.ts`). Found by reading, not reproduced.
- A mail that fails to send, is still in flight 20 seconds after the API was told to stop, or is in flight when the process is killed, is lost: nothing sends it later. Only a request with no answer, or with its key in flight, is tried again (`lib/mailer.ts`, ADR-0056). [ADR-0060](adr/0060-a-mail-that-fails-is-sent-later.md) decides the fix. Its table, `email_outbox`, is built, and nothing writes to it yet.
- Nothing limits how long a whole transaction lasts: PostgreSQL 16 has no setting for it. One that keeps sending short statements keeps its locks (ADR-0056).
- The database limits travel as startup parameters (`db/client.ts`). A connection pooler between the API and PostgreSQL has to pass them on, or it refuses the connection or drops the limits. No pooler was tried.
- A request still running 20 seconds after the API was told to stop gets no answer, and a `COMMIT` it had sent stands. Its idempotency key replays the answer (ADR-0057).
- Every update refuses new connections for a moment while Caddy restarts (ADR-0057).
- The first update to the release with the graceful shutdown is not protected. It runs the old `update.sh` against the old API, which ignores the stop signal and is killed after 10 seconds: requests fail for some seconds, and a booking can be saved without its answer. Do it outside service hours.
- A create refused with `no_suitable_table` does not say whether the table was just taken or the party never fits. `reservation.availability_explain` answers that, except for a party that only two zones together seat: when `overbookingCeiling` has no room for it, it reads `no_suitable_table` at every time the venue would otherwise take, with free seats enough for the party (C127).
- The public waitlist lets a guest join with a party that only two zones together seat, because the date reads `full` for it (C69). **Seat** on that entry then fails with `no_suitable_table`, even in an empty venue, and nothing on the entry says why. Staff make a new reservation for the party, choose its tables by hand, seat it and take the entry off the list; the walk-in window of the staff app takes one table only. Lowering the online maximum party avoids it (C127).
- A `zone` in a request, and in `publicZones`, is compared exactly with the zone of each table, spaces included. Only the choice of tables without a `zone` reads `Terraza` and `Terraza ` as one zone (C127).
- A guest search travels in the address. `GET /v1/venues/{venueId}/guests?name=` and `?contact=` carry a guest's name, email or phone, so a proxy other than the shipped Caddy can keep them in its logs, which erasure and retention never reach. That includes `cloudflared` in the tunnel stack. The shipped Caddyfile removes the query and the request headers from what Caddy logs, but not from a log you give its own `output` or `format`. ADR-0018 keeps the blocklist's contact in a request body for this reason, and moving the search into a body needs a contract change. See [Guest searches and proxy logs](deploy.md#guest-searches-and-proxy-logs).
- Three writes of the staff app can repeat if their answer is lost and the person tries again: a new venue and an invitation, whose routes take no `Idempotency-Key`, and a floor plan element, where a second press may mean a second element. The app reads the list again and says it could not confirm the save.
- A staff write whose answer was lost lives only in the message on the screen. Reloading the page, closing its tab, dismissing the message or signing out loses its `Idempotency-Key`, and the same details typed after that make another booking. The message stops offering to send it again when this tab knows of another that may be the same party; it does not know what another tab or tablet booked, nor a party seated from the waitlist whose answer was lost too, so its text asks to look in the agenda before pressing. A request still on its way when the account leaves can be saved later, and nobody is told. The app puts no time limit on a write: after 5 seconds it says it does not know yet, and keeps waiting.
- The event feed cannot be read from now on: without a cursor it starts at the oldest event kept. The staff app reads it whole once per browser and venue, then keeps its cursor in the browser (`apps/web/src/lib/event-feed.ts`). 84,000 events took 85 reads and 11.8 MB.
- After a restore from a backup, a browser's stored cursor can be ahead of the venue's events, and the feed answers an empty page, not an error. Until the numbers pass it, that browser sees other devices' bookings with the 30 second refresh only.
- The staff app has no password change or reset screen, and the API sends no reset mail. Whoever enables reset must add its path to `REVOKES_OAUTH_GRANTS` in `lib/auth.ts`.
- `/health` does not report which version or commit is running.
- `/health/retention` reads a status the API keeps in memory (`lib/retention-status.ts`). A restart clears a failure until the next pass, an hour later. An API restarted more often than hourly never runs retention and never reports it. A failure that the next pass clears can fall between two probes.
- A booking widget left open keeps last night's date bounds until a read answers `past_date`. There is no timer and no refresh on tab focus. This is accepted.
- In the floor plan editor, a table or an element whose move cannot be saved because the server fails stays drawn at the new place until the plan is opened again. A message says that it failed.
- In the staff app, a click made up to about 140 ms after a list (venue, zone, consent) closes is lost: Radix keeps the page from taking clicks until the closing animation ends. The menus do not have this.
- The dialog that removes a table or a service counts the bookings of the next 1,000 nights, the furthest horizon a venue can set, and says so. A venue with no horizon can hold later ones. If one does, an API read that counts by table or service, with no date limit, would close it.

- Changing `dayChangeTime` with people seated frees the tables of the night it ends, or brings back until the new hour a party of the night before that nobody marked (C159, [ADR-0033](adr/0033-key-venue-discovery.md), amendment of 2026-12-26). Change it with the room empty.
- On the night the clocks change, the Agenda and the API can disagree for up to an hour about whether a booking of the next night can be seated yet (C159). The Agenda subtracts wall-clock times and the API counts real minutes, so in March the button can be missing when the API would take it, and in October it can show when the API answers `not_today`. It needs a venue whose day changes at about 02:00 or 03:00 and that is open then.

## Not covered by a test or a check

- **Night hours.** A test that depends on the venue's current day can pass all day and fail between 00:00 and 05:00 Europe/Madrid. No CI job runs the suite at those hours. Fix the clock in the test (`vi.useFakeTimers`) or use `nightOf`. One that adds days to the present as 24 hours each can also fail from 23:00 to 01:00, when the clock changes in between: take the date first and move that (`addDays`, or `daysAhead` in `test/contract/kit.ts`).
- **Test types.** `pnpm typecheck` skips the tests of `apps/api` and `apps/widget`. Including them on 2026-12-22 gave 17 errors in the widget and about 1,500 in the API, most of them untyped `res.json()`.
- **Web test timeouts.** `apps/web` keeps Vitest's 5 second default, and typing-heavy tests have timed out on a loaded machine.
- **Dates written in a test.** A date that is ahead today is past one day, and the test then fails with nothing broken. On 2026-12-26 the 114 test files of `apps/api` that write a date from 2026 to 2028 or use the contract kit ran with Node and PostgreSQL one year ahead. Two failed and take their date from `saturdayAhead` (`test/dates.ts`) now. The rest of `apps/api`, the exhaustive tests, and `apps/web`, `apps/widget` and `apps/mcp` were not run that way, and no CI job does it. Dates of 2029 and later are still written in some tests, and that run cannot see them expire. A test that still passes but no longer checks anything once its date is past does not show in that run.
- **Two test runs on one PostgreSQL server.** `event-park.test.ts` and `shutdown.test.ts` wait for a lock in `pg_locks` without filtering by database, so another run on the same server can end their wait too soon. `pnpm test` takes turns on one machine, which hides it.
- **Real devices.** Touch gestures on the Service screen and table dragging in the floor editor were tried with simulated events only. The demo's "Reset my demo" button was not tried on a phone or with a screen reader.
- **Email placement.** Demo email has landed in the Outlook junk folder. The cause is not established. Check it before mail goes to real guests.

## Traps when working on the repository

- A pull request does not have to be up to date with `main` to merge, so two green pull requests can leave `main` red. Check the `ci` run on `main` after a merge.
- A merge that changes only API or web tests still redeploys the demo.
- A merge redeploys the demo and does not publish the site. The owner accepts that the demo can be ahead of the privacy page, except when what the demo collects or stores changes: that pull request waits until the page that explains it is published ([ADR-0061](adr/0061-the-owner-publishes-the-site.md#the-demo)). No check enforces it.
- The approval that publishes the site does not stop an agent that uses the owner's account on purpose ([what the approval stops](deploy.md#what-the-approval-stops)).
