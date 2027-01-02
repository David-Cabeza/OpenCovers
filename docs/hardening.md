# Hardening guide for self-hosters

This guide covers the stack in `compose.prod.yaml`. It states what the code does today and lists what it does not do. OpenCovers is pre-alpha. Read the known gaps before you take real guest data.

All commands run from the repository root. Define a shorthand first:

```sh
alias oc='docker compose -f compose.prod.yaml --env-file .env.prod'
```

## What the stack exposes

| Service | Published to the host | Notes |
| --- | --- | --- |
| `web` (Caddy) | `HTTP_PORT` (80) and `HTTPS_PORT` (443) | The only public entry point. Two site blocks: the staff host (`SITE_ADDRESS`) serves the staff app and proxies `/api/*`, `/v1/*`, `/health`, `/health/ready` and `/health/retention` to the API, and the widget host (`WIDGET_ADDRESS`) serves the guest booking channel. See The public booking channel. |
| `api` | nothing | It publishes no port. It listens on port 3000, which `web` reaches over the compose network, and the server itself can reach the container too. |
| `db` (PostgreSQL 16) | nothing | It publishes no port. `web` shares the compose network with it, and the server itself can reach the container, so the password is what protects it. Data lives in the `pgdata` volume. |

Keep it that way. Do not add `ports:` to `api` or `db`. If you need a database shell, use `oc exec db psql -U opencovers opencovers`.

Open only your SSH port, 80 and 443 on the machine firewall. Port 80 is needed for certificate issuance and the redirect to HTTPS.

### The public booking channel

The guest booking widget has an origin of its own, set by `WIDGET_ADDRESS` (for example `book.example.com`). It is off until you set it. With it unset, the production API serves no widget page and Caddy's widget block listens for `widget.invalid`, a name that never resolves. It must not share a host name with the staff app. The API refuses to start if it does. See [Booking widget](deploy.md#booking-widget) and [ADR-0017](adr/0017-booking-widget-and-self-service-link.md).

What the widget host exposes, with no credentials:

- `/w/{bookingKey}`, the booking page, and `/w/assets/*` and `/w/embed.js`, the widget build. A guest or a bot that knows a booking key can open the page.
- `/r`, the self-service page. The guest's token travels in the URL fragment, so the server never sees it. Self-service calls under `/v1/public/self-service` take that token.
- `/v1/public/*`, the guest API: the widget config, availability, creating a booking, joining the waitlist, resending a lost link, and self-service changes. Every create needs a signed challenge and a proof of work, see Secrets.
- `/favicon.ico`. Every other path answers `404`.

What it does not expose: the staff app, `/api/*`, `/health`, `/health/ready` and `/health/retention`. The staff host answers `/w/*` and `/r` with `404`.

Two limits you should know:

- `/v1/public/*` is not gated by the API. The shipped stack answers it with the same `404` as `/w/*` on the staff host, with or without `WIDGET_ADDRESS`, and forwards it only on the widget host. The Caddyfile run outside Compose with no `WIDGET_ADDRESS` still forwards it on the staff host, and a proxy of your own must block it. The staff origin's session cookie never authorizes these routes, and the same rate limits apply.
- The 404 pages, the widget `Content-Security-Policy` and the frame rules differ per host. See Security headers.

### The one public venue route

`GET /v1/venues/{venueId}/public.jsonld` answers without credentials, and only for a venue whose admin turned the public profile on (off by default). It exposes the venue name, the public address, phone, website, cuisine, price range, optional coordinates, the opening hours from the venue's services (per weekday), and a booking URL. It never exposes `noticeAddress`, emails, keys or guest data. An unknown venue and a venue with the profile off give the same `404`, so the route does not tell a visitor which venue ids exist. It is a `GET`, so ADR-0007 does not rate limit it. It costs two small queries and is cacheable (`ETag`, `max-age=300`), so cache it on your own server if the site is busy. A CDN on this host name would read the staff app's traffic too. CORS allows any origin for `GET`. Turn the profile off to withdraw the data. See [ADR-0012](adr/0012-public-profile-jsonld.md) and [public-profile.md](public-profile.md).

## Secrets

Put secrets in `.env.prod` and nothing else. `.env.prod` is git-ignored and excluded from the Docker build context. Never commit it. Restrict it with `chmod 600 .env.prod`.

| Variable | What it protects | Rule |
| --- | --- | --- |
| `BETTER_AUTH_SECRET` | Staff sessions | Generate with `openssl rand -base64 32`. Compose refuses to start without it. |
| `BLOCKLIST_KEY` | The guest blocklist | Generate with `openssl rand -base64 32`, a different value from `BETTER_AUTH_SECRET`. Compose refuses to start without it. Never store it with a database dump. A dump restored under another key leaves the list inactive. During a rotation, set the old value as `BLOCKLIST_KEY_PREVIOUS`. See [ADR-0018](adr/0018-guest-blocklist.md). |
| `POSTGRES_PASSWORD` | The database | Letters and digits only, because it goes inside the database URL. Compose refuses to start without it. Use a long random value. |
| `PUBLIC_CHALLENGE_SECRET` | The signed challenge every public booking create carries | At least 32 characters, for example `openssl rand -base64 32`. Optional, but set it. Without it each API process signs with a random key, so a restart voids open challenges and a guest mid-form fails once. The API logs a warning under `NODE_ENV=production` when it is unset. `compose.prod.yaml` passes it through, and `.env.prod.example` lists it commented out. A shorter value stops the API at startup. |
| `RESEND_API_KEY` | Outgoing email | Optional. Create a key limited to sending. |
| `RESEND_KEY_ENCRYPTION_KEY` | The Resend key each venue saves | Optional. Generate with `openssl rand -base64 32`. Without it those keys are stored as typed. With it, the API encrypts the stored ones at its next start. Keep a copy away from the database backups: without it, or after going back to a release that does not know it, each venue types its Resend key again. Dumps taken before you set it hold the keys as typed until they expire, so reissue in Resend a key that may have been exposed. To rotate, set the new value, move the old one to `RESEND_KEY_ENCRYPTION_KEY_PREVIOUS` and run `oc up -d api` (`oc restart` does not read `.env.prod` again). Remove the old value once the log says the keys were rewritten and reports none that could not be rewritten or decrypted. A dump taken before the rotation needs the old value again. See [ADR-0055](adr/0055-encrypt-venue-resend-keys.md). |

If you run the API without Docker, `BETTER_AUTH_SECRET` and `BLOCKLIST_KEY` fall back to fixed development values that are public in the source. Anyone can forge sessions, or test contacts against a dump of the blocklist, if they are left in place. Always set both.

`PUBLIC_POW_DIFFICULTY` is not a secret. It sets the proof of work on a public booking create, in leading zero bits from 0 to 32 (default 12). Do not set it to `0` in production. The API logs a warning when it is `0`, and only the signature and a 3-second minimum fill time remain.

Webhook signing secrets are generated per endpoint by the API. They are returned once, when the endpoint is created.

## Domain and HTTPS

Set `SITE_ADDRESS=app.example.com` and `PUBLIC_URL=https://app.example.com` in `.env.prod`. Caddy then requests and renews a certificate on its own. Certificates are stored in the `caddy_data` volume, so keep that volume across restarts.

`PUBLIC_URL` feeds both `BETTER_AUTH_URL` and `TRUSTED_ORIGINS`. Auth requests from any other origin are refused. Set it to the exact `https://` origin users type.

To serve guests, also set `WIDGET_ADDRESS=book.example.com`, a second real domain with its own DNS record. Caddy gets a certificate for it the same way. Browsers run the widget's proof of work only over HTTPS (or on `localhost`), so on plain HTTP the widget cannot book. A venue's own site must be in that venue's `allowedOrigins` to frame the widget.

The project has not yet verified automatic HTTPS on a real domain. Check it yourself after the first deploy, see the checklist at the end.

## Reverse proxy and client IP

