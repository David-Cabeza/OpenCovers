#!/usr/bin/env bash
# Puts our own demo instance ("showroom") back to its starting point: restores the starting-point backup and seeds it
# again with scripts/showroom-seed.mjs. It erases the database. Run it on the host of the stack, from the checkout.
#
# First time, with the stack up and the owner's account created in the staff app:
#   scripts/showroom-reset.sh setup      creates the showroom venue, its tables and services
#   (register the integrator's key in the staff app)
#   scripts/showroom-reset.sh snapshot   takes the starting-point backup and marks the database as the showroom
# Then, as often as wanted:
#   scripts/showroom-reset.sh            says what it will erase, asks, restores and seeds
#
#   --confirm PROJECT    answer the question beforehand, for a run with no terminal
#   --no-seed            restore only: the starting point, with no bookings
#   --allow-key-change   restore although the keys differ from the backup's
#   --replace            snapshot: overwrite an existing backup
#
#   SHOWROOM_PROJECT        compose project of the stack. Default: opencovers-showroom
#   SHOWROOM_COMPOSE_FILES  compose files, separated by ":". Default: compose.prod.yaml
#   SHOWROOM_ENV_FILE       compose env file. Default: .env.prod
#   SHOWROOM_BACKUP         default: ~/.local/share/opencovers-showroom/PROJECT.dump
#   SHOWROOM_VENUE_NAME     default: El Patio de la Encina
#   SHOWROOM_EMAIL, SHOWROOM_PASSWORD  the owner's account. Asked for when unset. Not stored.
#
# It refuses a stack in demo mode, a database that holds sandboxes, an API whose database is not the stack's own, and
# a venue other than the showroom's. A reset also needs the mark that `snapshot` leaves, which only a database with
# the showroom venue and no booking, guest or waitlist entry can get. The backup holds password and key hashes.
#
# Exit status: 0 done, 1 refused or failed, 2 bad usage.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

die() { printf 'showroom: %s\n' "$*" >&2; exit 1; }
say() { printf 'showroom: %s\n' "$*"; }
usage() {
  printf 'usage: scripts/showroom-reset.sh [setup | snapshot | reset] [--confirm PROJECT] [--no-seed] [--allow-key-change] [--replace]\n' >&2
  exit 2
}

command=reset
confirm=""
seed=yes
allow_key_change=no
replace=no
while [ $# -gt 0 ]; do
  case "$1" in
    setup | snapshot | reset) command="$1" ;;
    --confirm) [ $# -ge 2 ] || usage; confirm="$2"; shift ;;
    --no-seed) seed=no ;;
    --allow-key-change) allow_key_change=yes ;;
    --replace) replace=yes ;;
    *) usage ;;
  esac
  shift
done

project="${SHOWROOM_PROJECT:-opencovers-showroom}"
env_file="${SHOWROOM_ENV_FILE:-.env.prod}"
backup="${SHOWROOM_BACKUP:-$HOME/.local/share/opencovers-showroom/$project.dump}"
export SHOWROOM_VENUE_NAME="${SHOWROOM_VENUE_NAME:-El Patio de la Encina}"
[[ "$project" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "SHOWROOM_PROJECT is not a compose project name"
[ -f "$env_file" ] || die "no env file at $env_file (set SHOWROOM_ENV_FILE)"

compose=(docker compose -p "$project" --env-file "$env_file")
IFS=: read -r -a compose_files <<<"${SHOWROOM_COMPOSE_FILES:-compose.prod.yaml}"
for file in "${compose_files[@]}"; do
  [ -f "$file" ] || die "no compose file at $file (set SHOWROOM_COMPOSE_FILES)"
  compose+=(-f "$file")
done
dc() { "${compose[@]}" "$@"; }

scratch=showroom_restore
retired=showroom_retired

# in_db 'script' [args]: a shell in the db container. psql and friends connect over its local socket.
in_db() { dc exec -T db sh -c "$@"; }
# query DATABASE SQL
query() {
  printf '%s\n' "$2" | in_db 'PGOPTIONS="-c client_min_messages=warning" exec psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1"' sh "$1"
}
# admin SQL: a statement about databases themselves
admin() { query postgres "$1"; }

require_stack() {
  local service
  for service in db api; do
    [ -n "$(dc ps -q --status running "$service" </dev/null)" ] ||
      die "no running $service service in compose project $project (set SHOWROOM_PROJECT and SHOWROOM_COMPOSE_FILES)"
  done
}

# Facts of the running stack that tell it apart from the public demo and from a database it does not own.
guard_stack() {
  local demo target
  demo="$(dc exec -T api sh -c 'printf %s "${DEMO_MODE:-}"' </dev/null)"
  [ -z "$demo" ] || [ "$demo" = 0 ] || die "refused: the api of project $project has DEMO_MODE set. This is the public demo."
  public_url="$(dc exec -T api sh -c 'printf %s "${BETTER_AUTH_URL:-}"' </dev/null)"
  case "$public_url" in
    *demo.opencovers.dev*) die "refused: the api of project $project answers as $public_url, the public demo" ;;
  esac
  target="$(dc exec -T api node -e 'const u = new URL(process.env.DATABASE_URL); process.stdout.write(u.hostname + u.pathname)' </dev/null)"
  db_name="$(dc exec -T db sh -c 'printf %s "$POSTGRES_DB"' </dev/null)"
  db_user="$(dc exec -T db sh -c 'printf %s "$POSTGRES_USER"' </dev/null)"
  [[ "$db_name" =~ ^[a-z0-9_]+$ && "$db_user" =~ ^[a-z0-9_]+$ ]] || die "unexpected database or user name"
  [ "$target" = "db/$db_name" ] || die "refused: the api uses a database at $target, not the db service of this stack"
}

# guard_database DATABASE: no sandbox, and no venue but the showroom's.
guard_database() {
  [ "$(query "$1" 'select count(*) from demo_sandbox')" = 0 ] || die "refused: database $1 holds demo sandboxes"
  local others
  others="$(printf "select count(*) from venues where name <> :'name';\n" |
    in_db 'exec psql -X -q -A -t -v ON_ERROR_STOP=1 -v name="$2" -U "$POSTGRES_USER" -d "$1"' sh "$1" "$SHOWROOM_VENUE_NAME")"
  [ "$others" = 0 ] || die "refused: database $1 holds a venue that is not \"$SHOWROOM_VENUE_NAME\". This is not the showroom."
  [ "$(query "$1" 'select count(*) from venues')" -le 1 ] || die "refused: database $1 holds more than one venue"
}

