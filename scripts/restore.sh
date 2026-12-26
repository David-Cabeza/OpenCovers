#!/usr/bin/env bash
# Restores an encrypted dump made by scripts/backup.sh into a NEW database (docs/hardening.md#restore).
#
#   scripts/restore.sh -f compose.prod.yaml -e .env.prod -k /path/to/dump-private.key -i opencovers-2026-12-09T0300.dump.age
#
# -k FILE  The age private key (the DUMP key, not the BLOCKING key). `-k -` reads it from standard input. It is never
#          copied or stored; keep it off the production server and run this on a spare machine.
# -n NAME  Name of the new database. Default `opencovers_restore`. It is created here and must not exist.
# -L       Restore over the live database named by DB_NAME (default `opencovers`): drops it and creates it again.
#          Without -L the script refuses that name. Stop the API first (`oc stop api web`).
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
[ -f "$dump" ] || fail "dump not found: $dump"
if [ "$keyfile" != "-" ] && [ ! -f "$keyfile" ]; then fail "key file not found: $keyfile"; fi
case "$newdb" in
  ''|[0-9]*|*[!a-z0-9_]*) fail "database name must be lowercase letters, digits and underscores, not starting with a digit" ;;
esac
if [ "$newdb" = "$live_db" ] && [ "$live" != "1" ]; then
  fail "'$newdb' is the live database. Restore into a new one (default opencovers_restore) on a spare machine, or pass -L to overwrite it on purpose"
fi
if [ "$live" = "1" ]; then newdb=$live_db; fi
command -v age >/dev/null 2>&1 || fail "age is not installed (apt install age)"

oc() { "$docker_bin" compose -f "$compose" --env-file "$envfile" "$@"; }
psql_admin() { oc exec -T db psql -U "$db_user" -d postgres -v ON_ERROR_STOP=1 -qAt "$@" < /dev/null; }

start=$(date +%s)
if [ "$live" = "1" ]; then
  log "overwriting the live database $newdb"
  psql_admin -c "DROP DATABASE IF EXISTS \"$newdb\" WITH (FORCE)" > /dev/null
else
  exists=$(psql_admin -c "SELECT 1 FROM pg_database WHERE datname = '$newdb'")
  [ -z "$exists" ] || fail "database $newdb already exists. Pick another name with -n, or drop it first"
fi
psql_admin -c "CREATE DATABASE \"$newdb\" OWNER \"$db_user\"" > /dev/null

log "restoring $(basename "$dump") into $newdb"
if [ "$keyfile" = "-" ]; then identity="-"; else identity=$keyfile; fi
age -d -i "$identity" "$dump" | oc exec -T db pg_restore -U "$db_user" -d "$newdb" --no-owner --exit-on-error \
  || fail "decrypt or pg_restore failed"

# A mail that was waiting when the dump was made may have left since, or be for a guest erased since. None may leave by
# itself: the venue sees which bookings to check (ADR-0060). The same statement is in docs/hardening.md#restore.
oc exec -T db psql -U "$db_user" -d "$newdb" -v ON_ERROR_STOP=1 -q <<'SQL' \
  || fail "restored, but the mails that were waiting could not be stopped. Do not start the API on $newdb"
DO $$ BEGIN
  IF to_regclass('public.email_outbox') IS NOT NULL THEN
    UPDATE public.email_outbox SET state = 'uncertain', last_error = 'restored', finished_at = now() WHERE state = 'pending';
  END IF;
END $$;
SQL
secs=$(( $(date +%s) - start ))

log "restored in ${secs}s. Row counts per table (counts only):"
oc exec -T db psql -U "$db_user" -d "$newdb" -qAt -F ' ' < /dev/null -c "
  SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text
  FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1"

cat <<TXT

After a restore, before the venue uses this database (docs/hardening.md#restore):
  1. List the erasures made since the dump's date, from each venue's register of rights requests.
  2. Run each of them again, in order (POST /v1/venues/{venueId}/erasure or the MCP tool reservation.erasure).
  3. Let retention run (hourly, or restart the API) so it expires and seals what passed its period.
  4. Write in the venue's register that the restore happened and which erasures you replayed.
Drill record: time to restore ${secs}s, dump size $(wc -c < "$dump" | tr -d ' ') bytes, rows checked above.
TXT
