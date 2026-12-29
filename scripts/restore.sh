#!/usr/bin/env bash
# Restores an encrypted dump made by scripts/backup.sh (docs/hardening.md#restore).
#
#   scripts/restore.sh -f compose.prod.yaml -e .env.prod -k /path/to/dump-private.key -i opencovers-2026-12-09T0300.dump.age
#
# -k FILE  The age private key (the DUMP key, not the BLOCKING key). `-k -` reads it from standard input. It is never
#          copied or stored; keep it off the production server and run this on a spare machine.
# -n NAME  Name of the new database. Default `opencovers_restore`. It is created here and must not exist.
# -L       Put the copy in the place of the live database named by DB_NAME (default `opencovers`). Without -L the script
#          refuses that name. Stop the API first (`oc stop api web`): a booking taken meanwhile would be lost.
#
# With -L the copy is restored into `DB_NAME_restoring` and checked there. Only then do the two databases change names,
# in one transaction. The one from before is `DB_NAME_replaced_`, the time and the copy's number, until it is deleted,
# once the server confirms the change. A run that does not reach its end says NOT CHANGED, CHANGED or NOT KNOWN, and
# where the database from before is. It needs disk for both, and says so before it starts.
#
# The dump is decrypted into a pipe, so no plaintext copy is written to disk.
set -euo pipefail

usage() {
  echo "usage: restore.sh -f COMPOSE_FILE -e ENV_FILE -k KEY_FILE|- -i DUMP.age [-n NEW_DB_NAME] [-L]" >&2
  exit 2
}
log() { printf '%s restore: %s\n' "$(date -u +%FT%TZ)" "$*"; }
fail() { printf '%s restore: ERROR: %s\n' "$(date -u +%FT%TZ)" "$*" >&2; exit 1; }

compose="" envfile="" keyfile="" dump="" newdb="opencovers_restore" live=0
while getopts "f:e:k:i:n:L" opt; do
  case "$opt" in
    f) compose=$OPTARG ;;
    e) envfile=$OPTARG ;;
    k) keyfile=$OPTARG ;;
    i) dump=$OPTARG ;;
    n) newdb=$OPTARG ;;
    L) live=1 ;;
    *) usage ;;
  esac
done
[ -n "$compose" ] && [ -n "$envfile" ] && [ -n "$keyfile" ] && [ -n "$dump" ] || usage

docker_bin=${OC_DOCKER:-docker}
db_user=${DB_USER:-opencovers}
live_db=${DB_NAME:-opencovers}

[ -f "$compose" ] || fail "compose file not found: $compose"
[ -f "$envfile" ] || fail "env file not found: $envfile"

oc() { "$docker_bin" compose -f "$compose" --env-file "$envfile" "$@"; }
psql_in() { oc exec -T db psql -U "$db_user" -d "$1" -v ON_ERROR_STOP=1 -qAt "${@:2}"; }
psql_admin() { psql_in postgres "$@" < /dev/null; }
# An empty answer is no answer: the client in the container can be cut off, or the server gone, with nothing said.
drop() {
  local name sql=(-c "SET client_min_messages = warning")
  for name in "$@"; do sql+=(-c "DROP DATABASE IF EXISTS \"$name\" WITH (FORCE)"); done
  [ "$(psql_admin "${sql[@]}" -c "SELECT 'done'")" = done ]
}
# The number of a database, which it keeps when it is renamed, or `none`.
oid_of() {
  local oid
  oid=$(psql_admin -c "SELECT coalesce((SELECT oid::text FROM pg_database WHERE datname = '$1'), 'none')") && [ -n "$oid" ] && printf '%s' "$oid"
}
replaced_names() {
  local names
  names=$(psql_admin -c "SELECT coalesce(string_agg(datname, ' ' ORDER BY datname), 'none') FROM pg_database WHERE starts_with(datname, '${live_db}_replaced')") \
    && [ -n "$names" ] && printf '%s' "$names"
}
drop_replaced() {
  local names
  names=$(replaced_names) || return 1
  # shellcheck disable=SC2086
  [ "$names" = none ] || drop $names
}
# Whether the change was made. One whose client was cut off can still be running in the server: without the copy it can
# only fail, so the copy goes first, if it still has its own name, and the answer that follows is final.
settle() { drop "$target" && now=$(oid_of "$live_db"); }
insist() {
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    if "$@"; then return 0; fi
    sleep 1
  done
  return 1
}

here="docker compose -f $compose --env-file $envfile"
# The copy is made in $target. With -L that name is this script's own, so what a cut run left there can go.
target=$newdb replaced="" making=0 finished=0 changed=no kept=""
if [ "$live" = "1" ]; then target=${live_db}_restoring; fi