# marked_venue DATABASE: the venue id `snapshot` recorded, empty when the database has no mark.
marked_venue() {
  [ "$(query "$1" "select to_regclass('showroom.marker') is not null")" = t ] || return 0
  query "$1" 'select m.venue_id from showroom.marker m join venues v on v.id = m.venue_id'
}

guest_rows() {
  query "$1" 'select (select count(*) from reservations) + (select count(*) from guests) + (select count(*) from waitlist)'
}

# Every key and grant, to compare two databases. Never printed.
key_state() {
  query "$1" "select k.hash, k.principal, k.role, coalesce(g.venue_id, '') from api_keys k left join grants g on g.key_hash = k.hash order by 1, 4"
}

key_names() {
  query "$1" "select coalesce(string_agg(principal || ' (' || role || ')', ', ' order by principal, role), 'none') from api_keys"
}

ask_account() {
  if [ -z "${SHOWROOM_EMAIL:-}" ]; then
    [ -t 0 ] || die "set SHOWROOM_EMAIL and SHOWROOM_PASSWORD, or run from a terminal"
    read -r -p "Owner's email: " SHOWROOM_EMAIL
  fi
  if [ -z "${SHOWROOM_PASSWORD:-}" ]; then
    [ -t 0 ] || die "set SHOWROOM_EMAIL and SHOWROOM_PASSWORD, or run from a terminal"
    read -r -s -p "Owner's password: " SHOWROOM_PASSWORD
    printf '\n'
  fi
  export SHOWROOM_EMAIL SHOWROOM_PASSWORD
}

# The seed runs inside the api container, so it can only reach the instance this script is working on. The password
# crosses by environment variable name, never as an argument.
run_seed() {
  dc exec -T -e SHOWROOM_EMAIL -e SHOWROOM_PASSWORD -e SHOWROOM_VENUE_NAME api sh -c \
    'SHOWROOM_BASE_URL="http://127.0.0.1:${PORT:-3000}" SHOWROOM_ORIGIN="$BETTER_AUTH_URL" exec node --input-type=module - "$@"' \
    sh "$@" <scripts/showroom-seed.mjs
}

wait_for_api() {
  local attempt
  for attempt in $(seq 1 90); do
    if dc exec -T api node -e 'fetch(`http://127.0.0.1:${process.env.PORT || 3000}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' </dev/null >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  die "the api did not answer /health in time: see docker compose -p $project logs api"
}

require_stack
guard_stack
guard_database "$db_name"

if [ "$command" = setup ]; then
  [ "$(guest_rows "$db_name")" = 0 ] || die "refused: the database already holds bookings or guests"
  ask_account
  run_seed --setup-only
  say "next: register the integrator's key in the staff app, then run: scripts/showroom-reset.sh snapshot"
  exit 0
fi