Caddy is the only proxy in front of the API. Its `reverse_proxy` directive replaces any client `X-Forwarded-For` with the address it sees (measured with Caddy 2.11 and `apps/web/Caddyfile`). The API reads that header for two things, the rate limits and the address it stores with each staff session, and only when `TRUST_PROXY=true`. `compose.prod.yaml` sets it. With it off, the limits use the socket address and sessions store no address. See [Rate limiting](deploy.md#rate-limiting) and [ADR-0007](adr/0007-rate-limiting.md).

- Keep `TRUST_PROXY=true` with the stack as shipped. With it off, every client shares Caddy's address, so one abuser can refuse everyone's sign-in until the window ends. The API logs a warning when it sees the header in that state.
- If the API is ever reachable without Caddy, `TRUST_PROXY=true` lets a client pick its own address. It can dodge its limit, or spend another address's budget. Do not publish the `api` port.
- A proxy or CDN in front of Caddy loses per-client limits. Caddy then sees the proxy's address, so all clients behind it share a budget, and one stranger can spend it for everyone. One such setup is documented, for instances that hold invented data only, because Cloudflare reads the traffic: the [Cloudflare Tunnel stack](deploy.md#behind-a-cloudflare-tunnel) (`compose.tunnel.yaml`, [ADR-0034](adr/0034-own-instance-behind-a-tunnel.md)). It brings per-client limits back by trusting `Cf-Connecting-Ip` from `cloudflared`'s fixed address only. It serves two names, the staff host and the guest widget host, from one Caddy server, so the one trusted hop decides the visitor's address for both and the guest API's limits and proof-of-work budget are per visitor on the widget name too. Both names go to `http://web:80`, and `cloudflared` reaches nothing else. Any other sender, the host and the stack's own containers included, is counted by its own address whatever headers it sends. That rests on Cloudflare setting the header to the visitor's address, which its documentation says and which was not tested against Cloudflare. This guide and its checklist do not cover the stack, and Cloudflare reads its traffic in clear, so it does not hold real guests' data ([ADR-0034](adr/0034-own-instance-behind-a-tunnel.md), amendment of 2026-12-27). Any other proxy or CDN in front of Caddy is not supported.

## Authentication and access

- Staff sign in with email and password through Better Auth. Sessions are cookies signed with `BETTER_AUTH_SECRET`.
- The `SIGNUP` variable decides who can create a staff account. The API enforces it for every client of `/api/auth/*`. A refused attempt returns `403` with the code `SIGNUP_CLOSED`.
  - `open`: anyone can sign up. This is the default when `SIGNUP` is unset, so `pnpm dev` needs no environment.
  - `first-user`: only the first account can sign up. After that every attempt is refused.
  - `closed`: nobody can sign up.
- `compose.prod.yaml` defaults to `first-user`. Any other value stops the API at startup. See [Sign-up control](deploy.md#sign-up-control) and [ADR-0005](adr/0005-signup-control.md).
- Agents and integrations use API keys sent in the `apikey` header. The API stores only the SHA-256 hash of each key.
- Roles are `read`, `write` and `admin`. A `read` key cannot call a write method. Configuration, tables, services, keys, guest merges and the floor plan require `admin`.
- `POST /v1/venues` follows `SIGNUP`. Under `first-user` and `closed` only the owner can create a venue, and an invited account cannot. API keys never can. See [Who can create a venue](deploy.md#who-can-create-a-venue).
- Staff are added with invitations. An invitation is single use, expires, and its token is shown once and stored only as a hash. Only a venue `admin` with a staff session creates one. Redemption attempts are rate limited per address (see known gap 2), and the staff app redeems from an invite link whose token sits in the URL fragment, so no server log sees it.
- A venue `admin` with a staff session lists the venue's members and removes one. A key does not, whatever its role. A removed person loses access to that venue on their next request. A venue always keeps one `admin`, under concurrent requests too, enforced by a row lock in the API. Direct SQL on `venue_memberships` is not covered by that rule. In the same transaction, removal revokes the API keys the person made in that venue, revokes their sessions when it was their last membership, and flags the webhook endpoints they made without deleting them. An `admin` session also changes a member's role (never a key), under the same lock, and the venue creator can hand the creator mark to another account with no SQL. Invitations, removals, role changes and creator transfers are written to an id-only audit log that an `admin` reads. See [Seeing and removing staff](deploy.md#seeing-and-removing-staff), [ADR-0009](adr/0009-venue-members.md), [ADR-0010](adr/0010-membership-audit.md), [ADR-0011](adr/0011-member-removal-revocation.md) and [ADR-0016](adr/0016-member-roles-and-creator-transfer.md).
- A key is granted to specific venues, or to every venue with the grant `*`. A request for a venue the key does not hold returns not found.
- `GET`, `POST` and `DELETE /v1/auth/keys` list, make and revoke keys for every venue, so they take only an `admin` key that holds the grant `*`. An `admin` key granted named venues gets `403 forbidden` there, and manages its own venues' keys through `/v1/venues/{venueId}/keys`. Hand out an all-venues `admin` key only to whoever runs the instance.
- Give each agent the lowest role that works. The venue keys endpoint accepts only `read` and `write`.

### Rotate an API key

1. Create the new key in the staff app under Setup, API keys. It is the same as `POST /v1/venues/{venueId}/keys` with a `key`, a `principal` and a `role`.
2. Switch the integration to the new key.
3. Revoke the old one in the same screen. It is the same as `DELETE /v1/venues/{venueId}/keys` with the old key's `hash`.

Generate keys with at least 32 random bytes, for example `openssl rand -base64 32`. The API refuses a new key shorter than 32 characters, longer than 256, or with a space or a character outside visible ASCII, and refuses a key sent in the query string. A key registered before that rule keeps working until you revoke it. A key value is registered once: registering it again with another `principal` or `role` fails with `key_conflict` and changes nothing.

### Rotate `BETTER_AUTH_SECRET`

1. Back up the database.
2. Put a new value in `.env.prod`.
3. Run `oc up -d api`.

Sessions signed with the old secret stop validating, so every staff member signs in again. This follows from how signed cookies work. It has not been tested in this repository.

### Rotate the database password

The `postgres` image reads `POSTGRES_PASSWORD` only when it first creates the data directory. Changing `.env.prod` alone does not change the password. Do both:

```sh
oc exec db psql -U opencovers -d opencovers -c "ALTER USER opencovers PASSWORD 'NEWPASSWORD'"
# edit POSTGRES_PASSWORD in .env.prod to the same value
oc up -d api
```

## Backups

The database holds everything. `scripts/backup.sh` dumps it, encrypts the dump with `age` to public keys only, checks the file, copies it off the machine if you ask, and deletes encrypted dumps older than 30 days. The server never holds a key that can read its own backups. It needs only `age` (`apt install age`), and `rclone` if you copy off the machine.

**Two keys, kept apart.** The dump key opens backups. The [blocking key](#blocked-data) opens sealed guest data. They are different pairs, and each private half lives in a password manager and on no production server. Someone who holds the dump key reads every guest in every dump, so do not reuse the blocking key for it.

Set up once:

```sh
age-keygen -o dump-private.key        # prints the public key (age1...). Keep the file off the server.
mkdir -p /etc/opencovers /var/backups/opencovers
echo 'age1...the public key...' > /etc/opencovers/backup-recipients.txt   # one public key per line; add a second person's key to let them restore
```

Run it by hand to check:

```sh
cd /srv/opencovers
scripts/backup.sh -f compose.prod.yaml -e .env.prod -r /etc/opencovers/backup-recipients.txt -d /var/backups/opencovers
```

It writes `opencovers-YYYY-MM-DDTHHMM.dump.age` (UTC; a second dump in the same minute takes the seconds too, so it replaces nothing) and logs file names, sizes and counts, never data. The plaintext dump goes through a pipe into `age` and is never written to disk. A failure at any step exits non-zero with a message, and no partial file is left behind. The check is that the file is not empty and starts with the age header. With `BACKUP_VERIFY_IDENTITY=/path/to/dump-private.key` set on a machine that may read backups, it also decrypts the dump and lists it with `pg_restore --list`.

A run that does everything, the off-machine copy and the rotation included, ends by writing `.last-good` in the same directory: when it began, in seconds and in words (UTC), and the name of its file. A failed run leaves the mark of the last good one as it was. `scripts/instalar.sh` reads it, and warns when it is over 24 hours old, missing or cannot be read. `BACKUP_MARK=0` writes none: `update.sh` and `instalar.sh` set it, because the dump of an update does not show that the hourly ones work.

| Variable | Meaning |
| --- | --- |
| `BACKUP_RETENTION_DAYS` | Days to keep encrypted dumps, local and remote. Default 30. The script refuses more than 30 unless `BACKUP_ALLOW_LONG_RETENTION=1`, because the rotation is what bounds how long an erased value survives in a backup ([ADR-0045](adr/0045-erased-data-is-blocked-before-it-is-destroyed.md), decision 10). Write the reason in the venue's register if you override it. |
| `BACKUP_REMOTE` | Off-machine copy: `rclone:REMOTE:PATH` or `scp:USER@HOST:PATH`. The remote copy is rotated with the same retention. |
| `BACKUP_VERIFY_IDENTITY` | Optional, see above. |
| `BACKUP_PING_OK_URL`, `BACKUP_PING_FAIL_URL` | Optional. Addresses the script calls with a plain `GET` when a run succeeds or fails, for any dead-man's-switch monitor. Nothing is sent and the address is never logged. A call that fails does not fail the backup. Set them in a file only root reads (`EnvironmentFile=` in the timer's service): whoever has the address can report a success that did not happen. |

**Off-machine copy, Hetzner Storage Box over SFTP.** Run `rclone config` once as the user that runs the backup, make a remote named `storagebox` of type `sftp` with host `uXXXXXX.your-storagebox.de`, port `23` and an SSH key, and set `BACKUP_REMOTE=rclone:storagebox:opencovers`. The credentials stay in rclone's own config file, never in this repository or in `.env.prod`. The `scp:` form needs a shell on the remote for the rotation (`find`), which a Storage Box does not give, so use rclone there.

**Every hour (at most 1 hour of data loss).** The targets are to lose at most 1 hour of data and to restore within 30 minutes. The hourly schedule gives the first only while every run succeeds and, if the machine is lost, only for dumps that left it, so set `BACKUP_REMOTE`. With 30 days of retention that is about 720 dumps: check the disk they need. A systemd timer, in `/etc/systemd/system/opencovers-backup.service`:

```ini
[Service]
Type=oneshot
WorkingDirectory=/srv/opencovers
Environment=BACKUP_REMOTE=rclone:storagebox:opencovers
ExecStart=/srv/opencovers/scripts/backup.sh -f compose.prod.yaml -e .env.prod -r /etc/opencovers/backup-recipients.txt -d /var/backups/opencovers
```

and `/etc/systemd/system/opencovers-backup.timer`:

```ini
[Timer]
OnCalendar=hourly
Persistent=true

[Install]
WantedBy=timers.target
```

Then `systemctl enable --now opencovers-backup.timer`, and read the outcome with `journalctl -u opencovers-backup`. The same with cron:

```
0 * * * * cd /srv/opencovers && BACKUP_REMOTE=rclone:storagebox:opencovers scripts/backup.sh -f compose.prod.yaml -e .env.prod -r /etc/opencovers/backup-recipients.txt -d /var/backups/opencovers >> /var/log/opencovers-backup.log 2>&1
```

Nothing alerts you when a run fails unless you set `BACKUP_PING_FAIL_URL` and `BACKUP_PING_OK_URL` (table above). Give the monitor the success address with a grace period, so that a run that never happens is noticed too. `scripts/backup-setup.sh` installs the timer, the addresses and the Storage Box remote on an Ubuntu server; [instalar.md](instalar.md) (in Spanish) is the step by step guide around it. An update with `scripts/instalar.sh` leaves its own dump in `/var/backups/opencovers-actualizaciones`, and `opencovers-copias.timer` deletes the ones there after 30 days. It touches no other folder. Restore one with `scripts/restore.sh -i`, like any other.

Manual fallback, with no script and no encryption (encrypt the file yourself before it leaves the machine):

```sh
oc exec -T db pg_dump -U opencovers -Fc opencovers > "opencovers-$(date +%F).dump"
```

Erasure and retention in the API do not reach into old dumps, so the 30-day rotation is the legal reason for the retention above. Sealed rows stay sealed inside a dump: the blocking private key is not in it.

Also back up `.env.prod` separately, in a password manager or secret store. Without `BETTER_AUTH_SECRET` the restored stack still works, but all sessions are invalid. Without `POSTGRES_PASSWORD` a fresh database must be initialized.

The `caddy_data` volume holds certificates. Caddy can issue new ones, so backing it up is optional.

### Restore

Rehearse this on a spare machine with the database running (`oc up -d --wait db` is enough), before you need it. `scripts/restore.sh` decrypts into a pipe and restores with `pg_restore`. The private key is read from a file, or from standard input with `-k -`, and is never copied.

**On a server set up with [instalar.md](instalar.md)**, become root before anything else: only root reads `.env.prod` and the copies there. Without it, the list of copies says `No such file or directory` even when there are some, and the block below stops with `Permission denied`, with nothing touched or stopped.

```sh
sudo -i
```

Then, in the shell that opens, go to the checkout. `oc` is a short name for this instance's `docker compose`, used by every command below. It lasts until you close the shell. Anywhere else, run the second line from your checkout.

```sh
cd /srv/opencovers
alias oc='docker compose -f compose.prod.yaml --env-file .env.prod'
```

**Look first which `restore.sh` the server has.** This page can be newer than the server. An old script can delete the live database before it reads the copy, so with a cut file you lose both, and none of them closes [the access that the copy brings back](#access-after-a-restore). Look also after you go back to an earlier release, which brings its own script.

```sh
grep -q 'ACCESS IS CLOSED' scripts/restore.sh && echo 'NEW: go on' || echo 'OLD: do not use -L yet'
```

If it says `OLD`, do one of these and look again:

- **Bring only the new script**, the quick way when the service is down. It works on a server that is not updated.

  ```sh
  git fetch https://github.com/David-Cabeza/OpenCovers.git main &&
  git show FETCH_HEAD:scripts/restore.sh > scripts/restore.sh
  ```

  When the restore is over, put back the one of your release with `git checkout -- scripts/restore.sh`. An update refuses a checkout with changes.
- **Update the instance**, when it still works: [Updating a pinned instance](deploy.md#updating-a-pinned-instance).

**Choose the copy.** The hourly ones are in `/var/backups/opencovers`, and the one made before each update in `/var/backups/opencovers-actualizaciones`, or in the directory you gave `update.sh`. The name says when it was made, in UTC. Take the newest one from before the problem. If the problem is that somebody got into the server, read [A copy you cannot trust](#a-copy-you-cannot-trust) first:

```sh
ls -l /var/backups/opencovers*/*.dump.age
```

If the server has none, bring those of the last 3 hours from the Storage Box. For an older one, write more time, as in `--max-age 2d`. `RCLONE_CONFIG` is where [instalar.md](instalar.md) leaves the access to the Storage Box. If you set up `rclone` yourself, leave that word out:

```sh
RCLONE_CONFIG=/etc/opencovers/rclone.conf rclone copy storagebox:opencovers /var/backups/opencovers --max-age 3h
```

**Bring the private key**, the `AGE-SECRET-KEY-1...` line in your password manager. This is the only time it goes to the server. Paste this command and press Enter, then paste that line, which is not shown, and press Enter. If you paste the whole note, with the public key too, it takes only the private one, and nothing of it reaches the history of the shell. It is kept in memory, not on the disk:

```sh
( umask 077; line=
  until [[ $line =~ AGE-SECRET-KEY-1[0-9A-Z]+ ]]; do read -rsp 'Private key: ' line || exit; done
  while read -rst 1; do :; done
  echo "${BASH_REMATCH[0]}" > /dev/shm/dump-private.key )
```

**When you finish, whatever the result, delete it:** `rm /dev/shm/dump-private.key`.

Leave neither the key nor a copy in `/srv/opencovers`: an update refuses a checkout with extra files.

**If the database still works, make one more backup first.** `-L` deletes that database, and with it every booking that came in after the last backup:

```sh
oc stop api web &&
scripts/backup.sh -f compose.prod.yaml -e .env.prod -r /etc/opencovers/backup-recipients.txt -d /var/backups/opencovers
```

It is to look for what is missing afterwards, not the copy to put in place.

**To put a copy in the place of the live database**, with the new script, write the path of your copy in the first line and paste this block whole:

```sh
copy=/var/backups/opencovers/opencovers-2026-12-09T0800.dump.age
ls "$copy" /dev/shm/dump-private.key > /dev/null &&
{ age-keygen -y /dev/shm/dump-private.key > /dev/null || { echo 'The private key was not copied whole: paste it again. Nothing was touched'; false; }; } &&
{ grep -q 'ACCESS IS CLOSED' scripts/restore.sh || { echo 'OLD restore.sh: nothing was touched'; false; }; } &&
oc stop api web &&
scripts/restore.sh -f compose.prod.yaml -e .env.prod -k /dev/shm/dump-private.key -i "$copy" -L &&
oc up -d
```

If it says `No such file or directory`, that path is wrong and nothing was touched or stopped: correct it and paste the block again. If it says that the private key was not copied whole, nothing was touched or stopped either: paste the key again, as above, and then the block.

At the end it prints one link for the owner of each venue and what has to be set again. Keep the terminal open and go on with [Access after a restore](#access-after-a-restore).

With the new script, and only with it, the live database stays as it is until the copy is known to be good. The script restores the copy beside it, reads it to the end, checks that it is of this instance, and only then changes the names of the two databases, in one step, and deletes the old one. If something fails, `oc up -d` does not run and the last line says which of three things happened and the command to go on:

- `NOT CHANGED`: this run left `opencovers` as it was. A bad copy always ends here.
- `CHANGED`: `opencovers` is the restored copy, whole and checked, but the server stopped answering before the old one was deleted.
- `NOT KNOWN`: the server stopped answering during the change. `opencovers` is whole, and the line says how to see which of the two it is. Start the database before you do anything else, also before you paste the block again: `oc up -d --wait db`. With it stopped, a second run only says `NOT CHANGED`, and not where the database from before is.

With the database running, pasting the block again is safe after any of them. The database from before is `opencovers_replaced_` with the date, the time and a number, and it is not deleted until a new copy has taken its place. This lists what there is:

```sh
oc exec db psql -U opencovers -d postgres -Atc "SELECT datname FROM pg_database WHERE datname LIKE 'opencovers%'"
```

**To go back to the database from before**, paste its whole name from that list in the second line, in place of `NAME_FROM_THE_LIST`. The third line opens it and counts its bookings. Only if it opens do the names change, both or neither:

```sh
oc stop api web &&
before=NAME_FROM_THE_LIST &&
oc exec db psql -U opencovers -d "$before" -c "SELECT count(*) FROM reservations" &&
oc exec db psql -U opencovers -d postgres -1 -v ON_ERROR_STOP=1 \
  -c "ALTER DATABASE opencovers RENAME TO opencovers_restoring" \
  -c "ALTER DATABASE $before RENAME TO opencovers" &&
oc up -d
```

If it stops with an error, no name has changed:

- `does not exist`: the name in the second line is not one of the list. Correct it and paste the block again.
- `cannot connect to invalid database`: the server went down while it was being deleted, and it cannot be recovered. Stay with `opencovers`, the restored copy: `oc up -d`. Then delete the broken one: `oc exec db dropdb --force -U opencovers NAME`.
- `already exists`: an earlier run or going back left an `opencovers_restoring`, which is not the database from before. Delete it and paste the block again: `oc exec db dropdb --force -U opencovers opencovers_restoring`.

The database from before keeps the access it had, so the links of the restored copy do not work in it. If you took access away from somebody while the restored copy was in use, take it away again, or close everything with [`-C`](#access-after-a-restore) before the last line, the one that starts the service.

After going back, the restored copy is `opencovers_restoring`, with any booking made on it, and the next restore deletes it. If a run was killed with no last line, look for these names in the list: they hold guest data.

- **The API is stopped first**, also when no booking is expected: the script has to be the only one that uses the database. `-L` and `-C` refuse while something else is connected to it. If the API is stopped and they still refuse, a backup may be running: wait until it ends and paste the block again. If they still refuse after that, `oc restart db` ends every connection; then paste the block again.
- **Disk for both databases.** The script works out how much it needs and refuses before it starts when it does not fit. Free some disk, enlarge it or restore on another machine.
- **A copy of another instance is refused** when it has none of the venues of the live database. If you do mean to replace that database, as on a spare machine that held a test, delete it first: `oc exec db dropdb --force -U opencovers opencovers`. A copy with no venue is always refused.
- **Mails that were waiting** when the dump was made are stopped: one may have left since, or be for a guest erased since ([ADR-0060](adr/0060-a-mail-that-fails-is-sent-later.md)).
- The API applies any missing migrations on boot, so a dump taken on an older version restores onto a newer image.

**To look at a copy without replacing anything**, with the key in its place as above, paste this block. The API does not stop:

```sh
copy=/var/backups/opencovers/opencovers-2026-12-09T0800.dump.age
scripts/restore.sh -f compose.prod.yaml -e .env.prod -k /dev/shm/dump-private.key -i "$copy"
```

The copy goes into the new database `opencovers_restore`, or the one that `-n NAME` says, which must not exist. The script prints the time taken, the row count of each table and the checklist below. This copy is only to look at. It still opens to everyone who had access the day it was made, so do not put it in place by renaming it: paste the block with `-L`.

**When you have looked, delete it.** It holds guest data, and while it is there the same block refuses to run again. With `-n`, write your name in place of `opencovers_restore`:

```sh
oc exec db dropdb --if-exists --force -U opencovers opencovers_restore
```

A dump made by hand with no encryption (`pg_dump -Fc`, above) goes through the same script once it is encrypted: `age -e -i dump-private.key -o NAME.dump.age NAME.dump`. With no key yet, `age-keygen -o dump-private.key` makes one.

A restore brings back every guest value that was erased after the dump was taken, in clear. Before the venue uses the restored instance:

1. List the erasures made since the dump's date. Keep that list outside the database, in each venue's register of rights requests (date, venue id, guest id or contact), because the database that recorded them may be the one you lost.
2. Run each of them again, in order, with `POST /v1/venues/{venueId}/erasure` or the MCP tool `reservation.erasure`, as they were first run. Each one seals what it clears again, with a new destroy date counted from this run, a few days later than the first.
3. Let retention run (hourly, or restart the API). It expires and seals what passed the retention period since the dump.
4. Write down in the venue's register that the restore happened and which erasures you replayed. Exports run with `blocked:export` since the dump lost their access rows with the database.

Sealed copies made after the dump are gone with it. The values they held come back in clear and are sealed again by step 2.

### Access after a restore

A copy holds the accounts, passwords, invitations and keys of the day it was made. Since then somebody may have left the team or changed a password. So `-L` closes all of it in the copy before the copy takes its place ([ADR-0070](adr/0070-a-restore-closes-the-access-in-the-copy.md)). It does the same after a broken disk, a rollback of an update or a theft, because the script cannot know what was taken away since.

**What is as it was the day of the copy:** bookings, guests, tables, hours, and the booking page. The links in the mails of those bookings work.

**What is missing: everything between the copy and the restore.** A booking made in that time is not there, its link does not open, and the guest comes with a confirmation and has no table. One that was changed or cancelled in that time is as before. With a copy of every hour that is up to an hour. After going back from an update it is everything since the update. Nobody tells those guests, so before the next service look for what is missing and write it in again:

- In the mailbox of the notice address, if the venue had its mails on: each new booking sent a mail there, and each one that a guest cancelled with their link. Changes, and what the team cancelled, send none, so an empty mailbox does not mean that nothing is missing. **That mail has the day, the time, the party, the name and the service. It has no phone or email of the guest, no allergies and no comments.** Ask whoever took the booking, and ask the guest about allergies before you serve them.
- After going back from an update, in the backup that `update.sh` made just before it went back, which has everything up to that moment, and in the one you made with the API stopped ([Restore](#restore)), which also has what came after it. Restore it [only to look at](#restore) and compare its bookings with the agenda. The query in [A copy you cannot trust](#a-copy-you-cannot-trust) lists them.
- With the team and in the messages of the restaurant, for what was booked by phone or changed.

**What is closed:** every account and password, invitations, API keys, connected agents, webhooks, the address that gets the notices of new bookings, and the venue's own mail account if it had one.

**How long it takes.** The owner can take bookings as soon as they sign up. For the team, the limit on new accounts counts: **from one network, 5 people sign up in an hour, the owner among them**, and the sixth waits for up to an hour. If more than 5 have to come back in the same place, raise the limit: add these lines to `.env.prod` and run `oc up -d`, also when the service has already started. With them, ten people sign up one after the other. Each one is four taps and a new password.

```sh
RATE_LIMIT_SIGNUP=30/1h
RATE_LIMIT_INVITATION=60/15m
```

When they are all in, take the two lines out and run `oc up -d` again: the limit is there to stop whoever tries links or makes accounts without end. The other way is that each person signs up with their own mobile data and not with the Wi-Fi of the restaurant: the limit counts each network apart, and a phone usually has its own.

**What you do**, with the service started:

1. Send each owner the link of their venue, by a private way and to nobody else. Whoever opens it is an admin of the venue. It works once and for 72 hours. The owner opens it and signs up, with their usual email if they like, and a new password. If it says that the email is already in use, sign up with another and look on the Team screen at who is there.
2. The owner opens **Team** and invites each person who works there today, with the permission they have today. The script prints who was there. **Read that list before you copy it:** it is the team of the day of the copy, so it can hold somebody who has left since, or who had less permission. Each person opens their link and signs up with a new password.
3. In **Settings**, **General**, the owner sets the notice address again, and the venue's own mail account if there was one. Until then bookings come in and show in the agenda as always, but nobody gets the notice. A venue that had no mail account of its own sends its guests mail as before. One that had its own no longer sends from it, and what its guests get depends on **Guest email**, on that same page:
   - On **Default**, no mail, even if the server has an account. The exception is a venue whose details were last confirmed with the account and the address of the server, before it had its own: its mail leaves from the server's account.
   - On **On**, mail from the server's own account when it has one.

   While no mail leaves, the notice of a new booking does not leave either, even with its address set again. With its key and the same sender address back, Default sends again. If **Guest email now** still asks for the confirmation, as with another address, an admin presses **Confirm sender and identity**.
4. Make again the API keys that the script names, where they are still used, in **Settings**. Webhooks have no screen: with a new key that can write, delete the old one (`DELETE /v1/venues/{venueId}/webhooks/{webhookId}`, with the id that the script prints) and make it again (`POST /v1/venues/{venueId}/webhooks`), which gives a new secret for whoever receives it ([Webhooks](contract/webhooks.md)).
5. To create another venue or connect an agent, mark the new account of the owner as the owner of the instance. Go by the link you gave them and not by their email, because somebody else may have signed up with it first. In place of `LINK_ID` write the part of that link between `token=` and the dot. It has to answer `UPDATE 1`:

   ```sh
   oc exec db psql -U opencovers opencovers -c "UPDATE \"user\" SET first_signup = true WHERE id = (SELECT redeemed_by FROM invitations WHERE id = 'LINK_ID')"
   ```

Each person comes back as a new account, also with the same email. In the history of a booking, what they did before the restore reads as "Staff member", with no name, as for anybody who left the team. The audit log on the Team screen shows the day everybody was taken out.

**If you lost the links, or the copy came some other way**, by hand with `pg_restore` or with a snapshot of the whole server, close the database that is in place, with [the new script](#restore). It restores nothing. It puts out everybody who had come back, who have to be invited again, so it says how many accounts there are and does nothing until you write `yes`. Then it prints the list and new links, and the earlier links stop working:

```sh
oc stop api web &&
scripts/restore.sh -f compose.prod.yaml -e .env.prod -C &&
oc up -d
```

If you ever restored a copy with an earlier `restore.sh`, run `-C` once: updating does not close what that copy brought back. It puts everybody out, and the team signs up again.

If the copy came some other way, repeat also the erasures made since it was made, as [after any restore](#restore). The script prints the steps. It stops the mails that were waiting in it.

**What stays open, and you may want to close by hand:**

- A link to a booking that you had replaced since the copy works again, until 48 hours after that booking. It shows and changes that one booking. Issue the link again to stop it (`POST /v1/venues/{venueId}/reservations/{reservationId}/self-service-link`).
- A link to the waitlist works as it did the day of the copy, until the end of the night it was for. It shows that one entry and lets whoever holds it leave the list. Cancel the entry to stop it.
- The public address of the booking page is the one of the copy, and the page is on if it was on that day. If you had turned it off since, turn it off again in **Settings**, **Online**. If you had changed its address, the page on your website stops working: put the address of the copy on it, or change it again there. It shows no guest.
- What is not in the database is not touched: `.env.prod`, the SSH keys of the server and the token of a tunnel. If you put back an old `.env.prod`, change again every secret you had changed since. After a break-in, change them all.

### A copy you cannot trust

A copy made **after somebody got into the server** is not safe, and no script can make it safe. Whoever could write in the database can have left code in it, which runs while the copy is restored or later, with a booking. `restore.sh` closes the access it knows, counts it, turns off what it finds that OpenCovers did not put there, and names it. That finds a careless intruder, not a careful one.

- **Use a copy from before they got in**, on a new server. If you do not know the day, take the oldest one that you can work with. The hourly ones are kept for 30 days. Change every secret: `.env.prod`, the SSH keys, the token of the tunnel, and the access to the storage of the copies.
- **If there is none from before, put none in place.** Install OpenCovers again on a new server, with nothing in it, and set up the venue by hand. Take the copy to a spare machine with nothing else on it, disconnect it from the network, restore the copy there [only to look at](#restore), read the bookings to come, and write them in again. **Copy the allergies and the comments too:**

  ```sh
  oc exec db psql -U opencovers opencovers_restore -c "SELECT v.name AS venue, r.starts_at AT TIME ZONE v.timezone AS local_time, r.party_size, r.guest_name, r.guest_contact, r.dietary AS allergies_and_diets, r.commentary AS comments FROM reservations r JOIN venues v ON v.id = r.venue_id WHERE r.status = 'booked' AND r.starts_at > now() - interval '1 day' ORDER BY 1, 2"
  ```

  `local_time` is the time at the restaurant. Read them as a list that somebody may have changed: ask the guest when something looks odd. Then wipe that machine.

**When `restore.sh` says `THIS DATABASE HOLDS THINGS THAT OPENCOVERS DID NOT PUT THERE`**, the block does not start the service. If you or your provider made all that it names, such as a PostgreSQL user or a schema for a report, start it with `oc up -d` and make again what you need: triggers are off, and such a user has to be given its permission again. If there is one thing you do not know, take it as a copy you cannot trust.

### Restore drill

A backup counts once you have recovered it. Run `scripts/drill.sh` every week and after any change to the backup setup:

```sh
scripts/drill.sh -f compose.prod.yaml -e .env.prod -k /path/to/dump-private.key -d /var/backups/opencovers -o /var/log/opencovers-drill.jsonl
```

**Where.** The recommended place to rehearse real backups is a separate machine that holds the dump key, never the production server: whoever holds that key reads every guest in every dump. Which machine that is for the hosted service is not decided. The machine needs Docker with the `db` service up (`oc up -d db`), an `.env.prod` of its own, `age`, a checkout of the release the instance runs, and the newest dumps, for example with `rclone copy storagebox:opencovers /var/backups/opencovers --max-age 3h`.

It restores the newest dump with `restore.sh` into a database of its own, then drops that database, also when it fails or is interrupted. It never touches the live database and never starts the API, which could email guests or call webhooks from restored data. It fails when:

- the newest dump, by the time in its name, is older than 65 minutes (`-a MINUTES`; `-a 0` turns this off for a single file given with `-i`);
- `restore.sh` fails, or takes more than 1800 seconds (`-s SECONDS`);
- the overlap exclusion constraint, a check constraint of [ADR-0048](adr/0048-the-database-refuses-state-that-only-code-enforced.md) or a trigger of [ADR-0003](adr/0003-guest-identity.md) or [ADR-0049](adr/0049-allocations-follow-their-reservation-in-the-database.md) is missing or disabled, no migration is recorded, or there are fewer venues than `-v COUNT` (default 1);
- a query in [`scripts/invariants`](../scripts/invariants) returns a row, or cannot run.

A query marked `drill: warn` in its file is reported as a warning instead: rows stored before the database checks existed, and a stored date that a time zone database update moved, are not a failed restore. The last line of the output is the report, one JSON object with counts, check names, the dump's name, size and age, the seconds taken and `pass` or `fail`, and no guest data. `-o FILE` appends it to a file. The exit status is 0 only on a pass.

The 30 minutes the drill measures are the restore into a running database. Getting a machine ready, fetching the dump and replaying erasures (below) come on top, so time those by hand at least once.

A weekly timer on the drill machine, never on the production server, `/etc/systemd/system/opencovers-drill.service`:

```ini
[Service]
Type=oneshot
WorkingDirectory=/srv/opencovers
EnvironmentFile=-/etc/opencovers/drill.env
ExecStart=/srv/opencovers/scripts/drill.sh -f compose.prod.yaml -e .env.prod -k /etc/opencovers/dump-private.key -d /var/backups/opencovers -o /var/log/opencovers-drill.jsonl
```

and `/etc/systemd/system/opencovers-drill.timer`:

```ini
[Timer]
OnCalendar=Mon *-*-* 05:30:00
Persistent=true

[Install]
WantedBy=timers.target
```

Then `systemctl enable --now opencovers-drill.timer`, and read the outcome with `journalctl -u opencovers-drill` or in the report file.

**Being told.** Set `DRILL_PING_OK_URL` and `DRILL_PING_FAIL_URL` in that environment file, readable by root only. `drill.sh` calls the first when the drill passes and the second when it does not, as `backup.sh` does: a plain `GET`, no data, the address never logged. A drill that never runs calls neither, so the monitor must expect the success address. With a cron schedule of `0 0 * * 1` and 20 hours of grace, it tells you on Monday evening that no drill has passed that day. A check that is already red sends no second alert, so run a drill that passes after each alert. `scripts/drill-box.sh` asks for the two addresses the first time, keeps them in its own directory and calls one when its whole run ends; [instalar.md](instalar.md#parte-6-ensayo-de-restauración) (in Spanish) sets up the monitor and provokes both alerts. Without the addresses, nothing alerts you.

A database named `opencovers_drill_*` that is still there after the machine lost power holds a copy of the guest data: drop it.

**In CI, on invented data only.** Every week the workflow [`restore-drill`](../.github/workflows/restore-drill.yml) runs [`scripts/rehearse.sh`](../scripts/rehearse.sh). It also runs on a pull request that changes any of these, and no other: the workflow file, `compose.yaml`, `db/init/`, `scripts/rehearse.sh`, `scripts/backup.sh`, `scripts/restore.sh`, `scripts/drill.sh`, `scripts/lib-ping.sh`, `scripts/invariants/`, `apps/api/scripts/drill-seed.ts` and `apps/api/migrations/`. It starts a PostgreSQL of its own, loads invented data, backs it up, drills the dump, restores it again, compares the row counts of every table and starts the API on the restored copy. A failed scheduled run emails the repository owner. It proves the scripts and the schema, not any real backup: no real dump is rehearsed by it. You can run it on your own machine (Docker, `age`, `pnpm install`).

## Blocked data

With `BLOCKING` on, erasure and retention seal what they clear and keep it for the venue's `blockingYears` ([ADR-0045](adr/0045-erased-data-is-blocked-before-it-is-destroyed.md), Spain's LOPDGDD art. 32). The server holds the public key only. [Blocking key](deploy.md#blocking-key) says how to make the pair with `openssl`. Without `openssl`, Node.js makes the same pair: it writes the private key to `blocking-private.pem` and prints the value of `BLOCKING_PUBLIC_KEY`, base64 of its DER SPKI encoding.

```sh
node -e 'const c=require("node:crypto"),k=c.generateKeyPairSync("x25519");require("node:fs").writeFileSync("blocking-private.pem",k.privateKey.export({type:"pkcs8",format:"pem"}),{mode:0o600});console.log(k.publicKey.export({type:"spki",format:"der"}).toString("base64"))'
```

To print the public value again from the private key: `openssl pkey -in blocking-private.pem -pubout -outform DER | base64 -w0`.

### Keep the private key off the server

- Make the pair on a machine you trust, put the private key in a password manager, and delete the file. Never copy it to the server, into `.env.prod`, into a dump or into the repository.
- Give it to the person with the highest responsibility for the instance, and a second holder if losing it would be worse than one more person who can read it. Losing it makes the sealed data unreadable for good.
- To change keys, make a new pair and set the new public value. Rows already sealed keep the old key's id and open only with the old private key, so keep the old one until the last of those rows reaches its destroy date. The API logs the id of the key in use at startup.

### Open sealed data

Only a court, the public prosecutor or a competent authority, such as the AEPD, may ask for blocked data, to answer for liabilities of the processing. On a hosted instance the operator runs the export for the venue, which is the controller. Run it with the request in hand:

```sh
oc exec -T api pnpm -s blocked:export -- --key-file - --venue VENUE_ID --reason "REQUEST REFERENCE" < blocking-private.pem > export.json
```

The key goes through standard input into the command's memory and is never written on the server. `--key-file PATH` reads a file instead, on a machine that reaches the database with `DATABASE_URL`. `--subject ID` narrows the export to one reservation, guest, waitlist entry or blocklist entry id. The command writes the opened rows as JSON to standard output and counts, kinds and ids to standard error. Each run that opens a row writes one row in `blocked_data_access` with the venue, the reason, the subject filter, the number of rows and the time, and no value. A run without a venue or a reason, or with a key that opens nothing, fails and records nothing. A row sealed with another key is named and skipped. `export.json` holds the guest values: hand it over by a protected channel and delete your copy.

## Venue export

A venue admin takes everything the venue holds with `POST /v1/venues/{venueId}/export` from the staff app ([ADR-0047](adr/0047-a-venue-exports-everything-it-holds.md)). The operator runs the same export when the venue's admins have lost access, or when a venue leaves a hosted instance (GDPR art. 28.3.g):

```sh
oc exec -T api pnpm -s venue:export -- --venue VENUE_ID --reason "REQUEST REFERENCE" > venue-export.json
```

It writes one JSON document to standard output, the same one the route answers, and one line to standard error with the venue id, the audit entry id, `complete` or `cut` and its cause, the rows of each section, the duration and the reason. The reason is the reference of the request the export answers, up to 500 characters, and it goes only to that line: write it down with the date in the venue's register. The venue sees the export in its audit log as `venue_exported` with no actor. A run without `--venue` or `--reason` exits 2 and an unknown venue exits 1, both with nothing written. The exit code is 0 only when the document is complete. A cut run (10 minutes of snapshot, or 30 seconds for one page query) exits 1, and its output is not valid JSON: run it again. The route's rate limit and concurrency bounds do not apply to the command.

`venue-export.json` holds every guest's data, allergies and diets included, and the team's emails. Hand it over by a protected channel and delete your copy. It does not hold sealed values: when a venue leaves, deliver this file and the output of `blocked:export` ([Open sealed data](#open-sealed-data)) together.

## Updates

On an instance that serves real guests, update with `scripts/update.sh` to a release tag, not with `git pull`. It refuses a dirty tree, runs `scripts/backup.sh` first and stops if there is no valid backup, checks out the tag, rebuilds, and waits for `/health/ready`. See [Updating a pinned instance](deploy.md#updating-a-pinned-instance) for the rollback, which restores the backup into a new database when a migration was applied. The manual way, for a machine that has no backup setup yet:

```sh
git pull
oc exec -T db pg_dump -U opencovers -Fc opencovers > "pre-update-$(date +%F).dump"
oc build
oc up -d --no-build --wait api   # alone, so Caddy is not stopped while it holds requests (ADR-0057)
oc up -d --no-build
oc logs api --tail 50
```

The API image runs `pnpm db:migrate` before it starts. The repository has forward migrations only and no down migrations. To roll back, check out the previous version and put the pre-update dump in place with `-L`, as [Restore](#restore) says. A dump made by hand has to be encrypted first, which that section explains too. Do not put it back with `pg_restore` alone: that also brings back access that was taken away since.

Read the commit log or release notes before you update. A pre-alpha release can change the schema.

## Limits and abuse controls

The API code adds none of the following. See known gaps.

- Rate limiting on `/v1/*` writes made with a key. A key can write reservations, tables, config, keys and webhooks as fast as the API answers.
- Account lockout or two-factor sign-in.

What the code does provide:

- Request body limits. The API refuses a body over 16 KB under `/v1/public`, over 1 KB on `/v1/invitations/check`, over 4 KB under `/api/auth` from someone who is not signed in, and over 256 KB elsewhere with `400 invalid_request`. A write that needs credentials and has none is refused with its body unread. The shipped Caddyfile caps bodies at 64 KiB on the widget host and 1 MiB on the staff host, and answers `413` beyond. A body over the limit still spends the sender's rate budget. The routes under `/api/auth` take JSON, and the OAuth routes of `MCP_REMOTE=experimental` that take a form take one of up to 8 KB from anyone. Another type gets `415`, decided by the headers.
- Rate limits per client address on sign-in and other writes under `/api/auth`, on sign-up, on invitation redemption, on venue creation, and on the guest routes under `/v1/public`, kept in memory. They are on when `NODE_ENV=production` or `RATE_LIMIT=on`, and the compose stack sets both. Outside Docker the operator must set one of them. See known gap 2.
- Security headers, set by `apps/web/Caddyfile` on every response from the `web` service. See Security headers below.
- No guest data in Caddy's log: the same file removes the query and the request headers from what it logs. See [Guest searches and proxy logs](deploy.md#guest-searches-and-proxy-logs).
- A limit on the log of every container, 30 MB. See [Size of the logs](deploy.md#size-of-the-logs).
- Bot checks on a public booking create: a signed challenge, a proof of work and a 3-second minimum fill time.
- Webhook targets are checked before delivery. Plain `http` and private addresses are rejected unless `WEBHOOK_ALLOW_INSECURE=true`. Never set that variable in production. The API logs a warning at startup when it is on.
- Every write that books, modifies, cancels or changes the status of a reservation needs an idempotency key, so a retried request does not double-book. Most settings writes take none.
- The database rejects overlapping bookings with an exclusion constraint.
- Retention runs hourly and blanks personal fields on records older than each venue's retention period. A step that fails for one venue does not stop the other steps or the other venues: the API logs `retention step failed` with the venue id and the step, and no guest value, then a `retention finished with N failed steps` line, and the next run tries that step again. Search the log for both lines.

## Security headers

`apps/web/Caddyfile` sets these headers on every response, including the proxied API routes:

- `X-Content-Type-Options: nosniff`.
- `Referrer-Policy: strict-origin-when-cross-origin`.
- `X-Frame-Options: DENY`.
- `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: <widget host>; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`. `<widget host>` is `WIDGET_ADDRESS`, so the Settings card can show the venue logo the widget host serves at `/w/logo/...` (ADR-0042). Unset, it is `http://widget.invalid`, a host that never resolves.
- `Strict-Transport-Security: max-age=31536000`, only on HTTPS requests. It has no `includeSubDomains` and no `preload`.
- The `Server` header is removed.

The widget host has its own set: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, the same HSTS and no `Server` header. It sends no `X-Frame-Options` and no `Content-Security-Policy` of its own on `/w/*` and `/r`. The API writes the page's policy per venue, with `frame-ancestors 'self'` plus that venue's `allowedOrigins`, or `'none'` when the list is empty. `/r` cannot be framed. `/v1/public/*` gets `default-src 'none'; frame-ancestors 'none'` and `Cache-Control: no-store`.

The staff app cannot be embedded in a frame. Scripts must come from the same origin, with no inline script and no `eval`. Fonts come from the same origin too.

`style-src` allows `'unsafe-inline'` on purpose. The toast library injects `<style>` tags at runtime and supports no nonce, so a run without it blocked two inline style tags at load. Scripts stay strict.

If you maintain your own copy of the Caddyfile or add a third-party script, style or connection, update the policy or the browser will block it.

## Known gaps

Close these before you serve real guests, or accept the risk knowingly.

1. **Sign-up and staff access.** The production stack defaults to `SIGNUP=first-user`, so a fork that changes nothing is private after the first account exists. Dev and any run outside compose default to `open`, where anyone who can reach the staff app can create an account and a venue. Venue data stays isolated, but that instance is not private. Five limits remain.
   - The first visitor to a fresh `first-user` instance becomes the owner. Register your own account before you publish the address.
   - Upgrading changes the compose default from open to `first-user`. An instance that already has accounts closes to new sign-ups on its next `up`. An instance with no accounts stays claimable. If you relied on open sign-up, set `SIGNUP=open` in `.env.prod`.
   - Staff are added with an invitation through the API, with no SQL. The Team screen of the staff app creates and revokes invitations, lists and removes members, and changes their roles. An invitee redeems from the invite link in the staff app, see [Adding staff](deploy.md#adding-staff). The API can list and revoke invitations, list and remove members, and change roles. Removing a person revokes the keys they made, with the limits in gap 5. See [ADR-0006](adr/0006-staff-invitations.md), [ADR-0009](adr/0009-venue-members.md) and [ADR-0011](adr/0011-member-removal-revocation.md).
   - Venue creation follows `SIGNUP`. Under `first-user` and `closed`, only the owner, the account that claimed the instance, can create a venue. Any other account, an invited `admin` included, gets `403 venue_creation_closed` and keeps its own venues. API keys never create venues. Under `open` any account can, so only `first-user` and `closed` limit it. This does not stop an invited `admin` from running the venue it holds, which includes keys and more invitations. An instance whose accounts were created under `open` has no owner, so nobody can create a venue under `first-user` or `closed` until you mark one with the one SQL step in [Who can create a venue](deploy.md#who-can-create-a-venue). Once an owner exists, they hand the role over through the API, see [ADR-0016](adr/0016-member-roles-and-creator-transfer.md). Venue creation is rate limited per client address by gap 2 (10 per hour). See [ADR-0008](adr/0008-venue-creation-limit.md).
   - If two first sign-ups arrive at the same moment, the database lets one commit. The loser gets a generic failure from the database error, not the `SIGNUP_CLOSED` message. Sign-up is rate limited per address. See gap 2.
2. **Rate limiting does not cover writes made with a key.** The API limits these calls in memory, per client address unless the line says otherwise. Defaults are in brackets. See [ADR-0007](adr/0007-rate-limiting.md), [ADR-0017](adr/0017-booking-widget-and-self-service-link.md) and [Rate limiting](deploy.md#rate-limiting).
   - Sign-in and every other write under `/api/auth` except sign-up (30 per 15 minutes).
   - Sign-up (5 per hour).
   - `POST /v1/invitations/redeem`, `POST /v1/invitations/check` and a sign-up that carries `X-Invitation-Token` (10 per 15 minutes).
   - `POST /v1/venues` (10 per hour). Every call counts, a refused one included.
   - Every `GET` under `/v1/public` (300 per 15 minutes).
   - `GET /v1/public/{bookingKey}/days` (60 per 15 minutes, on top of the read budget).
   - Public creates, waitlist joins and link resends (10 per hour per address).
   - The same calls per booking key, all addresses together (100 per hour). Whoever spends it stops online booking in that venue until the window ends. Staff bookings are untouched.
   - Every `/v1/public/self-service` and waitlist-entry request (60 per 15 minutes).
   - With `MCP_REMOTE=experimental`, the OAuth authorize (30 per 15 minutes) and token (60 per 15 minutes) calls.
   - Staff reads of availability (120 per minute), and of the reservation list and search (120 per minute, a budget of their own), per account or key and venue.
   - Logo uploads (20 per hour) and exports (10 per 24 hours), per venue, and reads of the public logo (3000 per 15 minutes, per address).

   A refused call returns `429` with `rate_limited` and `Retry-After`, the same whatever the request names. A `GET` under `/api/auth` is limited to 300 per 15 minutes, except the session read. No other read is limited, and neither are `/health` and CORS preflights. What is **not** covered:
   - Every other `/v1` route, including reservation writes made with a key, key creation and webhooks. A leaked key is slowed down only in the staff reads above.
   - An attacker with many addresses. The key is the address. There is no account lockout, no CAPTCHA and no second factor. The public create has a proof of work, which raises the cost but is not a CAPTCHA.
   - The per-booking-key budget. One attacker who spends it denies online booking to everyone at that venue.
   - Several API instances and restarts. Counters live in the process, so a restart clears them and two instances count separately. Compose runs one.
   - A shared address. People behind one venue network share a budget.
   - A CDN or second proxy in front of Caddy. See Reverse proxy and client IP.
   - Visibility. Refusals are not logged or counted.

   Better Auth's own limiter is replaced. Measured on 1.7.18, it was on only with `NODE_ENV=production` (so in the compose stack, not in `pnpm dev`), allowed 3 sign-ins or sign-ups per 10 seconds per address, kept its state in memory, covered only `/api/auth`, and answered `429` with `X-Retry-After` and no error code. Add a firewall or a Caddy rate-limit module for the rest.
3. **Backups are a script you schedule.** `scripts/backup.sh`, `scripts/restore.sh` and `scripts/drill.sh` do the work, but the stack installs no timer by itself (`scripts/backup-setup.sh` installs the hourly one), nothing alerts about a failed run until you set the addresses, and the stack does not drill a restore by itself. See [Backups](#backups).
4. **Single instance.** Compose runs one API process. There is no high availability. Compose runs a health check on `api` (`GET /health` on port 3000) and on `web` (the Caddy admin endpoint at `127.0.0.1:2019`), and `docker compose ps` shows the result. `restart: unless-stopped` restarts a container that exits, but nothing restarts or alerts on `unhealthy`, and the stack ships no uptime check. Point an outside monitor at `https://your-domain/health/ready`: it answers `503` when the database does not answer, the migrations are not applied or the database refuses writes, which `/health` and Compose's health check do not see. Have the monitor require `"ok":true` in the body, and give it no trailing slash: `/health/ready/` answers `200` with the staff app. Point one at `https://your-domain/health/retention` too: it answers `503` when the hourly retention job, which removes data past its retention period, had a failed step or has stopped finishing. Compose's health check does not read either, so without a monitor only the API's log says so. See [Monitoring](deploy.md#monitoring).
5. **The audit log is narrow, and old credentials have no known creator.** Guest merges, invitations (created, revoked, redeemed), member removals, role changes and creator transfers keep an audit trail. Sign-ins, key creation and revocation, webhook changes and config changes do not. The membership log holds ids and a role, not the counts of what a removal revoked, and anyone with SQL access can edit it. Two limits on removal, from [ADR-0011](adr/0011-member-removal-revocation.md):
   - API keys and webhook endpoints created before that change, keys made with an `admin` key, and webhooks made with a key have no recorded creator. Removing a person does not reach them. After a leaver, review the key list and the webhook list.
   - A removed person keeps their sessions when they still belong to another venue. Sessions belong to the account, so they cannot be revoked per venue. Their access to the venue they left ends at once, because it is checked on every request.
6. **Operator-side items.** Private vulnerability reporting is on for this repository, see [SECURITY.md](../SECURITY.md). If you fork, turn it on in your own repository settings. A monitored code of conduct contact is not code. It is tracked in the roadmap, Phase 0.
7. **Closed: the API container ran as root.** The image now runs as the user `opencovers` (uid and gid 10001), and the `api` service in `compose.prod.yaml`, `compose.demo.yaml` (`api` and `cleanup`) and `compose.tunnel.yaml` has `read_only: true`, a `tmpfs` on `/tmp` (the only path the API writes, tsx's cache), `cap_drop: [ALL]` and `no-new-privileges`. The app files belong to root and are read-only to the process. No volume is mounted into the API, so an existing deployment needs no `chown`. A container you start from the image with your own compose file or `docker run` needs the same flags and a writable `/tmp`. The `db` and `web` services are unchanged.
8. **Guest-facing surface.** The widget host is open to the internet by design. Anyone with a booking key can read a venue's widget config and availability and try to book, within the limits in gap 2. Treat a booking key as public. An admin can rotate the key or turn online booking off in the venue settings. The proof of work and the signed challenge slow bots down. They do not stop a determined one.

## Checklist before the first real venue

- [ ] `.env.prod` has a random `BETTER_AUTH_SECRET`, `BLOCKLIST_KEY` and `POSTGRES_PASSWORD`, mode 600, not in git.
- [ ] If you serve guests: `WIDGET_ADDRESS` is a real domain, not the staff host, and `https://your-widget-domain/w/BOOKING_KEY` loads. `PUBLIC_CHALLENGE_SECRET` is at least 32 random characters, and `PUBLIC_POW_DIFFICULTY` is unset or above `0`. If you do not serve guests, `WIDGET_ADDRESS` is unset.
- [ ] `curl -I https://your-widget-domain/` answers `404`, and `curl -I https://your-domain/w/BOOKING_KEY` on the staff host answers `404`.
- [ ] `SITE_ADDRESS` and `PUBLIC_URL` use your real domain, and `https://` loads with a valid certificate.
- [ ] `oc ps` shows only `web` with published ports, and all three services report `healthy`.
- [ ] `curl -I https://your-domain/` shows the headers listed under Security headers, and `curl https://your-domain/health/ready` returns `{"ok":true}`.
- [ ] `oc exec api printenv TRUST_PROXY` prints `true`, and 31 wrong sign-ins from one machine to `/api/auth/sign-in/email` end in `429` with a `Retry-After` header. Wait 15 minutes before you sign in yourself.
- [ ] `SIGNUP` is `first-user` or `closed` (check `oc exec api printenv SIGNUP`), you registered your own account before publishing the address, you know how you will add staff, and you know which account is the owner who can create venues.
- [ ] A backup ran, the dump left the machine encrypted, dumps older than 30 days are deleted, and `scripts/drill.sh` passed on a spare machine.
- [ ] `BLOCKING_PUBLIC_KEY` is set, or `BLOCKING=off` where the law does not ask for blocking. The private key is in a password manager and on no server, and you ran `blocked:export` once against the spare machine. See [Blocked data](#blocked-data).
- [ ] `WEBHOOK_ALLOW_INSECURE` is unset.
- [ ] Each agent key has the lowest role it needs and a named `principal`.
- [ ] The venue's retention period is set, and you have read every text the venue sends its guests. The venue answers for them, and the project's texts are provisional.