on_exit() {
  # A signal can arrive when bash has started a command, such as one side of a pipe, and does not wait for it yet. Then it
  # waits here, and the first command of this function ends with the status of that one, not with its own.
  : || true
  [ "$finished" = 0 ] || return 0
  trap '' INT TERM HUP
  if [ "$making" = 1 ] && ! drop "$target"; then
    log "$target was left half made and holds guest data. Delete it: $here exec db dropdb --force -U $db_user $target" >&2
  fi
  [ "$live" = "1" ] || return 0
  case "$changed" in
    no) log "NOT CHANGED: this run did not touch the live database. $live_db is the same one as before. Correct the cause and run this again, or go on with it: $here up -d$kept" >&2 ;;
    yes) log "CHANGED: $live_db is now the restored copy, whole and checked, but the server has stopped answering. The database from before is $replaced, if it is still there. Start the service: $here up -d. Then delete the one from before, which holds guest data: $here exec db dropdb --if-exists --force -U $db_user $replaced" >&2 ;;
    *) log "NOT KNOWN: the server stopped answering during the change, so $live_db is either the database from before or the restored copy, whole in both cases. Do not start the API yet. Look: $here up -d --wait db, and then $here exec db psql -U $db_user -d postgres -l. $tell. To put the copy in place, run this again: it deletes neither until the new copy is known to be good" >&2 ;;
  esac
}
trap on_exit EXIT

[ -f "$dump" ] || fail "dump not found: $dump"
if [ "$keyfile" != "-" ] && [ ! -f "$keyfile" ]; then fail "key file not found: $keyfile"; fi
case "$newdb" in
  ''|[0-9]*|*[!a-z0-9_]*) fail "database name must be lowercase letters, digits and underscores, not starting with a digit" ;;
esac
if [ "$newdb" = "$live_db" ] && [ "$live" != "1" ]; then
  fail "'$newdb' is the live database. Restore into a new one (default opencovers_restore) on a spare machine, or pass -L to put the copy in its place"
fi
if [ "$live" = "1" ]; then newdb=$live_db; fi
command -v age >/dev/null 2>&1 || fail "age is not installed (apt install age)"

start=$(date +%s)
exists=$(oid_of "$target") || fail "the database server does not answer. Start it: $here up -d --wait db"
if [ "$live" = "1" ]; then
  earlier=$(replaced_names) && drop "$target" || fail "the database server stopped answering"
  if [ "$earlier" != none ]; then
    kept=". The database from before an earlier run is still here: $earlier"
    log "an earlier run ended after its change, so $live_db is the copy it restored. The database from before it is still here, and stays until this copy is in place: $earlier"
  fi
else
  [ "$exists" = none ] || fail "database $newdb already exists. Pick another name with -n, or drop it first"
fi

# A full disk stops PostgreSQL, and the live database with it. The copy takes about what the live database does, or nine
# times its dump (measured on 150,000 bookings), and while it is written PostgreSQL's log takes up to twice that, 1 GB at most.
size_kb=$(psql_admin -c "SELECT coalesce(max(pg_database_size(oid)), 0) / 1024 FROM pg_database WHERE datname = '$live_db'") || size_kb=0
dump_kb=$(( $(wc -c < "$dump") * 9 / 1024 ))
if [ "$dump_kb" -gt "$size_kb" ]; then size_kb=$dump_kb; fi
log_kb=$(( size_kb * 2 ))
if [ "$log_kb" -gt 1048576 ]; then log_kb=1048576; fi
need_kb=$(( size_kb + log_kb ))
free_kb=$(oc exec -T db df -Pk "$(psql_admin -c "SHOW data_directory")" < /dev/null | awk 'NR == 2 { print $4 }') || free_kb=""
if [[ ! $free_kb =~ ^[0-9]+$ ]]; then
  log "could not read how much disk is free. The copy needs about $(( need_kb / 1024 + 1 )) MB"
elif [ "$free_kb" -lt "$need_kb" ]; then
  fail "not enough disk: the copy needs about $(( need_kb / 1024 + 1 )) MB beside what there is now, and $(( free_kb / 1024 )) MB are free. Free some or enlarge the disk, or restore on another machine"
fi

making=1
oid=$(psql_admin -c "CREATE DATABASE \"$target\" OWNER \"$db_user\"" -c "SELECT oid FROM pg_database WHERE datname = '$target'")
[ -n "$oid" ] || fail "the database server stopped answering"