if [ "$command" = snapshot ]; then
  [ "$(query "$db_name" 'select count(*) from venues')" = 1 ] || die "no showroom venue yet: run scripts/showroom-reset.sh setup"
  [ "$(guest_rows "$db_name")" = 0 ] ||
    die "refused: the starting point holds no booking, guest or waitlist entry. On a showroom, run: scripts/showroom-reset.sh reset --no-seed"
  [ ! -e "$backup" ] || [ "$replace" = yes ] || die "a backup exists at $backup: pass --replace to overwrite it"
  query "$db_name" 'create schema if not exists showroom;
    create table if not exists showroom.marker (venue_id text not null);
    delete from showroom.marker;
    insert into showroom.marker select id from venues;' >/dev/null
  umask 077
  mkdir -p "$(dirname "$backup")"
  part="$backup.part"
  trap 'rm -f "$part"' EXIT
  in_db 'exec pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' </dev/null >"$part"
  mv "$part" "$backup"
  say "starting point saved to $backup"
  say "keys in it: $(key_names "$db_name")"
  exit 0
fi

[ -s "$backup" ] || die "no backup at $backup: run scripts/showroom-reset.sh snapshot first"
live_venue="$(marked_venue "$db_name")"
[ -n "$live_venue" ] ||
  die "refused: database $db_name of project $project has no showroom mark. Only a database marked by snapshot is erased."

stopped=no
cleanup() {
  local status=$?
  admin "drop database if exists $scratch with (force)" >/dev/null 2>&1 || true
  if [ "$stopped" = yes ]; then
    say "starting the api again" >&2
    dc start api </dev/null >/dev/null 2>&1 || say "could not start the api: docker compose -p $project start api" >&2
  fi
  exit "$status"
}
trap cleanup EXIT

# The backup is restored and checked beside the live database, which stays as it is until the swap.
admin "drop database if exists $scratch with (force)" >/dev/null
admin "create database $scratch owner \"$db_user\"" >/dev/null
in_db 'exec pg_restore --exit-on-error --no-owner -U "$POSTGRES_USER" -d "$1"' sh "$scratch" <"$backup" ||
  die "the backup at $backup does not restore. Nothing was erased."
guard_database "$scratch"
[ "$(marked_venue "$scratch")" = "$live_venue" ] ||
  die "refused: the backup is not of this showroom (its mark or venue differs). Nothing was erased."
[ "$(guest_rows "$scratch")" = 0 ] || die "refused: the backup holds bookings or guests. Nothing was erased."
if [ "$(key_state "$db_name")" != "$(key_state "$scratch")" ]; then
  say "keys now:       $(key_names "$db_name")" >&2
  say "keys in backup: $(key_names "$scratch")" >&2
  [ "$allow_key_change" = yes ] ||
    die "refused: the keys changed since the backup, and a reset would undo that. Nothing was erased. Pass --allow-key-change to take the backup's keys, then register keys again and run snapshot --replace."
fi

if [ "$seed" = yes ]; then
  ask_account
  run_seed --check || die "the seed could not run on this instance. Nothing was erased."
fi

cat <<EOF
This erases the database of compose project $project (${public_url:-no public URL}), venue "$SHOWROOM_VENUE_NAME":
  $(query "$db_name" "select format('%s reservations, %s guests, %s waitlist entries, %s webhooks', (select count(*) from reservations), (select count(*) from guests), (select count(*) from waitlist), (select count(*) from webhook_endpoints))")
and every other change made since the backup of $(date -r "$backup" '+%Y-%m-%d %H:%M'): settings, accounts and sign-ins.
EOF
if [ -z "$confirm" ]; then
  [ -t 0 ] || die "no terminal to ask on: pass --confirm $project. Nothing was erased."
  read -r -p "Type the project name ($project) to go on: " confirm
fi
[ "$confirm" = "$project" ] || die "not confirmed. Nothing was erased."

started=$SECONDS
stopped=yes
dc stop api </dev/null >/dev/null 2>&1 || die "could not stop the api. Nothing was erased."
# One transaction: the live database is replaced entirely or not at all.
admin "drop database if exists $retired with (force)" >/dev/null
admin "select pg_terminate_backend(pid) from pg_stat_activity where datname in ('$db_name', '$scratch') and pid <> pg_backend_pid()" >/dev/null
admin "begin; alter database \"$db_name\" rename to $retired; alter database $scratch rename to \"$db_name\"; commit;" >/dev/null
admin "drop database $retired with (force)" >/dev/null
say "backup restored"
dc start api </dev/null >/dev/null 2>&1 || die "could not start the api"
stopped=no
wait_for_api

if [ "$seed" = yes ]; then
  run_seed || die "restored, but the seed failed: the instance is at its starting point or partly seeded. Run the reset again."
else
  say "no seed: the instance is at its starting point"
  say "keys: $(key_names "$db_name")"
fi
say "reset done in $((SECONDS - started)) s"
