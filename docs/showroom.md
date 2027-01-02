# Our own demo instance (showroom)

How to run the project's own demo instance: first set-up, manual update, reset, the check before a visit, and what to do when something fails. It is the `compose.tunnel.yaml` stack ([ADR-0034](adr/0034-own-instance-behind-a-tunnel.md)) with one invented restaurant in it, seeded and reset by `scripts/showroom-reset.sh`.

- **Nothing is deployed yet.** The proposed host name, `restaurante.opencovers.dev`, does not exist. The steps have been run on a development machine with an HTTPS proxy standing in for Cloudflare ([Rehearse it on your own machine](#rehearse-it-on-your-own-machine)), never behind a real tunnel or on the server.
- **The owner does every Cloudflare step and every server step.**
- **Invented data only.** Cloudflare reads all traffic in clear. ADR-0034 lists what else this stack gives up.
- It is not the hosted demo at demo.opencovers.dev. Nothing here touches that stack, and a merge to `main` does not change this one.

## Before you start

On the server:

- **A clone of its own**, such as `opencovers-tunnel`. Never the directory the hosted demo deploys from.
- **A Docker Compose plugin that knows the `!reset` tag** (checked with 2.40.3). Step 1 below checks it.
- **Disk.** The server is shared with the hosted demo, so look before every build:

  ```sh
  df -h /
  docker system df
  ```

  The two images were about 460 MB (`api`) and 95 MB (`web`) on a development machine. The build also fills the build cache. If space is short, `docker builder prune` removes unused build cache of the whole machine, the hosted demo's included, so its next build may take much longer. Decide that before you run it. Do not run `docker system prune` or `docker volume prune` there. The memory and time a build needs on the server have not been measured, so do not build close to a visit.

On the machine you check from, which is not the server: a checkout of this repository and Node.js 22.9 or newer.

## First set-up

1. Follow steps 1 to 5 of [Behind a Cloudflare Tunnel](deploy.md#behind-a-cloudflare-tunnel): clone, write `.env.tunnel`, create the tunnel, start the stack and add the route. Keep a copy of `.env.tunnel` in a password manager.

   Then set these in the shell. Every command on this page that runs on the server needs them, from the clone, in `bash`:

   ```sh
   cd opencovers-tunnel
   export SHOWROOM_PROJECT=opencovers-tunnel SHOWROOM_COMPOSE_FILES=compose.tunnel.yaml SHOWROOM_ENV_FILE=.env.tunnel
   dc="docker compose --env-file .env.tunnel -f compose.tunnel.yaml"
   $dc config | grep -c 'published:'
   ```

   The last command must print `0`: the file publishes no port. If it prints another number, or Compose rejects `!reset`, stop and update the Compose plugin. Do not run `$dc config` without the filter, because it prints the secrets.

2. Open the address and sign up at once, because the first account owns the instance. **Use an e-mail address that holds no person's name**, one you control. The staff app shows it under "Booked via" on the seeded bookings, in front of whoever is watching. Keep the password in a password manager: every reset asks for it.

3. Create the restaurant. Do not create a venue by hand:

   ```sh
   scripts/showroom-reset.sh setup
   ```

   It asks for the owner's e-mail and password, creates "El Patio de la Encina" in `Europe/Madrid` with its tables and services, turns on **Accepting reservations** with the invented notice address `avisos@example.invalid` and no email, and prints the venue id.

4. In the staff app, open Setup, Developers, API keys, and create two keys with the role **Write**. The app shows each key once.

   | Principal | Where the key goes |
   | --- | --- |
   | `widdot` | The owner copies it from the dialog straight into Widdot's settings. It never goes through a chat, an e-mail, a ticket or a file in a repository. |
   | `preflight` | The owner's password manager. The check before a visit uses it. |

   Widdot also needs the address and the venue id, which are not secrets, and has to allow the new host name on its side.

5. **Take the starting point now, before any test or smoke booking:**

   ```sh
   scripts/showroom-reset.sh snapshot
   ```

   The line `keys in it:` must name `preflight` and `widdot`. A starting point holds no booking, guest or waitlist entry. A cancelled booking still counts, and so does an erased guest's. If anything booked before your first snapshot, the way out is to start over with `$dc down -v`, which deletes the database, then `$dc up -d --build --wait`, and carry on from step 2, with new keys.

6. Seed it, and answer with the project name when it asks:

   ```sh
   scripts/showroom-reset.sh
   ```

7. Run [the check before a visit](#before-a-visit).

The snapshot is a file on the server, `~/.local/share/opencovers-showroom/opencovers-tunnel.dump`, in the home of the user who ran it, so always run the script as that user. It holds password and key hashes. It is the only copy this instance needs. Set up no scheduled dumps: whatever someone types during a visit would end up in them.

## Reset

```sh
scripts/showroom-reset.sh
```

It says what it will erase, asks for the owner's account and for the project name, restores the starting point and seeds it again. The API is down while it restores. On a development machine a run took 20 to 28 seconds. With no terminal, set `SHOWROOM_EMAIL` and `SHOWROOM_PASSWORD` and pass `--confirm opencovers-tunnel`.

| After a reset | |
| --- | --- |
| Stays | The venue id and the keys, so Widdot needs no change. |
| Goes | Every booking, guest and change made since the snapshot, including accounts and sign-ins. Sign in again on each device. |
| New | Bookings dated from the night running, from yesterday to six nights ahead. Tomorrow at 21:00 is full for two, with 22:30 and 14:00 free. |

The night changes at 05:00 in Madrid, so a seed from the day before is a day old. `--no-seed` restores the starting point and leaves it empty of bookings.

## Change the starting point

**A key registered after the snapshot makes the next reset refuse.** So does a revoked one. The reset would undo the change, and a revoked key would work again.

To add, rotate or revoke a key, or to change anything else you want to keep:

```sh
scripts/showroom-reset.sh reset --no-seed   # add --allow-key-change if you already touched the keys
```

This puts back the old starting point, so it also discards a key you had just registered or revoked. Sign in, make the change (register the key again, or revoke it again), then:

```sh
scripts/showroom-reset.sh snapshot --replace
scripts/showroom-reset.sh
```

**The seed rewrites what it owns on every reset**: the venue settings listed in `CONFIG`, the tables `1` to `6` and `T1` to `T3`, and the hours and party sizes of the services `Comidas` and `Cenas`, all in `scripts/showroom-seed.mjs`. To change one of those, change the script in a pull request and [update](#update-it-by-hand). Do not add a table to the starting point: the seed expects every table to be one of its own, and fails when 21:00 tomorrow is not full.

## Update it by hand

Nothing redeploys this stack. Do not update it in the 24 hours before a visit. Check the disk first ([Before you start](#before-you-start)).

1. Put the database at its starting point, so the copy you keep holds no booking, and keep that copy:

   ```sh
   scripts/showroom-reset.sh reset --no-seed
   cp ~/.local/share/opencovers-showroom/opencovers-tunnel.dump ~/.local/share/opencovers-showroom/before-update.dump
   git rev-parse HEAD   # note it: the commit to go back to
   ```

2. Check out the commit you want, read what changed in the stack and its settings, and build:

   ```sh
   git fetch origin
   git checkout --detach COMMIT
   git diff HEAD@{1} HEAD -- compose.tunnel.yaml compose.tunnel.Caddyfile compose.prod.yaml .env.prod.example docs/deploy.md docs/showroom.md
   $dc build
   $dc up -d --no-build --wait api   # first, so Caddy is not stopped while it holds requests (ADR-0057)
   $dc up -d --no-build --wait
   $dc ps
   ```

   The API applies its migrations as it starts. In `$dc ps`, no line may show a port published on the host (an address followed by `->`), and `cloudflared` must be `Up`. Look at it: `--wait` also succeeds while `cloudflared` is `Restarting`, for example with a bad token.

3. Take a new starting point with the new version, seed, and run [the check before a visit](#before-a-visit):

   ```sh
   scripts/showroom-reset.sh snapshot --replace
   scripts/showroom-reset.sh
   ```

**To go back**, check out the commit you noted, run `$dc build`, `$dc up -d --no-build --wait api` and `$dc up -d --no-build --wait`, and restore the copy from before the update. Then make it the starting point again:

```sh
SHOWROOM_BACKUP="$HOME/.local/share/opencovers-showroom/before-update.dump" scripts/showroom-reset.sh reset --no-seed
scripts/showroom-reset.sh snapshot --replace
scripts/showroom-reset.sh
```

Going back across a database migration has not been tried.

## Before a visit

Do this on the day of the visit, after 05:00 in Madrid.

1. On the server, `$dc ps` shows `db`, `api` and `web` healthy and `cloudflared` `Up`, not `Restarting`.

2. From your own machine, in a checkout, check the address from outside. This books and cancels one reservation:

   ```sh
   export OPENCOVERS_BASE_URL=https://app.example.com   # the instance's address
   curl -fsS "$OPENCOVERS_BASE_URL/health"
   read -rs OPENCOVERS_API_KEY && export OPENCOVERS_API_KEY   # paste the preflight key, it is not echoed
   node scripts/smoke.mjs
   ```

3. On the server, reset, which also removes what step 2 left behind:

   ```sh
   scripts/showroom-reset.sh
   ```

   The summary lists the keys `preflight (write), widdot (write)`. Its last line before `reset done` says that 21:00 tomorrow is full.

4. From your own machine, check again without writing:

   ```sh
   node scripts/smoke.mjs --solo-lectura
   ```

5. Sign in to the staff app on each device you will show. Today's agenda has bookings.

6. Have Widdot's side run its own check against this instance. If a test message made a booking, reset again.

After the visit, reset. It removes anything real that someone typed.

## When it fails

| What you see | Why | What to do |
| --- | --- | --- |
| `no env file at .env.prod` | The shell lacks the variables of step 1 of [First set-up](#first-set-up). | Export them, from the clone. |
| `no running db service` (or `api service`) `in compose project …` | Wrong `SHOWROOM_PROJECT`, or the stack is down. | Check the variables, then `$dc ps` and `$dc up -d --wait`. |
| `refused: the starting point holds no booking, guest or waitlist entry` | `snapshot` on a database with bookings. | If a snapshot exists, follow [Change the starting point](#change-the-starting-point). Before the first one, `reset --no-seed` has nothing to restore: start over as in step 5 of [First set-up](#first-set-up). |
| `refused: the keys changed since the backup` | A key was registered or revoked after the snapshot. Nothing was erased. | [Change the starting point](#change-the-starting-point). |
| `no backup at …: run scripts/showroom-reset.sh snapshot first` | No snapshot yet, another user, or the file is gone. | Run it as the user who took it. If the file is lost and the database holds bookings, start over. |
| `no terminal to ask on` | The run has no terminal. Nothing was erased. | Pass `--confirm opencovers-tunnel`. |
| `seed: failed: POST /api/auth/sign-in/email answered 401 …` then `Nothing was erased` | Wrong owner e-mail or password. | Run it again with the right ones. |
| `restored, but the seed failed` | The starting point is back, with no bookings or only some. | Read the `seed: failed:` line above it and run the reset again. If it says `night +1 at 21:00 is not full`, the starting point holds a table the seed does not own: run `reset --no-seed`, delete the table, then `snapshot --replace`. |
| `refused: …` naming demo mode, sandboxes, another venue or another database | The script is pointed at something that is not the showroom. | Stop. Check the clone, the project and `.env.tunnel`. |
| Sign-in or sign-up answers `429`, "Too many attempts" in the staff app | A rate limit. | See the day-to-day list in [Behind a Cloudflare Tunnel](deploy.md#behind-a-cloudflare-tunnel). |
| `smoke.mjs` says the venue is not accepting reservations | **Accepting reservations** is off in Settings, so no key can book. | The seed turns it on: [reset](#reset). To keep it on after `reset --no-seed`, [change the starting point](#change-the-starting-point). |
| `smoke.mjs` prints `answered 401 unauthorized` | The key is wrong or revoked. | Check which key you pasted. Setup, Developers, API keys lists the keys by principal. To register a new one, [change the starting point](#change-the-starting-point). |
| `smoke.mjs` prints `got no answer`, or `/health` fails from outside | The stack, the tunnel or the route. | On the server, `$dc ps`, `$dc logs --tail 50 api` and `$dc logs --tail 50 cloudflared`. If `cloudflared` is `Restarting`, check `TUNNEL_TOKEN`. If the services are fine, look at the tunnel and its route in the Cloudflare dashboard. |
| `up` fails with `Pool overlaps with other one on this address space` | Another network on the machine uses the stack's fixed subnet, such as a second copy of this stack. | See the day-to-day list in [Behind a Cloudflare Tunnel](deploy.md#behind-a-cloudflare-tunnel). |
| The build fails or the disk fills | The shared server is short of space. | See [Before you start](#before-you-start). The containers that were running keep running until `up` replaces them. |

If the instance cannot be fixed in time, say so before the visit. The hosted demo is a different restaurant with its own keys, so Widdot would have to be pointed back at it.

## Rehearse it on your own machine

The same stack and the same scripts, with a Caddy that serves `https://localhost` in the place of Cloudflare and `cloudflared`. It runs as the `cloudflared` service, so it holds `cloudflared`'s fixed address and Caddy behind it takes each visitor's address from it. You need Docker with Compose, Node.js 22.9 or newer, `curl`, `openssl` and `bash`. Run it all in one shell. It uses its own project name, but the stack's subnet is fixed, so a machine runs one copy of this stack at a time. `widget.localhost` is there because the stack needs a widget host name of its own. The stand-in serves only `localhost`, so the widget does not open in a rehearsal. `BLOCKING=off` is for invented data.

```sh
git clone https://github.com/David-Cabeza/OpenCovers.git opencovers-rehearsal
cd opencovers-rehearsal

export R="$HOME/.cache/opencovers-rehearsal" HOP_PORT=55743
export URL="https://localhost:$HOP_PORT"
mkdir -p "$R"
(umask 077 && cat > .env.tunnel <<EOF
PUBLIC_URL=$URL
WIDGET_ADDRESS=widget.localhost
POSTGRES_PASSWORD=$(openssl rand -hex 16)
BETTER_AUTH_SECRET=$(openssl rand -base64 32)
BLOCKLIST_KEY=$(openssl rand -base64 32)
BLOCKING=off
TUNNEL_TOKEN=not-used-in-a-rehearsal
EOF
)
cat > "$R/Caddyfile" <<'EOF'
{
	auto_https disable_redirects
}
localhost:443 {
	tls internal
	reverse_proxy web:80 {
		header_up Cf-Connecting-Ip {remote_host}
	}
}
EOF
cat > "$R/standin.yaml" <<EOF
services:
  cloudflared:
    image: caddy:2-alpine
    command: caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
    ports: ["127.0.0.1:$HOP_PORT:443"]
    volumes:
      - $R/Caddyfile:/etc/caddy/Caddyfile:ro
      - standin_data:/data
volumes:
  standin_data:
EOF

export SHOWROOM_PROJECT=opencovers-rehearsal SHOWROOM_ENV_FILE=.env.tunnel
export SHOWROOM_COMPOSE_FILES="compose.tunnel.yaml:$R/standin.yaml" SHOWROOM_BACKUP="$R/start.dump"
dc="docker compose -p $SHOWROOM_PROJECT --env-file .env.tunnel -f compose.tunnel.yaml -f $R/standin.yaml"

$dc up -d --build --wait
until $dc cp cloudflared:/data/caddy/pki/authorities/local/root.crt "$R/ca.crt" 2>/dev/null; do sleep 1; done
export NODE_EXTRA_CA_CERTS="$R/ca.crt"
curl --cacert "$R/ca.crt" -fsS --retry 10 --retry-delay 1 --retry-all-errors "$URL/health"
```

Then the owner's account, the restaurant, the two keys, the starting point, a reset and both smoke runs. The staff app does the account and the keys on a real instance. Here `curl` does, with invented values:

```sh
export SHOWROOM_EMAIL=reservas@example.com SHOWROOM_PASSWORD="$(openssl rand -hex 16)"
api() { curl --cacert "$R/ca.crt" -fsS -b "$R/cookies" -c "$R/cookies" -H "origin: $URL" -H 'content-type: application/json' "$@"; }
printf '{"name":"Reservas","email":"%s","password":"%s"}' "$SHOWROOM_EMAIL" "$SHOWROOM_PASSWORD" |
  api --data @- -o /dev/null "$URL/api/auth/sign-up/email"

scripts/showroom-reset.sh setup
venue="$(api "$URL/v1/venues" | node -pe 'JSON.parse(require("fs").readFileSync(0)).venues[0].id')"
widdot_key="oc_$(openssl rand -hex 16)" preflight_key="oc_$(openssl rand -hex 16)"
printf '{"key":"%s","principal":"widdot","role":"write"}' "$widdot_key" |
  api --data @- -o /dev/null "$URL/v1/venues/$venue/keys"
printf '{"key":"%s","principal":"preflight","role":"write"}' "$preflight_key" |
  api --data @- -o /dev/null "$URL/v1/venues/$venue/keys"
scripts/showroom-reset.sh snapshot

scripts/showroom-reset.sh reset --confirm "$SHOWROOM_PROJECT"
export OPENCOVERS_BASE_URL="$URL" OPENCOVERS_API_KEY="$preflight_key"
node scripts/smoke.mjs
scripts/showroom-reset.sh reset --confirm "$SHOWROOM_PROJECT"
node scripts/smoke.mjs --solo-lectura
```

Both smoke runs end with `smoke: passed`.

To try the procedures above here, use your variables and `"$R/..."` for the files under `~/.local/share`. Here `cloudflared`, the stand-in, is the one line of `$dc ps` that shows a published port. A reset signs you out; to sign in again with `curl`:

```sh
printf '{"email":"%s","password":"%s"}' "$SHOWROOM_EMAIL" "$SHOWROOM_PASSWORD" |
  api --data @- -o /dev/null "$URL/api/auth/sign-in/email"
```

To look at the staff app, open `$URL`, accept the certificate warning, and sign in with `$SHOWROOM_EMAIL` and `$SHOWROOM_PASSWORD`.

When you are done, this deletes the stack, its data, its images and the files:

```sh
$dc down -v --rmi local
rm -rf "$R" .env.tunnel
```
