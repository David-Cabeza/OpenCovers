# Deployment

OpenCovers does not depend on a hosting vendor. The engine needs PostgreSQL and a Node.js process. Whoever forks it for a venue chooses where the database and the processes live.

## What you run

| Part | What it is | Needs |
| --- | --- | --- |
| API (`apps/api`) | Node.js process (Hono) | PostgreSQL 16 or newer, Node.js 22.12 or newer |
| Staff app (`apps/web`) | Static Vite build | Any static host or web server |
| Booking widget (`apps/widget`) | Vite build that the API serves at `/w/{bookingKey}` | A second host name with HTTPS (`WIDGET_ADDRESS`) |
| MCP server (`apps/mcp`) | stdio process that talks to the API over HTTPS | Node.js 22.9 or newer, an API key |
| Site (`apps/site`) | Static Vite build | Any static host. The project's own copy is on GitHub Pages at opencovers.dev. |

## Database

Any PostgreSQL 16+ works: self-hosted, a container, or a managed service. The no-double-booking rule is a GiST exclusion constraint, so the database must be a real PostgreSQL. Set `DATABASE_URL` and run the migrations:

```sh
pnpm db:migrate
```

To upgrade an instance that is already running without Docker, you must stop the API first, run this, and start the new one (why: [0071](#upgrading-past-migration-0071-stop-the-api-first), [0072](#upgrading-past-migration-0072-stop-the-api-first)). The Docker Compose paths stop the old API before the new one migrates.

`compose.yaml` starts a local PostgreSQL for development.

## Quick start with Docker Compose

`compose.prod.yaml` runs the whole engine on any machine with Docker. It starts PostgreSQL, the API, and Caddy, which serves the staff app and forwards `/api/*` and `/v1/*` to the API. The staff app and the API share one origin. The guest booking widget has a second one, see [Booking widget](#booking-widget).

```sh
cp .env.prod.example .env.prod
openssl rand -base64 32   # paste into BETTER_AUTH_SECRET
openssl rand -base64 32   # another value, paste into BLOCKLIST_KEY
docker compose -f compose.prod.yaml --env-file .env.prod up -d --build
```

Set `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET` and `BLOCKLIST_KEY` in `.env.prod`. The stack refuses to start without them. Set `BLOCKING_PUBLIC_KEY` too, as [Blocking key](#blocking-key) says, or `BLOCKING=off`: the API refuses to start without one of them. Use only letters and digits in the database password, because it goes inside the database URL. Open `http://localhost` and sign up. The first account is the owner. See [Sign-up control](#sign-up-control).

To serve a real domain, set `SITE_ADDRESS=app.example.com` and `PUBLIC_URL=https://app.example.com`. Caddy then gets a certificate on its own. Ports 80 and 443 must reach the machine. Use `HTTP_PORT` and `HTTPS_PORT` to publish other ports. Where those ports are taken or closed, and the data is invented, see [Behind a Cloudflare Tunnel](#behind-a-cloudflare-tunnel).

The API image applies migrations on boot. PostgreSQL is not published to the host.

A new venue takes no booking from an API key or from the widget until an admin turns on **Accepting reservations** in Settings, which needs a notice address. Staff can book either way. Upgrading an instance from a version in which that setting blocked nothing turns it on for every venue that exists, so nothing that books today stops ([ADR-0035](adr/0035-a-venue-that-does-not-accept-bookings.md)). Turn it off again for a venue that should not take bookings.

The API image installs production dependencies only (`pnpm install --prod`), so the test runner, the bundler, `drizzle-kit` and `typescript` are not in it. The image still runs the API from source with `tsx`, which is why `tsx` is a production dependency of `apps/api`. We chose that over compiling the API to JavaScript because it is a smaller change and the one remaining `esbuild` is `tsx`'s own. Compiling would also drop `tsx` and `esbuild`, at the cost of a build stage and a compiled migrate script. `.pnpmfile.cjs` removes `drizzle-kit` and `vitest` from `better-auth`'s optional peer dependencies, because pnpm otherwise links them into the image through `better-auth`.

Before you serve real guests, read the [hardening guide](hardening.md). It covers secrets, backups (`scripts/backup.sh`, encrypted, every hour, with `scripts/restore.sh`, and a weekly restore drill with `scripts/drill.sh`; the targets are at most 1 hour of data lost and a restore within 30 minutes), key rotation, updates and the known gaps. For one instance on an Ubuntu 24.04 server, [instalar.md](instalar.md) (in Spanish) goes through it one step at a time, or with one command.

To use an external PostgreSQL instead, remove the `db` service and its `depends_on` entry, and set `DATABASE_URL` on the `api` service to your connection string.

Without Docker, build the staff app with `pnpm --filter @opencovers/web build`, serve `apps/web/dist` from any static host, and forward `/api/*` and `/v1/*` to the API. Add the staff app's origin to `TRUSTED_ORIGINS`. For the widget, build it with `pnpm --filter @opencovers/widget build` where the API runs, and follow [Booking widget](#booking-widget).

## Updating a pinned instance

An instance runs a release, not a branch. Keep its checkout at a release tag (`vX.Y.Z`, detached) and move it with one script, `scripts/update.sh`. It takes an encrypted backup first and does not go on without one. An instance that `scripts/instalar.sh` installed ([ADR-0059](adr/0059-one-command-installs-and-updates-an-instance.md)) runs a release too, or, if it was installed before the command took releases, a commit of `main` until a release contains it. The same command updates it to the latest published one.

```sh
scripts/update.sh -f compose.prod.yaml -e .env.prod -r /etc/opencovers/backup-recipients.txt -d /var/backups/opencovers vX.Y.Z
```

**From 0.3.4 or earlier, run two queries first:** the one for [migration 0069](#upgrading-past-migration-0069-allocations-follow-their-reservation) and the list of rows for [migration 0070](#upgrading-past-migration-0070-the-stored-rows-are-checked). A booking in that list can stop the new version from starting.

Do not press Ctrl-C or close the terminal during the update. If it was cut, do not go back and do not restore the backup, even if the screen says so: you would lose the bookings made since. Wait one minute and run the same command again. If it ends in an error, wait one minute and run it once more. If it says `service "db" is not running`, start the database with `docker compose -f compose.prod.yaml --env-file .env.prod up -d db` and run the same command again. If that ends in an error, wait one minute and run it once more. It is done when it says `updated:`. If it still does not, stop and ask for help. If it was cut and it keeps answering `the working tree has uncommitted changes`, running it again does not fix it. Do not commit, delete or undo anything by hand, even if the screen says so: [ask for help](https://github.com/David-Cabeza/OpenCovers/issues) with the “Bug” form, which needs a GitHub account. That page is public: leave out guest data, passwords and the address of your server.

To see why it fails, read its error and the log of the API. From 0.3.4 or earlier, see [If the upgrade has already failed](#if-the-upgrade-has-already-failed).

Do not run two updates at the same time: `update.sh` does not prevent it. If it happens, one can fail and say to go back. Do not go back: let the other one finish. If that one fails too, run the command again, alone.

`-f` can be left out when `COMPOSE_FILE` is set. Use `compose.tunnel.yaml` and `.env.tunnel` for a tunnel instance ([ADR-0034](adr/0034-own-instance-behind-a-tunnel.md)), and `compose.demo.yaml` for the demo. `-r` and `-d` are the recipients file and the target directory of [`scripts/backup.sh`](hardening.md#backups); the backup variables (`BACKUP_REMOTE` and the others) apply. The script does this, in this order, and stops at the first failure:

1. Refuses a working tree with uncommitted changes, a ref that is not `vX.Y.Z`, and a tag that does not exist after `git fetch --tags`.
2. Runs `scripts/backup.sh`, then checks that it wrote a new, non-empty file with an `age` header. A failed backup, or none, ends the update before anything changes. There is no flag and no variable that skips this step.
3. Checks out the tag (detached), then runs `docker compose build`, `up -d --no-build --wait api` and `up -d --no-build`, so the API is up again, migrations included, before Caddy is restarted. The API image applies the migrations when it starts.
4. Waits for the API's `/health/ready` to answer ok inside the `api` container, which means the database is reached and the migrations are applied (30 tries, 2 seconds apart; `UPDATE_HEALTH_TRIES` and `UPDATE_HEALTH_INTERVAL` change that). If it never does, the script exits non-zero. A release from before that route answers `404` there, and its `/health` is asked instead.

It prints the previous ref, the new ref, the backup file and the rollback steps, on success and on a failure after the checkout.

**What a client sees.** The API is restarted, not replaced side by side. The old one finishes its requests, mail and webhooks first (at most 20 seconds), and Caddy holds what arrives meanwhile and sends it once the new one listens, so a request waits some seconds instead of failing ([ADR-0057](adr/0057-readiness-and-graceful-shutdown.md)). A request that never reached the API is sent again, and so is a booking, or another keyed write on a route that answers a repeat without writing again, whose connection was cut. Any other write that was cut answers `502` and is not sent again. If you serve guests, set `PUBLIC_CHALLENGE_SECRET` in the env file: without it the new API refuses the booking forms the old one served, so a guest who sends one during the restart gets an error. The update then restarts Caddy, and for a second or two new connections are refused. With Docker's containerd image store this happens on every update, since each build gives the `web` image a new id. Update by hand in the same three commands: one `up -d --build` for everything stops Caddy before the new API starts, and Docker kills it with the requests it holds. The first update to a release with this behavior does not have it yet: it runs the old script, and the old API ignores the stop signal until Docker kills it after 10 seconds. In three runs under load, requests failed for about 5 seconds and one booking each time was saved without its answer. Do it outside service hours.

**The running version.** The API does not report the engine release: `/health` answers `{"ok":true,"service":"opencovers"}`, and `contractVersion` in a venue's config is the contract version, not the release. Read the release from the checkout, `git -C /path/to/opencovers describe --tags`. The script prints it before and after. An endpoint that reports the release is a follow-up, not part of this script.

**Rollback of the code.** Run `scripts/update.sh ... <previous tag>`. It takes a new backup first, like any update. Migrations are forward-only: the repository has no down migrations. If the new release applied a migration, the previous code may not run on the new schema, and a health check that passes does not prove it does. Then:

1. Do not force the old code onto the new schema. Restore the pre-update backup, which the script printed, into a NEW database with `scripts/restore.sh` (the default target is `opencovers_restore`, never the live database) and check it as [the restore drill](hardening.md#restore) says.
2. Look which `restore.sh` the server has now, as [that section](hardening.md#restore) says: going back brings the one of the previous release, which may be an old one that deletes the live database first and leaves the access of the copy open. Then put the backup in the place of the live one with `-L`, as the same section describes, and replay the erasures made since the backup. Everybody signs in again with a new link, which the script prints: [Access after a restore](hardening.md#access-after-a-restore).

The script never restores by itself and never deletes a database, a volume or a backup.

**Order for several instances.** Update the demo first, then your own instance, then each customer's instance, one at a time, and look at each before the next. Nothing automates that order yet.

**Which release to pin to.** The latest engine release in the [changelog](../CHANGELOG.md), the only release that gets security fixes ([SECURITY.md](../SECURITY.md)). If your checkout follows `main`, stay on `main`: its database can be newer than the release. These pages describe `main`, and your release may differ. Take the version to move to from the changelog and the advisories on `main`, never from an older copy of these pages. `v0.3.4` has no `scripts/drill.sh` and no install scripts, so both paths of [instalar.md](instalar.md), step by step and one command, need a later release. For the one command it has to hold `scripts/instalar.sh` and have a successful `test` check.

### Upgrading past migration 0069: allocations follow their reservation

From migration 0069 the database refuses a table allocation that does not follow its reservation: active exactly while the reservation is `booked` or `seated`, with its venue and window ([ADR-0049](adr/0049-allocations-follow-their-reservation-in-the-database.md)). The migration does not read rows already stored, so the API starts either way. A row that already disagrees fails later. While a `booked` or `seated` reservation has an allocation with another window or venue, seating it, marking it a no-show or finishing it answers `500`. Cancelling it still works.

**Before you upgrade, run this query** (`oc exec db psql -U opencovers opencovers`, with `oc` as in the [hardening guide](hardening.md)). `0` on both lines means there is nothing to repair:

```sql
SELECT 'n2_active' AS "rule", count(*) FROM table_allocations a JOIN reservations r ON r.id = a.reservation_id
  WHERE a.active <> (r.status IN ('booked', 'seated'))
UNION ALL SELECT 'n3_window_venue', count(*) FROM table_allocations a JOIN reservations r ON r.id = a.reservation_id
  WHERE a.starts_at <> r.starts_at OR a.ends_at <> r.ends_at OR a.venue_id <> r.venue_id;
```

If a count is above `0`, first repair the bookings that the [list of rows of migration 0070](#upgrading-past-migration-0070-the-stored-rows-are-checked) names. Then make those allocations follow their reservation, which is the record the guest and staff see, and run the query again:

```sql
UPDATE table_allocations a
  SET active = r.status IN ('booked', 'seated'), venue_id = r.venue_id, starts_at = r.starts_at, ends_at = r.ends_at
  FROM reservations r
  WHERE r.id = a.reservation_id
    AND (a.active <> (r.status IN ('booked', 'seated')) OR a.venue_id <> r.venue_id
      OR a.starts_at <> r.starts_at OR a.ends_at <> r.ends_at);
```

If it fails with `table_allocations_no_overlap`, nothing changed: a corrected allocation would hold a table that another booking holds. Move or cancel one of the two bookings in the staff app, then run it again.

**Keep the database at `read committed`,** PostgreSQL's default. If `default_transaction_isolation` is raised to `repeatable read` or `serializable`, on the server, the database or the role, the check cannot see what other transactions committed, so it refuses the write. New bookings, walk-ins, status changes, cancellations, moves and party changes then answer `500`. SQL of your own that writes these columns must run at `read committed` too, and must change the reservation and its allocations in one transaction.

### Upgrading past migration 0070: the stored rows are checked

Migration 0068 made the database refuse some states on every new write: a reservation or waitlist status that does not exist, a role that does not exist, a party of 0, a table of 0 seats, a reservation that ends when it starts, a late notice on a reservation that is not `booked`, and a `seated` waitlist entry with no reservation. Migration 0070 checks the rows stored before that ([ADR-0048](adr/0048-the-database-refuses-state-that-only-code-enforced.md)). It never changes a row. A check that a stored row breaks stays unvalidated (`NOT VALID`); the others are validated.

**A stored booking can still stop the upgrade.** The same start writes old bookings again: migration 0072 fills a column in them, and the API then links the ones that have a contact and no guest record. The database refuses to write a booking that breaks a `reservations_*` check. If that booking has a contact, the new API can fail to start. `scripts/update.sh` ends with an error and does not go back by itself, so a server that you update in place takes no bookings until somebody [acts](#if-the-upgrade-has-already-failed).

**Before you upgrade, run the second query below, the list of rows** (`oc exec db psql -U opencovers opencovers`, with `oc` as in the [hardening guide](hardening.md)). Do it while the release you have, 0.3.4 or earlier, is still running:

- **A line that starts with `reservations_`: do not upgrade yet.** Repair that booking first.
- **Any other line does not stop the upgrade.** Nothing in it writes those rows again: tables, waitlist entries, team roles and keys. Repair them before it or after it.

If the [query for migration 0069](#upgrading-past-migration-0069-allocations-follow-their-reservation) finds something too, repair the bookings of this list first, then run that query again: its repair copies the status and the window of the booking, wrong ones included.

**Which checks are not validated.** This query is for after the upgrade. Before it, an empty answer says nothing about your bookings. After it, no row means every check is validated:

```sql
SELECT conrelid::regclass AS "table", conname AS "check" FROM pg_constraint
WHERE contype = 'c' AND NOT convalidated ORDER BY 1, 2;
```

`services_open_start` and `services_open_end` are older: fix or delete that service (`POST` or `DELETE /v1/venues/VENUE_ID/services`) and validate them the same way.

**Which stored rows break a check.** This is the query to run before you upgrade. It changes nothing. No row means there is nothing to repair:

```sql
SELECT 'reservations_status' AS "check", id AS "row" FROM reservations WHERE status NOT IN ('booked', 'seated', 'attended', 'no_show', 'cancelled')
UNION ALL SELECT 'reservations_party_size', id FROM reservations WHERE party_size < 1
UNION ALL SELECT 'reservations_window', id FROM reservations WHERE NOT (starts_at < ends_at)
UNION ALL SELECT 'reservations_late_only_booked', id FROM reservations WHERE late_minutes IS NOT NULL AND status <> 'booked'
UNION ALL SELECT 'tables_seats', venue_id || ' / ' || id FROM tables WHERE seats < 1
UNION ALL SELECT 'waitlist_status', id FROM waitlist WHERE status NOT IN ('waiting', 'seated', 'cancelled')
UNION ALL SELECT 'waitlist_party_size', id FROM waitlist WHERE party_size < 1
UNION ALL SELECT 'waitlist_seated_reservation', id FROM waitlist WHERE status = 'seated' AND reservation_id IS NULL
UNION ALL SELECT 'venue_memberships_role', user_id || ' / ' || venue_id FROM venue_memberships WHERE role NOT IN ('read', 'write', 'admin')
UNION ALL SELECT 'api_keys_role', hash FROM api_keys WHERE role NOT IN ('read', 'write', 'admin');
```

**From 0.1.0, run this query instead.** The one above stops with `column "late_minutes" does not exist`, because 0.1.0 has no late notices. This one has the other three checks on bookings. It changes nothing. No row means there is no booking to repair:

```postgresql
SELECT 'reservations_status' AS "check", id AS "row" FROM reservations WHERE status NOT IN ('booked', 'seated', 'attended', 'no_show', 'cancelled')
UNION ALL SELECT 'reservations_party_size', id FROM reservations WHERE party_size < 1
UNION ALL SELECT 'reservations_window', id FROM reservations WHERE NOT (starts_at < ends_at);
```

0.1.0 accepts a party of 0 or less, so run it even if you never changed the database by hand. Repair each booking it names, as explained below. For a party, write the real number of people:

```postgresql
UPDATE reservations SET party_size = 2 WHERE id = 'RESERVATION_ID';
```

That booking can be without a table: give it one after the upgrade. Run this query again. When it gives no row, upgrade. If an upgrade from 0.1.0 has already failed and the query above gives the same error, this one finds the booking. After the upgrade, run the query above: it also lists tables, waitlist entries, team roles and keys, which do not stop the upgrade.

**Repair each row.** Only you know what the right value is. [One more query](#see-a-booking-of-the-list) shows the times, the party and the table of a booking, also with the API stopped. Run it before the repair for migration 0069, which copies the booking's times over the table's. One `UPDATE` must fix every bad value of its row, because the database refuses an update that leaves one in place. SQL of your own writes no event and does not raise the reservation's version. The same statements work before the upgrade and after it.

| Check | Set |
| --- | --- |
| `reservations_status`, `waitlist_status` | the `status` the row should have |
| `reservations_party_size`, `waitlist_party_size` | the real `party_size`, 1 or more |
| `reservations_window` | `starts_at` and `ends_at`, the start before the end |
| `reservations_late_only_booked` | `late_minutes`, `late_reported_at` and `late_acknowledged_at` to `NULL` |
| `tables_seats` | the table's real `seats`, 1 or more |
| `waitlist_seated_reservation` | the `reservation_id` of the booking it was seated as, or `status = 'cancelled'` |
| `venue_memberships_role`, `api_keys_role` | `role` to `read`, `write` or `admin`. An unknown role could write, so pick `read` unless you know it needs more |

If a booking with a status that does not exist was cancelled, set `booked` and cancel it in the staff app after the upgrade, which can send the guest an email.

A change to a reservation's status or window must change its table allocations in the same transaction (see the [note for migration 0069](#upgrading-past-migration-0069-allocations-follow-their-reservation)). For example, for a bad status:

```sql
BEGIN;
UPDATE reservations SET status = 'attended' WHERE id = 'RESERVATION_ID';
UPDATE table_allocations a
  SET active = r.status IN ('booked', 'seated'), venue_id = r.venue_id, starts_at = r.starts_at, ends_at = r.ends_at
  FROM reservations r
  WHERE r.id = a.reservation_id AND r.id = 'RESERVATION_ID';
COMMIT;
```

For a bad window, keep the block and change its first `UPDATE` to `UPDATE reservations SET starts_at = 'START', ends_at = 'END' WHERE id = 'RESERVATION_ID';`, with each time written with its offset, such as `2027-01-03 21:00+01`.

Run the list of rows again. When no line starts with `reservations_`, upgrade.

**After the upgrade, validate** each check that the query of checks not validated lists, with its line from below. Before the upgrade these lines fail, because the checks do not exist yet. If you repaired every row before, the upgrade validates them all and there is nothing to do here. A line fails with `is violated by some row` while a row is left. It reads the table without blocking bookings.

```sql
ALTER TABLE reservations VALIDATE CONSTRAINT reservations_status;
ALTER TABLE reservations VALIDATE CONSTRAINT reservations_party_size;
ALTER TABLE reservations VALIDATE CONSTRAINT reservations_window;
ALTER TABLE reservations VALIDATE CONSTRAINT reservations_late_only_booked;
ALTER TABLE tables VALIDATE CONSTRAINT tables_seats;
ALTER TABLE waitlist VALIDATE CONSTRAINT waitlist_status;
ALTER TABLE waitlist VALIDATE CONSTRAINT waitlist_party_size;
ALTER TABLE waitlist VALIDATE CONSTRAINT waitlist_seated_reservation;
ALTER TABLE venue_memberships VALIDATE CONSTRAINT venue_memberships_role;
ALTER TABLE api_keys VALIDATE CONSTRAINT api_keys_role;
```

#### See a booking of the list

`table_from` and `table_to` are the times its table is held for, often the right ones. The times are shown with their offset:

```sql
SELECT r.starts_at, r.ends_at, v.timezone, r.party_size, r.status, a.table_id, a.starts_at AS table_from, a.ends_at AS table_to
FROM reservations r JOIN venues v ON v.id = r.venue_id LEFT JOIN table_allocations a ON a.reservation_id = r.id
WHERE r.id = 'RESERVATION_ID';
```

#### If the upgrade has already failed

`scripts/update.sh` says that the API did not answer, or that it did not become healthy, and does not name the row or the check. Before you go back to the previous release:

1. See which check stopped it. Write the folder of your instance in place of `/path/to/opencovers`, and the compose file and env file that you gave `update.sh`:

   ```sh
   cd /path/to/opencovers && docker compose -f compose.prod.yaml --env-file .env.prod logs api 2>&1 | grep -E 'migrations applied|violates check constraint' || echo 'NOTHING FOUND'
   ```

   Go on only if a line says `violates check constraint`. `NOTHING FOUND` is not an answer: the command did not read the log, or the upgrade stopped for another reason. Check the folder, and that your user can run `docker`. If the log has no such line, the cause is another one and these steps do not fix it: read the whole log. Before you send the log to anybody, take out the guest data.

2. Run the list of rows above and repair each booking it names, with `oc` as in the [hardening guide](hardening.md). The database is running although the API is not.
3. Wait about a minute. Docker keeps trying to start the API, and it finishes the upgrade once the bookings are repaired. Then run `oc up -d --no-build`, and check with `oc ps` that `db`, `api` and `web` are there and healthy.
4. If step 1 showed `migrations applied`, the check was left unvalidated. Run the query of checks not validated, and then the `VALIDATE` line of each check it lists.

You can also go back before you repair the bookings, also if the update was cut, with the two commands that `update.sh` printed the first time. For this failure you do not need the backup that its screen mentions. What happens depends on step 1:

- **It did not show `migrations applied`.** A booking with a guest record stopped a migration, and none was applied. The previous release starts and takes bookings on the database as it is.
- **It showed `migrations applied`.** Only bookings with no guest record are in the way. The migrations stay, and the previous release does not start either: it stops at the same check. Repair the bookings, and it starts. After you upgrade again, repeat the erasures made in between ([Going back](#upgrading-past-migration-0072-stop-the-api-first)).

To upgrade again, run the query for migration 0069 and the list of rows, and then the same `update.sh` command. If it says `wrote no new file`, another backup was made in the same minute and nothing changed: wait a minute and run it again.

### Upgrading past migration 0071: stop the API first

Stop the API before you apply the migration. This is not optional. Migration 0071 builds five indexes, and writes to those tables wait until it commits. `scripts/update.sh` and the Docker Compose commands in this guide already stop the old API before the new one migrates. Without Docker, stop it yourself.

If the API keeps running:

- The whole migration can be cancelled by a deadlock (`pnpm db:migrate` exits with `deadlock detected`). Nothing is left half done. Stop the API and run it again.
- A guest merge or an erasure can be the one cancelled instead. Nothing of it is written, so run it again.
- A booking, or a change to one, that waits more than 5 seconds fails with `venue_busy`.

### Upgrading past migration 0072: stop the API first

Stop the API before you apply the migration. `scripts/update.sh` and the Docker Compose commands in this guide already do. Migration 0072 adds the column `contact_key` to bookings and waitlist entries, and fills it on the bookings where the stored data gives one answer ([ADR-0003](adr/0003-guest-identity.md), amendment of 2026-12-26). It adds the column `left_ids` to the guest history. It holds the three tables until it commits. On a test database with 405,000 bookings it took between 6 and 11 seconds. The time grows with the number of bookings and of merged guests.

If the API keeps running:

- A booking, or a change to one, that waits more than 5 seconds fails with `venue_busy`.
- What the old API writes after the migration has no `contact_key`, and nothing fills it later. It is read as the rows below are.

**The rows from before.** Waitlist entries, and the bookings the migration cannot settle, stay without `contact_key`. An erasure reads their phone with the country the venue has now. It leaves one, and counts it in `possibleMatchesKept`, when the venue also holds another phone that the same text is in another country. The same holds for a copy from before the upgrade that you restore and upgrade: the erasures you make again cover the same rows. If the venue changed its phone country, check those rows yourself.

**Going back.** The release before 0072 runs on the migrated database. When it erases or expires a booking, the database empties `contact_key` with it (the trigger `reservations_contact_key_follows`), so no contact stays behind. What it writes has no `contact_key`, as above. Its answer to an erasure has no `possibleMatchesKept`: after you upgrade again, repeat the erasures made in between, with each phone and its prefix, and read the count.

## Guest searches and proxy logs

**No proxy in front of the API may keep the query string.** A guest search (`GET /v1/venues/{venueId}/guests?name=` or `?contact=`), which the Guests screen of the staff app sends, carries a guest's name, email or phone in the address. A log that records the address keeps that value outside the database, where erasure and retention do not reach it.

- The shipped Caddyfile keeps those values out of what Caddy logs, in the production, demo and tunnel stacks. A logged request loses its query (`?REDACTED`) and all its headers, because a `Referer` or a header added by an access proxy can repeat them. The method, host, path, status, error and client IP address stay, the path up to 200 characters and the host up to 255; a longer path ends in `?REDACTED` too. `pnpm check:proxy-logs` runs Caddy with each stack's settings, makes requests fail and reads the log, then reads it again with `log` and `debug` turned on.
- A `log` directive with nothing else in a site block goes through the same filter, and so do the lines of the `debug` global option. With either, the target of a redirect loses its query in the log too. A `log` with its own `output` or `format` does not: give it the same filter.
- What is left is what other proxies keep. In your own reverse proxy, load balancer or CDN, turn the access log off, or log the path without the query and without the headers. Check the error log too.
- Behind a Cloudflare Tunnel, Cloudflare sees every address. `cloudflared` logs the whole address, query included, of a request it cannot complete, such as one that arrives while `web` restarts (`Request failed`, field `dest`; read in the source of `cloudflared` 2026.11.2, not run against Cloudflare). Treat its log as personal data: limit who reads it and how long it is kept.
- Logs that `web` wrote before it had this filter still hold the values. An update recreates the container, and Docker deletes a container's own log with it. Copies sent elsewhere, such as journald or a log service, stay.

## Size of the logs

The production, demo and tunnel compose files keep at most 30 MB of log per container, in three files of 10 MB (`logging`, driver `json-file`), and Docker drops the oldest. PostgreSQL logs an error without its detail line, which can hold the values of a row (`log_error_verbosity=terse`).

- The limit belongs to the container, so it applies once the container is created again. The updates in this guide do it by themselves. The first update that brings the limit creates every container again, the database's too, with its data kept in the volume. Requests wait some seconds more than in other updates, and one in progress can fail. Docker deletes the log of the old containers, so copy it first if you need it.
- `docker compose restart` does not apply it, and neither does a change to `/etc/docker/daemon.json` for a container that exists.
- To see the limit of the running containers: `docker inspect -f '{{.Name}} {{json .HostConfig.LogConfig}}' $(docker ps -q)`.
- These services now use `json-file` whatever the default driver of the Docker daemon is. To send their logs elsewhere, set `logging` for them in a compose file of your own that comes after this one.

## Booking widget

Guests book through a page that venues embed with an `<iframe>`, or link to: `https://book.example.com/w/BOOKING_KEY`. A venue admin turns online booking on and gets the booking key in the staff app or through `PUT /v1/venues/VENUE_ID/online-booking`. Turning it on needs `privacyNoticeUrl`, the `https` address of the venue's own privacy notice ([ADR-0036](adr/0036-the-guest-is-told-who-the-controller-is.md)). The page answers `404` while the venue is not accepting reservations. See [ADR-0017](adr/0017-booking-widget-and-self-service-link.md).

The widget must live on a host name of its own, never the staff app's, so the staff session cookie stays out of its reach.

1. Point a second name, such as `book.example.com`, at the same machine.
2. Set `WIDGET_ADDRESS=book.example.com` in `.env.prod` and restart the stack. Caddy gets a certificate for it as it does for `SITE_ADDRESS`. Use a real domain: browsers run the widget's proof of work only over HTTPS (or on `localhost`), so on plain HTTP the widget cannot book.
3. Open `https://book.example.com/w/BOOKING_KEY`.

What each part does:

- Caddy's widget site block forwards `/w/*`, `/r`, `/r/waitlist` (the waitlist leave page), `/favicon.ico` (the API answers `204` there, only on the widget host) and `/v1/public/*` to the API and answers everything else with `404`. The staff site block answers `/w/*`, `/r`, `/r/waitlist` and `/v1/public/*` with `404` and keeps `X-Frame-Options: DENY` and `frame-ancestors 'none'` on every path.
- The API writes the page per venue, because the page's `Content-Security-Policy` lists the origins allowed to frame it: `frame-ancestors 'self'` and the venue's `allowedOrigins`, or `'none'` when the list is empty, which allows only top-level use. It sends no `X-Frame-Options`. It also serves the widget's built files under `/w/assets/`. The guest's self-service link, `https://book.example.com/r#TOKEN`, opens the same build at `/r`, which no site may frame. The token stays in the fragment, so it never reaches Caddy, the API or their logs. The API image builds the widget, so nothing else needs copying.
- The API serves the page only for requests to the `WIDGET_ADDRESS` host. Without `WIDGET_ADDRESS`, a production API (`NODE_ENV=production`, as in the image) serves no widget page, and Caddy's widget block listens for `widget.invalid`, a name that never resolves. An API whose `WIDGET_ADDRESS` has the host name of `BETTER_AUTH_URL` or of a `TRUSTED_ORIGINS` entry refuses to start, whatever the port.
- A venue's site that sends its own `Content-Security-Policy` must allow the widget origin in `frame-src`.

### Automatic height with `embed.js`

A plain `<iframe>` keeps the height it is given. A venue that can paste a script tag gets an iframe that takes the widget's height instead:

```html
<script src="https://book.example.com/w/embed.js" data-key="BOOKING_KEY" async></script>
```

The script adds the iframe right after its own tag, loads `https://book.example.com/w/BOOKING_KEY` (the origin the script came from), and sets the iframe's height as the widget's content changes. `data-title` sets the iframe's accessible title (default `Book a table`). A `data-key` that is not a booking key (`pk_...`) adds nothing and logs a warning. Several tags on one page each get their own iframe.

Language: the script reads the `lang` of the host page's `<html>` element, keeps the part before the first `-` or `_` (`en-GB` reads as `en`) and passes it as `?lang=` when it is one of the widget's languages (`es`, `en`, `ca`, `fr`, `de`, `it`, `pt`). `data-lang="fr"` on the tag overrides the page and forces that language. When neither gives a supported code, no `lang` is sent and the venue's `locale` applies. Only a fixed code from the script's own list reaches the URL, never the page's text. A plain `<iframe>` can add `?lang=xx` to the booking page address to do the same.

`embed.js` creates the iframe with `loading="lazy"`, so the browser fetches the widget only when the iframe is near the viewport and it does not compete with the venue page for the first screen. The plain `<iframe>` snippet from Setup, Online booking carries the same attribute.

Put the tag where the widget should appear, because the iframe is inserted right after it: in the booking section of the page, usually below the first screen. A widget placed at the very top of the page is in view at once, so lazy loading gives no saving there and can delay it slightly. In that case paste the plain `<iframe>` snippet and change `loading="lazy"` to `loading="eager"` (or remove the attribute). `embed.js` has no option to load eagerly.

- The framed widget posts `{"type": "opencovers:height", "height": <pixels>}` to its parent, and nothing else. `embed.js` uses a message only when it comes from the widget origin and from its own iframe and has exactly those two keys, and keeps the height between 100 and 6000 pixels. No guest data crosses `postMessage`.
- The API serves `/w/embed.js` from the widget build with `Content-Type: text/javascript`, `nosniff`, `Cross-Origin-Resource-Policy: cross-origin` and `Cache-Control: public, max-age=300` with an `ETag`, because the URL has no version. It follows the rules of the page: only on the `WIDGET_ADDRESS` host, never on the staff host, and not at all from a production API without `WIDGET_ADDRESS`. Caddy's existing `/w/*` rules cover it.
- The venue's site still needs its origin in `allowedOrigins`, and with a `Content-Security-Policy` of its own it must allow the widget origin in both `script-src` and `frame-src`.

`bash scripts/check-caddy-widget.sh` runs the shipped Caddyfile in Caddy with Docker and checks the headers of both site blocks. `pnpm check:proxy-logs` checks what it logs.

Upgrading an existing stack: nothing changes until you set `WIDGET_ADDRESS`. The API image is now built in two stages, the first of which builds the widget, so the first `--build` takes longer.

In local development there is no second origin. The staff app's dev server proxies `/w/*` and `/r` to the API, the widget opens at `http://localhost:5173/w/BOOKING_KEY`, and its confirmation links to `http://localhost:5173/r#TOKEN`. `pnpm dev` rebuilds the widget on change.

## Venue logo

Specified in [ADR-0042](adr/0042-venue-logo-upload.md) and built in the API and in Settings of the staff app. The API takes an upload and a removal from a venue admin's staff session, refuses the upload in the hosted demo and without `WIDGET_ADDRESS` or `LOGO_TAKEDOWN_CONTACT`, serves the image at `/w/logo/...` on the widget host, puts it in the guest emails and the widget in place of the theme's logo URL, and `logo:remove` works.

A venue admin uploads a PNG or JPEG logo in the staff app (200 KB at most, 64 to 1024 pixels on each side), and it appears in the venue's guest emails and widget. The bytes live in one table of the same PostgreSQL database, one row per venue. The `pg_dump` of the [hardening guide](hardening.md#backups) already covers it, and no volume is added.

Your instance hosts images that venues choose, under your domain, so you take notices about them:

1. Set `LOGO_TAKEDOWN_CONTACT` in `.env.prod` to the address where people report content, such as a mailbox you read. Never write it in the repository. Without it, or without `WIDGET_ADDRESS`, the API takes no upload (`logoUpload.uploadAvailable` is false) and the staff app hides the upload. A venue can still delete a logo. With it, `GET /online-booking` reads the value in `logoUpload.reportContact`, for the venue's admins only.
2. Serve the images from the widget host. The route `/w/logo/...` is under the `/w/*` that Caddy already forwards, so the `Caddyfile` does not change.
3. To take a logo down, run `pnpm --filter @opencovers/api logo:remove -- PUBLIC_ID`, or the same command inside the API container. `PUBLIC_ID` is the first segment after `/w/logo/` in the image address that was reported. The command deletes the stored bytes, and the address then answers `404`. It prints the id and a count, `1 logo removed`, and no venue name or contact. It exits with an error, and changes nothing, when no logo has that id or it is already removed, so running it twice is safe. The venue can upload again.

The hosted demo takes no logo upload. `DEMO_MODE=1` makes `PUT` fail with `logo_upload_unavailable` and `uploadAvailable` read false, whatever else is set, and a sandbox gets only the logo of its template, stored when the sandbox is built.

When more than one reason holds, `logoUpload.unavailableReason` names the first of `demo`, `no_widget_host` and `no_report_contact`.

## Blocking key

Spain's LOPDGDD (art. 32) asks a controller to block erased data before it destroys it. With `BLOCKING` on, the default, the engine seals the guest values that erasure and retention clear, in a table of the same database, and the hourly retention job destroys them after the venue's `blockingYears`, 3 unless a venue admin sets 1 to 6 ([ADR-0045](adr/0045-erased-data-is-blocked-before-it-is-destroyed.md)). The API holds only the public half of a key pair, so neither the server nor a dump opens what is sealed. Only the operator command `blocked:export` opens it, with the private half, a venue and a reason: see [Blocked data](hardening.md#blocked-data) for running it, keeping the key and the backup rules. A change to a booking note or `dietary` seals the old value too.

Make the pair on a machine you trust, not on the server:

```sh
openssl genpkey -algorithm X25519 -out blocking-private.pem
openssl pkey -in blocking-private.pem -pubout -outform DER | base64 -w0   # paste into BLOCKING_PUBLIC_KEY
```

Keep `blocking-private.pem` in a password manager, off the server and out of backups, and delete the file. Losing it makes what is sealed unreadable for good. With `BLOCKING` on and `NODE_ENV=production`, which the API image sets, the API refuses to start without the public key or with a value that is not an X25519 public key, and it logs the key's id at startup. An instance whose law does not ask for blocking sets `BLOCKING=off`. The hosted demo (`DEMO_MODE=1`) seals nothing and needs no key.

## Sign-up control

`SIGNUP` decides who can create an account. The API enforces it, so it holds for every client of `/api/auth/*`.

| Value | Behavior |
| --- | --- |
| `open` | Anyone can sign up. This is the default when `SIGNUP` is unset, which keeps `pnpm dev` friction free. |
| `first-user` | Only the first account can sign up. After that every attempt is refused with `403` and the code `SIGNUP_CLOSED`. |
| `closed` | No one can sign up. |

`compose.prod.yaml` defaults to `first-user`, and `.env.prod.example` sets it. Create your own account before you publish the address, because the first visitor becomes the owner. Any other value stops the API at startup.

Upgrading an existing stack:

- An instance that already has accounts is closed under `first-user` with no extra step.
- The default for `compose.prod.yaml` changed from open to `first-user`. If you relied on open sign-up, set `SIGNUP=open` in `.env.prod`.
- The release adds a column and an index to the `user` table. The API applies the migration on boot.

### Adding staff

A venue `admin` adds staff with an invitation, with no change to `SIGNUP` and no SQL. It works under `open`, `first-user` and `closed`. See [ADR-0006](adr/0006-staff-invitations.md).

An admin creates and revokes invitations on the Team screen of the staff app, or through the API with a signed-in session. The invitee redeems in the staff app too, from the invite link the dialog shows. Invitations are created through a staff session. An API key, an `admin` key included, is refused.

1. The admin signs in and creates the invitation. Give an `email` to hold it for one address, or leave it out for an open link. It expires after 72 hours unless `expiresInHours` says otherwise, up to 336.

   ```sh
   curl -X POST https://your-domain/v1/venues/VENUE_ID/invitations \
     -H 'Cookie: SESSION_COOKIE' -H 'Content-Type: application/json' \
     -d '{"role":"write","email":"maria@example.com"}'
   ```

2. The response holds a `token`. It is shown once, because the API stores only a hash. The Team dialog shows it with a ready-to-copy link, `https://your-domain/#/invite?token=TOKEN`. Send the link or the token to the person over a private channel. The API sends no email. The token sits in the URL fragment, so it never reaches Caddy or its logs, and the staff app removes it from the address bar as soon as it reads it.
3. A person who already has an account opens the link, signs in if needed, and presses Join. Through the API, they send `POST /v1/invitations/redeem` with `{"token": "..."}`.
4. A person with no account opens the link and signs up on that page, which sends the token in the `X-Invitation-Token` header on `POST /api/auth/sign-up/email`. Without the app, send that header yourself. A sign-up with a valid token works even when `SIGNUP=closed`. A sign-up without one is still refused with `SIGNUP_CLOSED`.

Each invitation works once. The invitee gets the invited role in that one venue, and redeeming never creates a venue. `GET /v1/venues/VENUE_ID/invitations` lists them, and `DELETE /v1/venues/VENUE_ID/invitations/INVITATION_ID` revokes a pending one. Revoking does not remove a member who already redeemed. Use the members routes for that, below.

An invited account cannot create a venue of its own under `first-user` or `closed`. See [Who can create a venue](#who-can-create-a-venue). Redemption is rate limited per address, see [Rate limiting](#rate-limiting), but keep invitation tokens private and short lived.

### Who can create a venue

`POST /v1/venues` follows `SIGNUP`. See [ADR-0008](adr/0008-venue-creation-limit.md).

| Mode | Who creates venues |
| --- | --- |
| `open` | Any signed-in account. |
| `first-user` | Only the owner, the account that claimed the instance. The owner may create several venues. |
| `closed` | Only the owner, if an account is marked as one. |

Any other account gets `403` with the code `venue_creation_closed`, an invited `admin` included. It keeps full access to the venues it belongs to. API keys never create venues.

- **New instance.** Run under `first-user`, sign up, and create your first venue. That account is the owner. Then add staff with invitations. To close the instance for good, set `SIGNUP=closed` and restart. The owner keeps the right to create venues. `closed` cannot start an instance with no account, because nobody can sign up.
- **Upgrading an instance that ran under `open`.** No account is marked as owner, so under `first-user` or `closed` nobody can create a venue until you mark one. Existing venues, staff and keys keep working. Mark your own account, once:

  ```sh
  oc exec db psql -U opencovers opencovers -c "UPDATE \"user\" SET first_signup = true WHERE email = 'you@example.com'"
  ```

  After a restore, do not go by the email: use the command in [Access after a restore](hardening.md#access-after-a-restore), which goes by the link you gave the owner. Only one account can hold the mark. If it fails, an account already holds it. Or set `SIGNUP=open` for as long as you need, which also lets anyone sign up, then set it back.
- **Upgrading an instance that ran under `first-user`.** Its first account is already the owner. Nothing to do.
- **Handing the owner to someone else.** The owner makes another account the creator with no SQL: `POST /v1/account/transfer-creator` with `{"userId": "..."}`, or the crown button next to a member on the Team screen. The target must be a member of a venue the owner administers. The owner loses the right to create venues and keeps every venue and role. Only the new owner can hand it back. The swap is one transaction, so there is always exactly one owner, and it is written to the audit log of the venues the two share. The SQL step above remains only for an instance that has no owner at all. See [ADR-0016](adr/0016-member-roles-and-creator-transfer.md).

## Rate limiting

The API limits sign-in, sign-up, invitation redemption and venue creation per client address, and the guest booking routes under `/v1/public` by address and by booking key. It also limits the staff reads of availability and reservations, logo uploads and reads, and venue exports, as the table below says. It keeps the counters in memory. A refused call returns `429` with the code `rate_limited` and a `Retry-After` header. [ADR-0007](adr/0007-rate-limiting.md) has the design and the measured behavior of Better Auth's own limiter.

| Variable | Default | Meaning |
| --- | --- | --- |
| `RATE_LIMIT` | `on` when `NODE_ENV=production`, otherwise `off` | `on` or `off`. An explicit value always wins. |
| `TRUST_PROXY` | `false`, `true` in `compose.prod.yaml` | Read the client address from the last `X-Forwarded-For` entry. Turn it on only when a reverse proxy is the sole way to reach the API. |
| `RATE_LIMIT_AUTH` | `30/15m` | Sign-in and every other write under `/api/auth` except sign-up. |
| `RATE_LIMIT_AUTH_READ` | `300/15m` | Every `GET` under `/api/auth` except the session read, `/api/auth/get-session`: the links and redirects of a sign-in. |
| `RATE_LIMIT_SIGNUP` | `5/1h` | Sign-up. |
| `RATE_LIMIT_INVITATION` | `10/15m` | `POST /v1/invitations/redeem`, `POST /v1/invitations/check` and a sign-up that carries `X-Invitation-Token`. |
| `RATE_LIMIT_VENUE_CREATION` | `10/1h` | `POST /v1/venues`. Every call counts, including one refused with `401`, `403` or `400`. |
| `RATE_LIMIT_PUBLIC_READ` | `300/15m` | Every `GET` under `/v1/public`: the widget config and public availability. |
| `RATE_LIMIT_PUBLIC_BOOKING` | `10/1h` | Public creates, waitlist joins and link resends, per client address. |
| `RATE_LIMIT_PUBLIC_RESEND` | `100/1h` | Link resends, per booking key, all addresses together. Whoever spends it stops lost-link emails in that venue until the window ends. Online booking is untouched. |
| `RATE_LIMIT_PUBLIC_VENUE` | `100/1h` | Public creates and waitlist joins, per booking key, all addresses together. Whoever spends it stops online booking in that venue until the window ends. Staff bookings are untouched. |
| `RATE_LIMIT_PUBLIC_SELF_SERVICE` | `60/15m` | Every `/v1/public/self-service` and `/v1/public/waitlist-entry` request, per client address. |
| `RATE_LIMIT_PUBLIC_DAYS` | `60/15m` | `GET /v1/public/{bookingKey}/days`, per client address. It also spends `RATE_LIMIT_PUBLIC_READ`. |
| `RATE_LIMIT_OAUTH_AUTHORIZE` | `30/15m` | With `MCP_REMOTE=experimental` only. `GET /api/auth/oauth2/authorize`, per client address. |
| `RATE_LIMIT_OAUTH_TOKEN` | `60/15m` | With `MCP_REMOTE=experimental` only. `POST /api/auth/oauth2/token`, per client address. Agents refreshing tokens do not spend `RATE_LIMIT_AUTH`. |
| `RATE_LIMIT_STAFF_AVAILABILITY` | `120/1m` | `GET availability` and `availability/explain` of a venue, per account or API key and venue (C28). |
| `RATE_LIMIT_STAFF_SEARCH` | `120/1m` | `GET reservations` and `reservations/search` of a venue, per account or API key and venue (C28). |
| `RATE_LIMIT_LOGO_WRITE` | `20/1h` | `PUT /v1/venues/{venueId}/online-booking/logo`, per venue, accepted or refused ([ADR-0042](adr/0042-venue-logo-upload.md)). A call refused for its credentials, its role or its venue does not count. |
| `RATE_LIMIT_LOGO_READ` | `3000/15m` | `GET` and `HEAD` of `/w/logo/{publicId}/{file}`, per address, apart from `RATE_LIMIT_PUBLIC_READ`. High because mail image proxies fetch for many recipients from few addresses ([ADR-0042](adr/0042-venue-logo-upload.md)). |
| `RATE_LIMIT_VENUE_EXPORT` | `10/24h` | `POST /v1/venues/{venueId}/export`, per venue ([ADR-0047](adr/0047-a-venue-exports-everything-it-holds.md)). Only the venue admin's staff session spends it; a call refused for its credentials or role, or refused as `venue_busy`, does not. The operator command `venue:export` is not limited. |

A budget is `max/window`, with a window in `s`, `m` or `h`. An unknown value stops the API at startup and names the variable. An empty value means the default.

- The compose stack sets `TRUST_PROXY=true`. Caddy replaces any client `X-Forwarded-For` with the address it sees, so a client cannot pick its own address. Do not publish the `api` port.
- With `TRUST_PROXY=false` behind a proxy, every client shares the proxy's address, so one abuser refuses everyone. The API logs a warning when it sees the header in that state.
- Behind a CDN or a second proxy in front of Caddy, all clients behind one proxy address share a budget. The one documented setup of that kind, [Behind a Cloudflare Tunnel](#behind-a-cloudflare-tunnel), gives each visitor its own budget again by trusting `Cf-Connecting-Ip` from `cloudflared`'s address only. Others are not supported.
- Counters live in the API process. A restart clears them, and two API instances count separately.
- Each rule tracks at most 10,000 clients. When one is full, a new client takes the place of the oldest client that has not spent its budget, so a flood of addresses cannot lock out real clients. A spent budget is never dropped to make room. Only when every tracked client of the rule has spent its budget do new clients get `429` until the oldest window ends, and the API logs a warning naming the rule.
- An IPv6 client is counted by its `/48`, so clients that share one, such as some mobile carriers, share a budget.
- A public create that fails with `400` or `404` (a malformed body, a failed challenge, an unknown key) does not spend `RATE_LIMIT_PUBLIC_VENUE`. It still spends the sender's `RATE_LIMIT_PUBLIC_BOOKING`.

### Request size and cross-site writes

- The API refuses a request body over 16 KB under `/v1/public`, over 1 KB on `/v1/invitations/check`, over 4 KB under `/api/auth` from someone who is not signed in, and over 256 KB elsewhere with `400 invalid_request`. The shipped Caddyfile caps bodies at 64 KiB on the widget site and 1 MiB on the staff site (`request_body { max_size ... }`) and answers `413` beyond. Another proxy should set a similar cap.
- A staff write made with the session cookie must come from `BETTER_AUTH_URL` or a `TRUSTED_ORIGINS` entry, when the browser sends an `Origin`, and carry `Content-Type: application/json` when it has a body. Otherwise it fails with `403 forbidden` or `400 invalid_request`. The staff app does this already. If the staff app is served from an origin missing from both, its writes fail. API keys and the MCP server are unaffected.
- Staff in one venue usually share one public address. The defaults allow a shift change. Raise `RATE_LIMIT_AUTH` if a venue is large.
- Behind a venue's shared network, one abusive device can spend the budget for everyone there until the window ends.
- The limiter is off unless `NODE_ENV=production` or `RATE_LIMIT=on`, so `pnpm dev` needs no setting. The image and `compose.prod.yaml` set both. Outside Docker, set `NODE_ENV=production` or `RATE_LIMIT=on`, or the API runs with no limits. It logs one line at startup that says which.

### Seeing and removing staff

A venue `admin` with a staff session lists who has access and removes someone. An API key is refused, an `admin` key included. The Team screen of the staff app does both. See [ADR-0009](adr/0009-venue-members.md) and [ADR-0011](adr/0011-member-removal-revocation.md).

```sh
curl https://your-domain/v1/venues/VENUE_ID/members -H 'Cookie: SESSION_COOKIE'
curl -X DELETE https://your-domain/v1/venues/VENUE_ID/members/USER_ID -H 'Cookie: SESSION_COOKIE'
```

- The list shows each member's `userId`, `name`, `email` and `role`. `userId` is the handle for removal.
- The person loses access to that venue on their next request. Their account stays, and so do their other venues. When this was their last membership, their sessions are revoked too, so they must sign in again and then see no venue. When they still belong to another venue, their sessions are kept, because a session belongs to the account and not to a venue.
- A venue keeps at least one `admin`. Removing the last one, yourself included, fails with `last_admin`. Invite another admin first.
- To change a role, an `admin` sets it with `PATCH /v1/venues/VENUE_ID/members/USER_ID` and `{"role": "read"}` (or `write`, `admin`), or with the role selector on the Team screen. It applies on the person's next request. A change that would leave no `admin` fails with `last_admin`. A demotion does not revoke the keys the person made, so review `GET /v1/venues/VENUE_ID/keys` after demoting an admin. See [ADR-0016](adr/0016-member-roles-and-creator-transfer.md).
- Removal revokes the API keys the person made in this venue, and the response counts them under `revoked`. Keys made before ADR-0011, and keys made with an `admin` key, have no known creator and are not touched. After a leaver who handled keys, review `GET /v1/venues/VENUE_ID/keys` and revoke what they held.
- When someone forgets their password, the operator gives them a new one on the server ([ADR-0066](adr/0066-the-operator-resets-a-forgotten-password.md)): `docker compose -f compose.prod.yaml --env-file .env.prod exec api pnpm -s password:reset EMAIL`. It asks for the password without showing it, ends the sessions and the connected agents of that person, changes no role, and records the day in the audit log.
- Webhook endpoints the person made keep delivering. They are not deleted or disabled. `GET /v1/venues/VENUE_ID/webhooks` shows `creatorDepartedAt` on them, so review each and delete any you do not trust. Endpoints made before ADR-0011 have no known creator.
- Invitations created, revoked and redeemed, removals, role changes and creator transfers, are recorded ([ADR-0010](adr/0010-membership-audit.md)). `GET /v1/venues/VENUE_ID/audit` (an `admin` session or key) lists them, newest first, with `limit` and `cursor`. It holds ids and a role only, no emails or tokens. The Team screen of the staff app shows the log to admins, newest first with a Load more button, and names the people who are still members. Former members show as a shortened id. The remove-member toast reports how many keys, sessions and webhooks the removal revoked or flagged.

## Hosted demo

Most instances never need this. `DEMO_MODE=1` turns one deployment into the public demo described in [ADR-0022](adr/0022-hosted-demo-sandbox.md): each visitor signs in with a magic link or Google and gets a sandbox restaurant of their own. Run it on its own host and its own database, never next to real data. With `DEMO_MODE` unset or `0` nothing below applies and the instance behaves as before. Any other value stops the API at startup.

What changes under `DEMO_MODE=1`:

- **Startup guard.** The API refuses to start if any venue has no `demo_sandbox` row (a venue the demo did not create) or any account has a password (`credential`) login: the demo turns password sign-up off, so such an account belongs to a real instance, and `demo:cleanup` deletes accounts. With `DEMO_MODE` off the API refuses to start if `demo_sandbox` has rows, so a sandbox never loses its restrictions to an unset variable. A venue is a sandbox because it has that row, not because of the flag.
- Password sign-up is off. `POST /api/auth/sign-in/magic-link` mails a link (Resend, so `RESEND_API_KEY` and `RESEND_FROM_EMAIL` are required when `NODE_ENV=production`; without them nothing is delivered, and the link is never logged). The link token is stored hashed. Disposable addresses are refused: about 10,400 domains in `apps/api/src/demo/disposable-domains.txt`, vendored from the CC0 list `disposable-email-domains` (commit and date in the file header, with the refresh command), matched by suffix so `a.mailinator.com` is refused too. The request needs a solved proof-of-work challenge (ADR-0022, decision 8a); the flow is below.
- **Magic link limits** (`/api/auth` limits apply as well): per normalized address 1 a minute (`RATE_LIMIT_MAGIC_LINK`) and 5 a day (`RATE_LIMIT_MAGIC_LINK_DAY`), per client address 10 an hour (`RATE_LIMIT_MAGIC_LINK_IP`), and challenge requests per client address 60 an hour (`RATE_LIMIT_DEMO_CHALLENGE`). One normalization serves the limits, the challenge and the one-sandbox-per-address rule: Unicode NFKC and lower case, the domain in its ASCII (punycode) form without a trailing dot; for `gmail.com` and `googlemail.com` the dots and the `+tag` are removed. A `+tag` on other domains is kept, because providers differ. A body that is missing, over 4 KB, not JSON or whose address has whitespace, a comma or a control character is refused with `400`, never counted against the client address instead. A request the API refuses (`400`, `403`, `404`, `429` from the sign-in itself) does not spend the address's or the IP's link budget. The counters are per process and in memory: a restart resets them, and a second API process has its own. This is a known limit.
- **One sandbox per normalized address**, enforced by a unique value in `demo_sandbox` and checked before an account is created, for the magic link and for Google. Another spelling of an address that has a sandbox answers `403 DEMO_ADDRESS_IN_USE`. `DEMO_MAX_SANDBOXES` (default 500) caps live sandboxes and `DEMO_MAX_NEW_PER_DAY` (default 100) caps sandboxes created in the last 24 hours. At either cap the answer is `403 DEMO_FULL`, no account is created, and the sign-in page is meant to say the demo is full for now. These codes live under `/api/auth`, outside `docs/contract/`.
- Google sign-in turns on when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are both set. The account must report a verified email. Set both or neither.
- The first verified sign-in builds a sandbox from `apps/api/src/demo/template.ts` and makes the visitor its `admin`, with online booking on, so `/w/{bookingKey}` works at once. Venue, membership, template and the sandbox row are one database transaction, so an interrupted build leaves nothing. At most `DEMO_PROVISION_CONCURRENCY` (default 3) sandboxes build at once; up to `DEMO_PROVISION_QUEUE` (50) wait, and further sign-ins get `DEMO_BUSY`. Keep it plus `EXPORT_CONCURRENCY` (default 2) at least 3 below `DATABASE_POOL_MAX` (default 10), or the API refuses to start. `DATABASE_CONNECTION_TIMEOUT_MS` (default 10000) makes a request that cannot get a connection fail instead of hanging. A later sign-in returns the same sandbox. `POST /v1/venues` is refused: a visitor has the one.
- **Reset my demo.** The owner of a sandbox can swap it for a fresh one, with dates counted from that day: `POST /api/demo/reset` (outside `docs/contract`, `404` with `DEMO_MODE` off), a session cookie and the body `{ "venueId": "<the current sandbox>" }`. An API key is refused. The old venue is deleted with its bookings, guests, API keys, widget key, invitations and memberships, and the account and its sessions stay. Delete and build are one transaction, so a refused reset, or one that fails before the commit, leaves the old sandbox. A `500` or a lost response can also follow a reset that worked: `GET /api/demo/status` tells which sandbox there is. 3 resets per account in 24 hours (`DEMO_MAX_RESETS_PER_DAY`). It adds no live sandbox, and a reset of a sandbox older than 24 hours needs a free place under `DEMO_MAX_NEW_PER_DAY`. The answers are listed in [ADR-0022](adr/0022-hosted-demo-sandbox.md), amendment of 2026-12-05.
- **Sandbox caps**, per sandbox, counted inside the write's transaction under a per-venue lock: active reservations 150, that is `booked` and `seated` ones (`DEMO_MAX_RESERVATIONS`), reservations of any status 2000 (`DEMO_MAX_RESERVATION_ROWS`), guests 300 (`DEMO_MAX_GUESTS`), waitlist entries 60, tables 40, services 8, floor items 40, invitations 20, API keys 10, blocklist entries 50 (`DEMO_MAX_WAITLIST`, `DEMO_MAX_TABLES`, `DEMO_MAX_SERVICES`, `DEMO_MAX_FLOOR_ITEMS`, `DEMO_MAX_INVITATIONS`, `DEMO_MAX_API_KEYS`, `DEMO_MAX_BLOCKLIST`). Over them the API answers `409 demo_limit_reached` with `retryable: false` and a `kind` that names the cap: `reservations`, `reservationRows`, `guests`, `waitlist`, `tables`, `services`, `floorItems`, `invitations` or `apiKeys` (the blocklist keeps its `blocklist_limit_reached`). For the three booking caps this is the answer of a staff create, a walk-in, a waitlist seat and a widget booking. `guest_booking_limit` is only the venue's `maxActivePerGuestPerDay`. Cancelling a booking, or marking it `no_show` or `attended`, frees a place under `reservations`, not under `reservationRows`. Nor does cancelling free a guest. A sandbox cannot create webhooks, its widget's allowed origins are fixed when it is built (the demo host's origin when `BETTER_AUTH_URL` is https, otherwise none), and its mail always uses the operator's `RESEND_API_KEY` and `RESEND_FROM_EMAIL`, whatever the visitor stores in the venue config. Email goes only to the verified address of the account that owns the sandbox (the `demo_sandbox` row), whatever a guest types in a booking, the lost-link form or the notice address, and not to another admin who joined through an invitation. An invitation made in a sandbox is not mailed. Webhook deliveries are also skipped for a sandbox, and an endpoint found on one is switched off.

Asking for a magic link, as a sign-in form does it (outside `docs/contract`, demo mode only; with `DEMO_MODE` off both routes answer 404):

1. `POST /api/demo/magic-link-challenge` with `{ "email": "visitor@example.com" }`. Public, limited to 60 per IP per hour. It answers `200 { "challenge": { "nonce", "issuedAt", "difficulty", "signature" }, "expiresAt": "<ISO time>" }` and says nothing about whether the address has an account. The challenge is bound to that address (normalized as above, so `A.B+x@gmail.com` and `ab@googlemail.com` are one address), is good for one request and expires after 5 minutes.
2. Find a decimal `solution` (a string of 1 to 16 digits, counting from `0`) such that `SHA-256("<nonce>:<solution>")` starts with at least `difficulty` zero bits. This is the booking widget's scheme (ADR-0017); the difficulty is `PUBLIC_POW_DIFFICULTY`, 12 by default. A browser solves it in well under a second in a Web Worker.
3. `POST /api/auth/sign-in/magic-link` with `{ "email": ... }` (the same address) and two extra headers: `X-Demo-Challenge: <the challenge object from step 1, as JSON>` and `X-Demo-Solution: <solution>`.

Refusals, all `400` with a body `{ "code", "message" }` and no email sent: `CHALLENGE_REQUIRED` (a header is missing), `CHALLENGE_INVALID` (wrong solution, bad signature, expired, already used, issued for another address or for a booking), `DISPOSABLE_EMAIL`. A refused request does not spend the address's or the IP's link budget, so a bot cannot lock a visitor out by posting without a challenge. A body with no usable address answers `400 invalid_request` before any limit is charged. `429` with `Retry-After` means a limit tripped: ask again with a new challenge once the wait is over. The answer to a valid request for an address is the same whether or not it already has an account. Another spelling of an address that already has a sandbox answers `403 DEMO_ADDRESS_IN_USE`. Whoever solves a challenge for an address can still send that address up to 5 links a day, by design of decision 8a.

Housekeeping, run from the repository root with the API's `DATABASE_URL`:

```sh
pnpm demo:cleanup             # needs DEMO_MODE=1 and passes the startup guard; see below
```

`demo:cleanup` deletes sandboxes unused for over 14 days, with their accounts, one transaction per sandbox, so a failure is retried by the next run. It also deletes accounts with no sandbox that are older than 14 days with no recent session (a refused or failed first sign-in). It never deletes a venue that has no `demo_sandbox` row, nor an account that is a member of such a venue, and it refuses to run unless `DEMO_MODE=1` and the database passes the startup guard. Schedule it daily; `compose.demo.yaml` does (see the runbook below). It also runs inside the API container with `pnpm --filter @opencovers/api demo:cleanup`.

**Search engines.** `compose.demo.yaml` sets `NOINDEX=on` on the `web` service, so Caddy adds `X-Robots-Tag: noindex, nofollow` to every answer of the staff and widget hosts and serves `/robots.txt` as `Disallow: /` on both; with `NOINDEX` unset, as in `compose.prod.yaml`, the Caddyfile behaves as before.

### Using the demo as an integration target

The hosted demo is meant for people trying the product. A partner can test a client against it, with these limits in mind:

- **A sandbox expires after 14 days without use.** Use is a request authenticated by the owner's session or by an API key of the sandbox venue, so a partner that calls the API at least every two weeks keeps the venue and its keys. Guests on the widget and requests that fail authentication do not count ([ADR-0022](adr/0022-hosted-demo-sandbox.md), amendment of 2026-12-03). `GET /api/demo/status` gives the owner the current date as `expiresAt`.
- **The owner can reset the sandbox.** The venue id, the widget key and every API key change, so a client starts over with the new ones.
- **A sandbox takes bookings from its keys** while **Accepting reservations** is on, as it is when the sandbox is built. With it off a key's create answers `409 venue_not_accepting`.
- **No webhooks.** A sandbox venue refuses them (`apps/api/src/demo/limits.ts`). Poll the agenda or the reservation events instead.
- **No remote MCP.** The API refuses to start with `MCP_REMOTE=experimental` and `DEMO_MODE=1`. The stdio package `@opencovers/mcp` works against the demo.
- **Allergies and diets are on, for invented data only.** The venue config reads `dietaryEnabled: true` in every sandbox, so `dietary` is accepted on create, walk-in and modify ([ADR-0027](adr/0027-allergies-and-dietary-needs.md)). Never send a real allergy or other health data. The MCP tools do not take the field, and a reservation or agenda read through them returns it. Sandboxes built before the switch was turned on hold no sample values.
- **Keys.** The owner creates `read` or `write` keys in Setup, Developers. A key cannot be `admin`. The header is `apikey`. The sandbox caps above apply, including 10 API keys.
- **Mail goes only to the sandbox owner.** A guest with another address gets nothing.
- **It changes under you.** Every merge to `main` that touches the API, the staff app, the widget or the demo compose file redeploys it, after the tests of that commit pass. Expect a short cut at each redeploy.
- **No backups**, and the demo's data is invented. Do not put real guests in it.

For a venue that must not expire, receive webhooks or use remote MCP, run your own instance from `compose.prod.yaml`. The project has no shared staging instance yet; the roadmap plans a stable instance on a host apart from the demo.

### Runbook: put the demo online

The repository ships the pieces. The project's own demo is `demo.opencovers.dev`, with the booking widget at `book.demo.opencovers.dev`, on one VPS with Docker. These are defaults. Change them in `.env.demo` and in the repository variables below.

| File | What it is |
| --- | --- |
| `compose.demo.yaml` | The stack: `db`, `api` (`DEMO_MODE=1`, `NODE_ENV=production`, `SIGNUP=closed`), `cleanup` and `web` (Caddy plus the staff app build). Project name `opencovers-demo`, so its volumes are `opencovers-demo_pgdata` and `opencovers-demo_caddy_data`, never those of `compose.prod.yaml`. |
| `.env.demo.example` | Every variable, with comments. Copy it to `.env.demo` on the server. `.env.demo` is git-ignored. |
| `apps/web/Caddyfile` | The same Caddyfile as production. The staff host serves the app, `/api`, `/v1`, `/health`, `/health/ready` and `/health/retention`, and answers 404 on `/w/*`, `/r`, `/r/waitlist` and `/v1/public/*`. The widget host serves only `/w/*`, `/r`, `/r/waitlist`, `/favicon.ico` and `/v1/public/*`. |
| `.github/workflows/deploy-demo.yml` | Redeploys the demo over SSH on every push to `main` that touches the API, web, widget, database, lockfile or the compose file. |
| `apps/site/demo.json` | The site's "Probar la demo" and "Try the demo" button. Empty means no button. |

**1. DNS.** Two records at your DNS provider, both pointing at the server (`A`, plus `AAAA` if it has IPv6): `demo.opencovers.dev` and `book.demo.opencovers.dev`. Caddy gets the TLS certificates from Let's Encrypt on the first request, so the records must resolve and ports 80 and 443 must be open before you start the stack. Apart from your SSH port, which the deploys of step 6 use, open no other port. Never publish the `api` port.

**2. Resend.** Add a sending domain in Resend (the project suggests `opencovers.dev`), publish the DKIM, SPF and return-path records it lists, and wait for it to verify. Create an API key with sending access. `RESEND_FROM_EMAIL` must be an address on that domain, such as `OpenCovers <demo@opencovers.dev>`. The API refuses to start in production demo mode without both values, and so does `pnpm demo:cleanup`.

**3. Google sign-in (optional).** In Google Cloud, create an OAuth client of type Web application and a consent screen. Add the authorized redirect URI `https://demo.opencovers.dev/api/auth/callback/google`. Put the client ID and secret in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Set both or neither. The consent screen needs the privacy policy link and, before it leaves testing mode, Google's own verification.

**4. The server.** Any VPS with Docker Engine and the Compose plugin. 2 vCPU and 2 GB of RAM are a reasonable start for the default caps (a guess, not measured). A deploy rebuilds the images on the server, and the build plus PostgreSQL can run out of memory on 2 GB, so use 4 GB or add swap. The compose file limits [the logs of its containers](#size-of-the-logs). For any other container on the server, set `log-driver` `json-file` with `max-size` and `max-file` in `/etc/docker/daemon.json`. Create a user for the deploy, let it use Docker, and clone the repository once:

```sh
git clone https://github.com/David-Cabeza/OpenCovers.git opencovers   # in the deploy user's home
cd opencovers
cp .env.demo.example .env.demo
chmod 600 .env.demo
openssl rand -base64 32   # BETTER_AUTH_SECRET
openssl rand -base64 32   # BLOCKLIST_KEY, a different value
openssl rand -base64 32   # PUBLIC_CHALLENGE_SECRET (optional, recommended)
openssl rand -hex 16      # POSTGRES_PASSWORD, letters and digits only
```

Paste the values into `.env.demo` and fill the Resend (and Google) values. `PUBLIC_CHALLENGE_SECRET` is optional with one API process, which is how the stack runs. Without it the API signs challenges with a key made at start, so a restart voids the ones open at that moment (they last 5 minutes) and the API logs a warning. Set it to avoid that.

**5. First deploy.** By hand, to see it work before the workflow does it for you:

```sh
docker compose --env-file .env.demo -f compose.demo.yaml up -d --build --wait
curl -fsS https://demo.opencovers.dev/health
```

The API migrates the database when it starts. Never point `.env.demo` at a database that holds real data: the startup guard refuses a database that has venues the demo did not create.

**6. Deploys on every push to `main`.** In the repository settings, create an environment named `demo` and add these secrets to it:

| Secret | Value |
| --- | --- |
| `DEMO_SSH_HOST` | The server's address. While it is empty the workflow skips every step and the run is green. |
| `DEMO_SSH_USER` | The deploy user. |
| `DEMO_SSH_KEY` | A private key (ed25519) whose public half is in the user's `authorized_keys`. Use a key made for this, with no other access. |
| `DEMO_SSH_PORT` | Optional. Default 22. |
| `DEMO_SSH_KNOWN_HOSTS` | Optional but recommended: the output of `ssh-keyscan -p PORT HOST`, taken from a network you trust. Without it the workflow trusts the host key it sees on first contact, and warns. |

Optional repository variables: `DEMO_DIR` (the clone's path under the user's home, default `opencovers`) and `DEMO_URL` (default `https://demo.opencovers.dev`). A deploy first waits up to 20 minutes for the `test`, `screens` and `flows` checks of the same commit and stops unless the three succeeded (also for a manual run). It then fetches `main`, checks out the pushed commit, runs `docker compose ... build`, `up -d --no-build --wait api` and `up -d --no-build --wait --remove-orphans`, then `pnpm db:migrate`, then checks the staff app, `/health/ready` and `/api/demo/status` (it reports `enabled:true` only under `DEMO_MODE=1`) from the runner. Deploys never overlap. Run one by hand from Actions, `deploy-demo`, Run workflow. Add a required reviewer to the `demo` environment if you want a pause before each deploy.

**7. Housekeeping.** The `cleanup` service runs `pnpm demo:cleanup` when the stack starts and every 24 hours after. To run it now: `$dc exec -T api pnpm demo:cleanup`. Its log is `$dc logs cleanup`.

**8. Reset the demo.** This deletes every sandbox and account.

```sh
$dc down -v
$dc up -d --build --wait
```

`down -v` removes only this project's volumes.

**9. Take the demo down.** Set `url` in `apps/site/demo.json` back to `""` and merge, then [publish the site](#public-site) so it stops linking to the demo. Then on the server `$dc down` stops it and keeps the data, and `$dc down -v` deletes the data too. To stop automatic deploys, remove `DEMO_SSH_HOST` from the `demo` environment.

**Backups.** The stack does not back up the database. A demo can be rebuilt and sandboxes expire in 14 days. A `pg_dump` cron on the host is the next step if you want more.

**What the repository checks do not cover.** A real deploy to a server, Let's Encrypt, Resend delivery and Google sign-in need your accounts. The repository checks cover the compose file, the Caddy host rules (`STAFF_HOST=demo.opencovers.dev WIDGET_HOST=book.demo.opencovers.dev bash scripts/check-caddy-widget.sh`) and the workflow's syntax.

#### Privacy notice for the demo

The demo's privacy notice is the "La demo" section of [`apps/site/public/privacidad.html`](../apps/site/public/privacidad.html) (live at `https://opencovers.dev/privacidad.html#demo`). It is the one source of truth: change the page, not a copy here. A fork that runs its own demo replaces the controller, the privacy mailbox, the processors and the legal bases with its own. The page was written without a lawyer's review and is not legal advice. Its open points for a reviewer are in a comment at the top of the file, and the questions are in [`legal-review-demo.md`](legal-review-demo.md).

The page names the controller and the processors (hosting, email, sign-in, DNS) and the international transfers. The controller's name, tax id and address are not in the repository. The site deploy fills the `{{LEGAL_NAME}}`, `{{LEGAL_TAX_ID}}` and `{{LEGAL_ADDRESS}}` tokens from the [`site-legal` environment](#legal-details). The sign-in form links to `condiciones.html` (terms of use) and `privacidad.html`, which a fork also adapts.

#### Launch checklist for your own demo

Run through these steps before you publish your demo. The project's own status is in [`ROADMAP.md`](../ROADMAP.md), not here.

1. Have a lawyer review your terms of use and privacy notice, including who the controller is, or decide knowingly to open without a review.
2. Edit `privacidad.html` and `condiciones.html`: your controller, a working privacy address, the legal bases, your processors, the transfers, the email region and the log rotation. Set the `LEGAL_NAME`, `LEGAL_TAX_ID` and `LEGAL_ADDRESS` secrets for the build. `compose.demo.yaml` turns the allergies and diets field on: keep your pages saying it takes invented data only, or set `DIETARY=off` in `.env.demo`.
3. Check that the DNS records resolve, and that your SSH port, 80 and 443 are open on the server and nothing else.
4. Verify the email domain in Resend, and check that a test magic link reaches a real inbox (look in spam too).
5. Create the Google client and add its redirect URI, then test a sign-in. Or leave both Google variables empty.
6. Check that `https://<your-demo-host>/health` answers, and that a new visitor reaches a sandbox whose `/w/{bookingKey}` page opens on your widget host.
7. Set the caps (`DEMO_MAX_SANDBOXES`, `DEMO_MAX_NEW_PER_DAY`) to fit the server and your email plan.
8. Set the `DEMO_SSH_*` secrets on the `demo` environment, and run `deploy-demo` once by hand until it is green.
9. Last, set `url` in `apps/site/demo.json` to your demo's address, so the site links to it from the Spanish hero, the English page and `llms.txt`, and [publish the site](#public-site). Leave it empty until the demo is live.

### Monitoring

`.github/workflows/uptime.yml` runs on a schedule and on demand. It requests `https://demo.opencovers.dev/health/ready` (expects `"ok":true`), `/health/retention` (the same), `/api/demo/status` (expects `"enabled":true`) and `https://opencovers.dev/`, three tries each, 20 seconds apart. A probe that still fails fails the run, and GitHub emails the repository owner about the failed run. Its cron asks for a run every 15 minutes, but GitHub documents that scheduled runs can be delayed under load, and in practice the delay is large: from 2026-11-24 to 2026-12-22 the median gap between scheduled runs was about 8 hours and the longest 26 hours. An outage can go unnoticed that long, so use an external monitor where that matters. GitHub also documents that scheduled workflows in a public repository are disabled after 60 days without repository activity. It reports up or down only. It keeps no metrics and no logs, and of what happens inside the API it sees only what `/health/retention` says. A fork probes nothing, because the job runs only in the project's repository.

`GET /health` says the API process is up. `GET /health/ready` says it can serve: the database answers within 2 seconds, holds the newest migration of the running release and accepts writes. It answers `200` `{"ok":true}` or `503` `{"ok":false}`, is public, and asks the database once every 2 seconds at most. Point a monitor at it, have it require `200` and `"ok":true` in the body, and give it no trailing slash: `/health/ready/` answers `200` with the staff app. Compose's health check reads `/health`, so a database that is down does not mark the API unhealthy.

`GET /health/retention` says whether the hourly retention job is working. It is public, and its body is only `{"ok":true}` or `{"ok":false}`. It answers `503` when the last pass had a failed step or threw, or when no pass has finished for more than three hours, counted from the API's start until the first one does. Otherwise it answers `200`, on a freshly started API too. The API's log says what failed (`retention step failed`, `retention failed`). The status lives in memory, with the limits listed in [known gaps](known-gaps.md). On your own instance, point a monitor at `https://your-domain/health/retention` and have it require `200` and `"ok":true`: a proxy that does not forward the path may answer `200` with the staff app.

## Behind a Cloudflare Tunnel

`compose.tunnel.yaml` runs an instance of your own on a machine whose ports 80 and 443 are taken or closed, behind a Cloudflare Tunnel with two host names, one for the staff app and one for the guest booking widget. Cloudflare reads the traffic in clear, so use it for invented data only. An instance with real guest data runs `compose.prod.yaml` on its own server, with nothing in front. Read what you lose in [ADR-0034](adr/0034-own-instance-behind-a-tunnel.md) first. In short:

- Each visitor has its own rate-limit budget only while Cloudflare names the visitor in `Cf-Connecting-Ip`. Step 4 lists the settings that would break it.
- Cloudflare reads all traffic in clear, passwords and API keys included.
- A guest search puts a name, email or phone in the address: see [Guest searches and proxy logs](#guest-searches-and-proxy-logs).
- Whatever you type about guests, allergies included (`DIETARY=on`), crosses Cloudflare in clear too. `DIETARY` stays `off` unless you set it in `.env.tunnel`.

It builds on `compose.prod.yaml` and changes this:

| | |
| --- | --- |
| Project | `opencovers-tunnel`, with its own containers, networks, volumes and images. |
| Ports | None published. `cloudflared` connects out. |
| Path of a request | Cloudflare (HTTPS), `cloudflared`, `web` (Caddy, plain HTTP on port 80), `api`. `cloudflared` shares a network with `web` only. |
| Two names | The staff name (`PUBLIC_URL`) serves the staff app and the API, and answers `404` to `/w/*`, `/r` and `/v1/public/*`. The widget name (`WIDGET_ADDRESS`) serves only `/w/*`, `/r`, `/r/waitlist`, `/favicon.ico` and `/v1/public/*`, and answers `404` to the staff app and the rest of the API. Caddy tells them apart by host. |
| Visitor address | Caddy runs the shipped `apps/web/Caddyfile`, which imports `compose.tunnel.Caddyfile` into its global block: `Cf-Connecting-Ip` is trusted from `cloudflared`'s fixed address, `10.213.34.2`, and from no other. It holds for both names. The API gets that address in `X-Forwarded-For` and counts rate limits, and the booking proof of work, per visitor. |
| Fixed settings | `SITE_ADDRESS=:80`, no demo mode, `API_UPSTREAM`, `CADDY_GLOBAL_OPTIONS` and `TUNNEL_HOP`. |
| Required in `.env.tunnel` | `PUBLIC_URL`, `WIDGET_ADDRESS` (the widget's host name, bare, such as `book-restaurante.example.com`, and not the host of `PUBLIC_URL`), `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`, `BLOCKLIST_KEY`, `TUNNEL_TOKEN`, and `BLOCKING_PUBLIC_KEY` (see [Blocking key](#blocking-key)) or `BLOCKING=off`. |
| Optional in `.env.tunnel` | `DIETARY`: `off` (default) or `on` ([ADR-0027](adr/0027-allergies-and-dietary-needs.md)); any other value stops the API at startup. The other variables of `compose.prod.yaml` still apply, except the fixed ones, `SITE_ADDRESS`, `HTTP_PORT` and `HTTPS_PORT`. |

`.env.tunnel.example` lists every variable.

The stack was rehearsed on a development machine with an HTTPS proxy standing in for Cloudflare. It has not run behind a real tunnel. The dashboard names below come from Cloudflare's documentation on 2026-12-02 and were not tried. You need Docker with a Compose plugin that knows the `!reset` tag (checked with 2.40.3) and a domain whose zone is on Cloudflare.

1. Clone into a directory of its own, never one that another stack deploys from, and check out the commit you want to run. Write the env file:

   ```sh
   git clone https://github.com/David-Cabeza/OpenCovers.git opencovers-tunnel
   cd opencovers-tunnel
   git checkout --detach COMMIT
   (umask 077 && cat > .env.tunnel <<EOF
   PUBLIC_URL=https://app.example.com
   WIDGET_ADDRESS=book-app.example.com
   POSTGRES_PASSWORD=$(openssl rand -hex 16)
   BETTER_AUTH_SECRET=$(openssl rand -base64 32)
   BLOCKLIST_KEY=$(openssl rand -base64 32)
   BLOCKING=off
   TUNNEL_TOKEN=
   EOF
   )
   ```

   Set `PUBLIC_URL` to the exact `https://` origin people will type, with no path. Set `WIDGET_ADDRESS` to the host name guests will use, with no scheme and no path, different from the host of `PUBLIC_URL`. Keep it to one label under your domain (`book-app.example.com`): Cloudflare's free certificate covers `*.example.com` and not `book.app.example.com`, and a browser would refuse the second. Add `DIETARY=on` to try allergies and diets, with invented data. `BLOCKING=off` is for invented data, which is all this stack is for. To try blocking, replace that line with `BLOCKING_PUBLIC_KEY` ([Blocking key](#blocking-key)).

2. In the Cloudflare dashboard, open Networking, Tunnels, and create a tunnel. It shows a command that installs `cloudflared`. Do not run it. Copy only the token in it, the long string that starts with `eyJ`, into `TUNNEL_TOKEN` with an editor. Treat it as a secret.

3. Start the stack, and check that no line of the list shows a port published on the host (an address followed by `->`):

   ```sh
   dc="docker compose --env-file .env.tunnel -f compose.tunnel.yaml"
   $dc up -d --build --wait
   $dc ps
   ```

   Use `compose.tunnel.yaml` alone. With `-f compose.prod.yaml` after it, ports 80 and 443 are published again.

4. Make Cloudflare redirect `http://` to `https://` for both names, because Caddy no longer does (SSL/TLS, Edge Certificates, Always Use HTTPS). The widget must be reached over HTTPS: a browser runs the booking proof of work only there. Add no cache rule for either name, and leave off features that inject scripts into pages, which Caddy's `Content-Security-Policy` blocks. Keep the visitor's address in `Cf-Connecting-Ip`: leave the managed transform "Remove visitor IP headers" off, keep Pseudo IPv4 off, and route no Worker on either name. The first makes every visitor share `cloudflared`'s budget. The second gives each IPv6 address a budget, not each `/48`. A Worker can set the header to any value.

5. Add two routes to the tunnel: Routes, Add route, Published application, once for each name. First the host name of `PUBLIC_URL`, then the host name of `WIDGET_ADDRESS`, each with the service URL `http://web:80`. Cloudflare creates the DNS record of each. Both go to Caddy, which serves the staff app on one and the guest widget on the other. Add no route to anything else.

6. Open the address and sign up at once. Both names are public now, and the first account owns the instance ([Sign-up control](#sign-up-control)). If sign-up is refused as closed before you made your account, someone else made one. Run `$dc down -v`, then start again.

7. Create the venue with its time zone, tables and services, turn on **Accepting reservations** in Settings (it needs a notice address), and create a `write` key. Then check from another machine, with Node.js 22.9 or newer and this repository. The script books and cancels one reservation and leaves a guest record. It expects `Europe/Madrid` unless `OPENCOVERS_TIMEZONE` says otherwise.

   ```sh
   curl -fsS https://app.example.com/health
   read -rs OPENCOVERS_API_KEY && export OPENCOVERS_API_KEY   # paste the key, it is not echoed
   OPENCOVERS_BASE_URL=https://app.example.com node scripts/smoke.mjs
   # the guest side: the widget name reaches the API, the staff name answers 404 to the same path
   curl -s -o /dev/null -w '%{http_code}\n' https://book-app.example.com/v1/public/BOOKING_KEY   # 200
   curl -s -o /dev/null -w '%{http_code}\n' https://app.example.com/v1/public/BOOKING_KEY        # 404
   ```

Day to day, with `dc` as above:

- **Update.** Nothing redeploys this stack. Back up first, then `git fetch origin`, `git checkout --detach COMMIT`, `$dc build`, `$dc up -d --no-build --wait api` and `$dc up -d --no-build --wait`. The API goes first, so Caddy is not stopped while it holds requests ([ADR-0057](adr/0057-readiness-and-graceful-shutdown.md)).
- **Sign-in or sign-up answers `429`, shown as "Too many attempts" in the staff app.** The budget of your address is spent. Wait for the window to end, 15 minutes for sign-in and an hour for sign-up, or run `$dc restart api`, which clears every counter. If visitors from different places get `429` together, Cloudflare stopped sending `Cf-Connecting-Ip` (step 4). `RATE_LIMIT_AUTH` and the other budgets in `.env.tunnel` raise the limit for every address, attackers included.
- **`up` says the pool overlaps with another network.** Another network on the machine uses `10.213.34.0/28`. Change the subnet, the `ip_range` and `x-tunnel-hop` in `compose.tunnel.yaml` together, keeping the hop inside the subnet and outside the range.
- **Backups.** None are built in. The commands in the [hardening guide](hardening.md#backups) work with `$dc` in place of `oc`.
- **Take it down.** Delete the route and the tunnel in Cloudflare. `$dc down` keeps the data, and `$dc down -v` deletes it.

## Public site

The project's site is built by `.github/workflows/publish-site.yml` and served by GitHub Pages at **opencovers.dev**. A merge does not publish it. The owner publishes one commit of `main` at a time ([ADR-0061](adr/0061-the-owner-publishes-the-site.md)). The `CNAME` file in `apps/site/public/` pins the custom domain. A fork has no need for this workflow. Build with `pnpm --filter @opencovers/site build` and serve `apps/site/dist` wherever you like.

### Publish the site

Each push to `main` runs `publish-site`, which builds the site and writes in the run's summary, in Spanish, everything that would change compared with what is published. It compares the two builds file by file:

- Every text that is added, changed, removed or moved, in all languages, with how many times and on which pages. That includes descriptions, image and link addresses, structured data, `llms.txt`, and the words and numbers inside the scripts.
- Every file that changes, at the end. When a file has a change that no text explains, such as a tag, a style or an image, the list says "cambia y no sé decir qué" next to its name. Images and videos have links to open both versions.

The build names some files after their content, as in `story-DkP3x9aB.js`. The list writes that part of the name as `[hash]`, also where a page or a script cites the file. A change in that part alone is the only difference it leaves out, because the file it names is compared too. In the path of a file `[hash]` is normal. In any other address or in a sentence it is not: reject the run and ask. Both versions are filled in with the legal details of now, so a new value in the [`site-legal` environment](#legal-details) does not show.

The list is there to catch slips and to let the owner read the texts before they go out. It is not what stops code written to do harm: that is the work of the review of each pull request ([Who merges](collaboration-security.md#who-merges)).

1. Start a run on the commit to publish. Actions, `publish-site`, **Run workflow**, branch `main`, and the full SHA of the commit. Or `gh workflow run publish-site.yml -f commit=SHA`. Do it from the owner's account: a run that another account started is refused. This step publishes nothing.
2. Open the run. When `list` ends, read the list in the summary of that job. No other job writes one: if another shows a list, reject the run.
3. **Review deployments**, tick `github-pages`, then **Approve and deploy**, or **Reject**. This is the act that publishes. A run nobody answers expires after 30 days.

| Case | What happens |
| --- | --- |
| Several merges since the last publication | One run on the newest commit publishes them all, and its list covers them all. |
| A commit that is no longer the newest | Give its SHA. The list and the site stop at that commit. |
| A run waits and a new one starts | The new one cancels it and takes its place. A run that is already publishing is not touched. |
| An old run still waits, because the cancellation failed | It blocks nothing. Open it, **Review deployments**, `github-pages`, **Reject**. |
| A run is approved after another one published | Its list was made against a site that is gone. It refuses to publish and asks for a new run. |
| Two runs are approved at once | The one that finds the other publishing refuses, and asks for a new run. |
| Another account starts the run, or runs it again | It is refused. Start a new one from the owner's account. |
| Another account adds or changes a deployment record of the site | It does not count. The published commit is read only from what the owner's account recorded. If that cannot be read, the run fails and publishes nothing. |
| The build fails | There is nothing to approve. The published site stays as it was. |
| Go back to the previous version | Give the SHA that was published before. The list says it is a step back and shows the sentences that return. The previous SHAs are in the names of the earlier runs. |

To see the list on your machine, without publishing:

```sh
dir=$(mktemp -d)
bash apps/site/scripts/release.sh prepare "$(bash apps/site/scripts/release.sh published)" "$(git rev-parse HEAD)" "$dir"
cat "$dir/summary.md"
```

### Legal details

`list` fills the three tokens of the legal pages, in both versions and before it compares them, from the secrets of the `site-legal` environment, which only the owner can change: `SITE_LEGAL_NAME`, `SITE_LEGAL_TAX_ID` and `SITE_LEGAL_ADDRESS`. If any file is left with a token in it, the run fails and there is nothing to approve. Each version is built in a job of its own without these details, and so is a pull request, which lists its texts with the tokens in place. Only runs on `main` use the environment, so its deployment branch can be `main` alone. To change a value, type it again in Settings, Environments, `site-legal`, and [publish the site](#publish-the-site).

Before it fills anything in, `list` checks that `SITE_LEGAL_TAX_ID` is a NIF: eight digits and their control letter, in capitals, with no space, hyphen or line break. It accepts no other tax id, such as a NIE or a company's. The check runs from `main`, so it also covers an earlier commit. A pull request has no legal details and skips it.

If a run stops with "SITE_LEGAL_TAX_ID is not a valid NIF", there is nothing to approve and the published site stays as it was. The message does not show the value or say what is wrong with it, because the logs are public. The owner types the NIF again in `site-legal`, reading it from the document itself, and starts a new run. Do not run again one from before this check: GitHub repeats it with the scripts of its day.

The check does not know whose NIF it is. A valid one that belongs to somebody else passes. It does not check the name or the address either.

The environment and its secrets have to exist before a workflow that uses them reaches `main`.

### Turn publishing on

Once, by the owner, in this order:

1. **The setting, first.** In the repository settings, Environments, `github-pages`:
   - Tick **Required reviewers** and add `David-Cabeza`.
   - Leave **Prevent self-review** unticked. Agents start runs with the owner's account, so with it ticked nobody could approve them.
   - Untick **Allow administrators to bypass configured protection rules**.
   - Leave **Deployment branches and tags** as it is, `main` only.
   - Press **Save protection rules**, reload the page and check that all of it is still there.
2. **Then merge the pull request that brings this workflow.** A merge between the two steps leaves a run of the old workflow waiting. It publishes nothing.
3. **Reject any run that waits from before.** In Actions, open the workflow that published the site until then and reject each run that says "Waiting". Those runs have no list.

The setting goes first because of the runs that already exist. GitHub lets anyone with write access run one again for 30 days, with the workflow of its day, and the old workflow asks nobody. Without the setting, running one of those again publishes its commit without approval, even after the merge. With the setting it waits like the rest: reject it. The runs of the new workflow do not depend on the order, because they refuse to publish without an approval.

### What the approval stops

With the setting on, it stops a merge, a started run, a run that another account started, an old run started again, a run on another branch and an old list from reaching the site. If the reviewer rule is removed later, the new workflow stops publishing too.

It does not stop an agent that sets out to publish. Agents use the owner's account, so GitHub cannot tell them apart. With that account's token an agent can approve a waiting run through the API, change the environment's rules, or push a workflow of its own that publishes under another environment name, which the [deploy action](https://github.com/actions/deploy-pages#security-considerations) allows (we have not tried it). For those three the only barrier is the rule in [Rules for AI agents](collaboration-security.md#hard-rules). A real barrier needs agents to work from their own GitHub account, without the administrator role and with no access to the owner's session or tokens. That closes the first two. The third would still depend on the review of changes to `.github/`.

Three public texts do not pass through here: the demo (sign-in page, notices, booking widget and emails), which still deploys on each merge (the owner accepted it, [with a condition](adr/0061-the-owner-publishes-the-site.md#the-demo)), this repository's own files, some of which the site links to on `main`, such as the documents in `docs/legal`, and the package pages on npm and the MCP registry.

### Domain

DNS for the project's apex domain, for reference:

- `opencovers.dev` has four A records: `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`.
- `www.opencovers.dev` is a CNAME to `David-Cabeza.github.io`.

## Environment

The API reads these variables regardless of host:

| Variable | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | yes | `postgres://…` connection string. |
| `BETTER_AUTH_SECRET` | yes | `openssl rand -base64 32`. With `NODE_ENV=production`, which the API image sets, the API refuses to start when it is unset, empty or the public development value. |
| `BLOCKLIST_KEY` | yes | `openssl rand -base64 32`, a different value. With `NODE_ENV=production` the API refuses to start without it. Outside production a development value is used. |
| `BETTER_AUTH_URL` | yes | Public base URL of the API. |
| `TRUSTED_ORIGINS` | yes | Comma-separated origins allowed to call auth and to send cookie-authenticated writes (the staff app origin). |
| `SIGNUP` | no | `open` (default), `first-user` or `closed`. See Sign-up control. |
| `RATE_LIMIT` | no | `on` or `off`. Default `on` in `compose.prod.yaml`. See Rate limiting. |
| `TRUST_PROXY` | no | `false` (default) or `true`. See Rate limiting. |
| `RATE_LIMIT_AUTH`, `RATE_LIMIT_AUTH_READ`, `RATE_LIMIT_SIGNUP`, `RATE_LIMIT_INVITATION`, `RATE_LIMIT_VENUE_CREATION`, `RATE_LIMIT_PUBLIC_READ`, `RATE_LIMIT_PUBLIC_BOOKING`, `RATE_LIMIT_PUBLIC_RESEND`, `RATE_LIMIT_PUBLIC_VENUE`, `RATE_LIMIT_PUBLIC_SELF_SERVICE`, `RATE_LIMIT_PUBLIC_DAYS` | no | Budgets as `max/window`, such as `30/15m`. See Rate limiting. |
| `MCP_REMOTE` | no | `experimental` or `off` (default). `on` is refused until the `/mcp` endpoint is built, so the API does not start with it. Experimental, the API runs the OAuth authorization server only (ADR-0014), and Caddy forwards `/mcp` and the OAuth metadata to it. The `/mcp` endpoint does not exist yet (issue #67, parts 2 and 3), so a remote MCP client cannot connect. An authorization request must name a scope and the `/mcp` resource, never skips consent and is refused to an account that is a member of no venue. The API then refuses to start unless `BETTER_AUTH_URL` is `https` and `BETTER_AUTH_SECRET` is set, and refuses `DEMO_MODE=1`. Set it for the `web` service too. |
| `RATE_LIMIT_OAUTH_AUTHORIZE`, `RATE_LIMIT_OAUTH_TOKEN` | no | With `MCP_REMOTE=experimental` only. Budgets as `max/window`. See Rate limiting. |
| `OAUTH_CLIENT_RETENTION_DAYS` | no | With `MCP_REMOTE=experimental` only. Days an OAuth client stored from a metadata document is kept with no token and no consent before the retention job deletes it (default `30`; whole number from 1 up, else the default). Clients an operator registered by hand are kept. |
| `DEMO_MODE` | no | `1` runs the hosted demo, `0` or unset does not. See Hosted demo. |
| `DIETARY` | no | `on` or `off` (default). Any other value stops the API at startup. On, reservations take allergies and diets (ADR-0027, C82). It is health data: do not turn it on for real guests before the legal review. `compose.demo.yaml` defaults it to `on`, for invented data only; every other stack defaults to `off`. Off, stored values are kept and hidden, the API logs at startup how many reservations hold one, and a venue's config reads `dietaryValuesHidden: true` while a current or upcoming booking holds one. |
| `BLOCKING` | no | `on` (default) or `off`. Any other value stops the API at startup. On, the engine seals the guest values that erasure and retention clear and keeps them for the venue's `blockingYears`, for Spain's LOPDGDD art. 32 (ADR-0045, C136). Set `off` where the law does not ask for it. `DEMO_MODE=1` seals nothing whatever it says. |
| `BLOCKING_PUBLIC_KEY` | with `BLOCKING` on in production | The public half of an X25519 key pair, base64 of its DER encoding. See Blocking key. With `BLOCKING` on and `NODE_ENV=production` the API refuses to start without it, or with a value that is not such a key, unless `DEMO_MODE=1`. Outside production a development pair stands in, whose private half is in the source, so nothing it seals is protected. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | no | Demo mode only. Both or neither. See Hosted demo. |
| `DEMO_MAX_RESERVATIONS`, `DEMO_MAX_RESERVATION_ROWS`, `DEMO_MAX_GUESTS`, `DEMO_MAX_WAITLIST`, `DEMO_MAX_TABLES`, `DEMO_MAX_SERVICES`, `DEMO_MAX_FLOOR_ITEMS`, `DEMO_MAX_INVITATIONS`, `DEMO_MAX_API_KEYS`, `DEMO_MAX_BLOCKLIST` | no | Demo mode only. Caps per sandbox, defaults 150, 2000, 300, 60, 40, 8, 40, 20, 10, 50. |
| `DEMO_MAX_RESETS_PER_DAY` | no | Demo mode only. Times one account may reset its demo in 24 hours (default 3). |
| `DEMO_MAX_SANDBOXES`, `DEMO_MAX_NEW_PER_DAY` | no | Demo mode only. Live sandboxes (default 500) and new sandboxes per 24 hours (default 100). |
| `DEMO_PROVISION_CONCURRENCY`, `DEMO_PROVISION_QUEUE` | no | Demo mode only. Builds at once (default 3; with `EXPORT_CONCURRENCY`, at least 3 below the pool) and sign-ins waiting (default 50). |
| `DATABASE_POOL_MAX`, `DATABASE_CONNECTION_TIMEOUT_MS` | no | Database pool size (default 10) and the wait for a free connection before a request fails (default 10000). |
| `DATABASE_LOCK_TIMEOUT_MS`, `DATABASE_STATEMENT_TIMEOUT_MS`, `DATABASE_IDLE_TRANSACTION_TIMEOUT_MS` | no | Milliseconds before the database gives up: waiting for something another request holds (default 10000), running one statement (30000), or sitting idle inside a transaction (30000). Whatever it gives up on is undone. From 1 to 999999, so no limit can be turned off. Migrations are not limited. A connection pooler in front of PostgreSQL must pass these settings on ([ADR-0056](adr/0056-time-limits-and-safe-errors.md)). |
| `EXPORT_CONCURRENCY` | no | Venue exports running at once in the API process (default 2, [ADR-0047](adr/0047-a-venue-exports-everything-it-holds.md)). Each holds one pool connection for up to 10 minutes. A positive integer. The API refuses to start when the exports, plus `DEMO_PROVISION_CONCURRENCY` in demo mode, leave fewer than 3 connections of `DATABASE_POOL_MAX`. |
| `RATE_LIMIT_MAGIC_LINK`, `RATE_LIMIT_MAGIC_LINK_DAY`, `RATE_LIMIT_MAGIC_LINK_IP`, `RATE_LIMIT_DEMO_CHALLENGE` | no | Demo mode only. Magic links per address (default `1/1m`), per address per day (`5/24h`) and per IP (`10/1h`); challenge requests per IP (`60/1h`). Same `max/window` form as the other `RATE_LIMIT_*` variables. |
| `PUBLIC_POW_DIFFICULTY` | no | Proof-of-work bits for a public booking, 0 to 32. Default `12`. `0` turns the proof of work off and keeps the signed challenge. The API logs the effective difficulty at startup, and a warning when it is `0` with `NODE_ENV=production`. See ADR-0017. |
| `PUBLIC_CHALLENGE_SECRET` | no | Signs the public form challenge, at least 32 characters. Default: a random key per process, which is enough for one API process. Set it when several serve the widget. With `NODE_ENV=production` and no value, the API logs a warning at startup. |
| `WIDGET_ADDRESS` | no | The booking widget's host, such as `book.example.com`. Caddy and the API both read it. Unset, a production API serves no widget page. It must not share the staff app's host name. See Booking widget. |
| `LOGO_TAKEDOWN_CONTACT` | no | Where anyone can report an uploaded logo, an email address or a page address (ADR-0042). An instance without it, or without `WIDGET_ADDRESS`, takes no logo upload. Never commit its value. See Venue logo. |
| `WIDGET_DIST` | no | The widget build the API serves. Default: `apps/widget/dist` in the repository, which the image fills. |