log "restoring $(basename "$dump") into $target"
ends=()
age -d -i "$keyfile" "$dump" | oc exec -T db pg_restore -U "$db_user" -d "$target" --no-owner --exit-on-error || ends=("${PIPESTATUS[@]}")
# 141: age was cut off because pg_restore had already stopped.
case "${ends[0]:-0}" in
  0 | 141) [ "${#ends[@]}" = 0 ] || fail "the dump opens with this key, but PostgreSQL could not restore it whole (its message is above). It is not a database dump, it was damaged before it was encrypted, or the disk filled up. Try an earlier dump" ;;
  *) fail "the dump cannot be read whole (age says why above). With 'no identity matched' it is the wrong key. Otherwise the file is cut or damaged: fetch it again, or use an earlier one" ;;
esac

# A mail that was waiting when the dump was made may have left since, or be for a guest erased since. None may leave by
# itself: the venue sees which bookings to check (ADR-0060).
psql_in "$target" <<'SQL' || fail "the mails that were waiting in the dump could not be stopped"
DO $$ BEGIN
  IF to_regclass('public.email_outbox') IS NOT NULL THEN
    UPDATE public.email_outbox SET state = 'uncertain', last_error = 'restored', finished_at = now() WHERE state = 'pending';
  END IF;
END $$;
SQL

log "Row counts per table (counts only):"
psql_in "$target" -F ' ' < /dev/null -c "
  SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text
  FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1"

if [ "$live" = "1" ]; then
  # A live database that cannot be read, which may be why it is being replaced, names no venue.
  live_venues=$(psql_in "$live_db" -c "SELECT coalesce(json_agg(id), '[]') FROM public.venues" < /dev/null 2> /dev/null) || live_venues='[]'
  whose=$(psql_in "$target" -v live="$live_venues" <<'SQL'
SELECT CASE
  WHEN NOT EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations) OR NOT EXISTS (SELECT 1 FROM public.venues) THEN 'empty'
  WHEN :'live' <> '[]' AND NOT EXISTS (SELECT 1 FROM public.venues WHERE id IN (SELECT json_array_elements_text(:'live'))) THEN 'another'
  ELSE 'ours' END;
SQL
  ) || fail "the dump is not of an OpenCovers database. Check that -i names the right file"
  case "$whose" in
    ours) ;;
    another) fail "the dump is of another instance: it has none of the venues of $live_db. Check that -i names the right file. If you do mean to replace $live_db with it, delete $live_db yourself first and run this again" ;;
    *) fail "the dump holds no venue. Check that -i names the right file" ;;
  esac

  before=$(oid_of "$live_db") || fail "the database server stopped answering"
  # The server gives each copy a number of its own, so the name is unique.
  replaced=${live_db}_replaced_$(date -u +%Y%m%d_%H%M%S)_$oid
  # From here to the end the script does not stop at a signal. The docker client does, and takes the answer with it.
  trap '' INT TERM HUP
  making=0 changed=unknown
  tell="If $replaced is in the list, that is the database from before and $live_db is the copy. If it is not, $live_db is the database from before"
  [ "$before" != none ] || tell="There was no database from before: if $live_db is in the list, it is the copy"
  swap=(-c BEGIN -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('$live_db', '$target')")
  if [ "$before" != none ]; then swap+=(-c "ALTER DATABASE \"$live_db\" RENAME TO \"$replaced\""); fi
  # The division fails, and undoes the change, if another run put its own database under that name meanwhile.
  swap+=(-c "ALTER DATABASE \"$target\" RENAME TO \"$live_db\"" \
    -c "SELECT 1 / count(*) FROM pg_database WHERE datname = '$live_db' AND oid = $oid" -c COMMIT -c "SELECT 'changed'")
  if [[ $(psql_admin "${swap[@]}") == *changed ]]; then
    changed=yes
  else
    insist settle || fail "the copy is whole, but the server does not say whether it took the place of $live_db"
    if [ "$now" = "$oid" ]; then
      changed=yes
    else
      changed=no
      fail "the copy is whole, but it did not take the place of $live_db: this run was cut, or something is still connected to it (the reason is above). Stop the API ($here stop api web) and run this again"
    fi
  fi
  insist drop_replaced || fail "the copy took the place of $live_db, but the database from before could not be deleted"
fi
finished=1
secs=$(( $(date +%s) - start ))
log "restored in ${secs}s into $newdb"

cat <<TXT

After a restore, before the venue uses this database (docs/hardening.md#restore):
  1. List the erasures made since the dump's date, from each venue's register of rights requests.
  2. Run each of them again, in order (POST /v1/venues/{venueId}/erasure or the MCP tool reservation.erasure).
  3. Let retention run (hourly, or restart the API) so it expires and seals what passed its period.
  4. Write in the venue's register that the restore happened and which erasures you replayed.
Drill record: time to restore ${secs}s, dump size $(wc -c < "$dump" | tr -d ' ') bytes, rows checked above.
TXT
