#!/usr/bin/env bash
# Restore drill: proves that a dump made by scripts/backup.sh can be recovered (docs/hardening.md#restore-drill).
#
#   scripts/drill.sh -f compose.yaml -e .env -k /path/to/dump-private.key -d /var/backups/opencovers
#
# It restores the dump with scripts/restore.sh into a database it creates, checks that the database is complete, runs
# every query in scripts/invariants and drops the database, also when it fails or is interrupted. It never touches the
# live database and never starts the API, which could email guests or fire webhooks from restored data.
# Run it on a spare machine: it needs the private DUMP key, which does not belong on the production server.
#
# -d DIR      Use the newest dump of DIR, by the time in its name.
# -i FILE     Use this dump.
# -k FILE     The age private key, as in restore.sh. `-k -` reads it from standard input.
# -a MINUTES  Fail if the dump is older. Default 65, for hourly backups. `-a 0` turns it off, with -i only.
# -v COUNT    Fail if fewer venues were restored. Default 1.
# -s SECONDS  Fail if the restore takes longer. Default 1800.
# -o FILE     Also append the report line to FILE.
#
# The last line of standard output is the report: one JSON object with counts, check names, the dump's file name, size
# and age, seconds and pass or fail. It never holds a row value. Exit status 0 means pass.
# The drill must run from the release the dump's instance runs: a query for a newer schema fails the drill.
#
# Environment: DB_USER, DB_NAME, OC_DOCKER, as in restore.sh.
#   DRILL_PING_OK_URL    Optional address to call (GET, no data) when the drill passes.
#   DRILL_PING_FAIL_URL  Optional address to call when it fails. A monitor that also expects the success call once a week
#                        notices a drill that never ran. The addresses are secrets: they are never printed.
set -euo pipefail

usage() {
  echo "usage: drill.sh -f COMPOSE_FILE -e ENV_FILE -k KEY_FILE|- (-d BACKUP_DIR | -i DUMP.age) [-a MAX_AGE_MINUTES] [-v MIN_VENUES] [-s MAX_SECONDS] [-o REPORT_FILE]" >&2
  exit 2
}
log() { printf '%s drill: %s\n' "$(date -u +%FT%TZ)" "$*"; }

compose="" envfile="" keyfile="" dir="" dump="" report="" max_age=65 min_venues=1 max_seconds=1800
while getopts "f:e:k:d:i:a:v:s:o:" opt; do
  case "$opt" in
    f) compose=$OPTARG ;;
    e) envfile=$OPTARG ;;
    k) keyfile=$OPTARG ;;
    d) dir=$OPTARG ;;
    i) dump=$OPTARG ;;
    a) max_age=$OPTARG ;;
    v) min_venues=$OPTARG ;;
    s) max_seconds=$OPTARG ;;
    o) report=$OPTARG ;;
    *) usage ;;
  esac
done
[ -n "$compose" ] && [ -n "$envfile" ] && [ -n "$keyfile" ] || usage
if { [ -z "$dir" ] && [ -z "$dump" ]; } || { [ -n "$dir" ] && [ -n "$dump" ]; }; then usage; fi
for n in "$max_age" "$min_venues" "$max_seconds"; do
  case "$n" in ''|*[!0-9]*) usage ;; esac
done
[ "$max_seconds" -ge 1 ] || usage
if [ "$max_age" = 0 ] && [ -z "$dump" ]; then
  echo "drill.sh: -a 0 is for -i only. With -d the age of the newest dump is what shows that backups still run" >&2
  exit 2
fi

docker_bin=${OC_DOCKER:-docker}
db_user=${DB_USER:-opencovers}
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib-ping.sh
. "$here/lib-ping.sh"

start=$(date +%s)
reason="" file="" bytes=null age_minutes=null restore_seconds=null migrations=null venues=null checks_run=0
failed=() warnings=()
drill_db="" created=0 tmp=""

fail() { reason=$*; printf '%s drill: ERROR: %s\n' "$(date -u +%FT%TZ)" "$*" >&2; exit 1; }
oc() { "$docker_bin" compose -f "$compose" --env-file "$envfile" "$@"; }
psql_admin() { oc exec -T db psql -U "$db_user" -d postgres -v ON_ERROR_STOP=1 -qAt "$@" < /dev/null; }
# SQL from standard input against the restored database. Errors show their SQLSTATE only: a message can quote a row.
query() {
  local out
  if out=$(oc exec -T db psql -U "$db_user" -d "$drill_db" -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate -qAt 2> "$tmp/query.err"); then
    printf '%s' "$out"
  else
    grep -Eo 'ERROR:  [0-9A-Z]{5}' "$tmp/query.err" >&2 || true
    return 1
  fi
}

json_list() {
  local out="" item
  for item in "$@"; do out+="${out:+,}$item"; done
  printf '%s' "$out"
}

finish() {
  local status=$? result=pass quoted=() item line
  trap '' INT TERM HUP
  set +e
  if [ "$created" = 1 ] && ! psql_admin -c "DROP DATABASE IF EXISTS \"$drill_db\" WITH (FORCE)" > /dev/null 2>&1; then
    log "ERROR: could not drop $drill_db. It holds a copy of the guest data: drop it by hand" >&2
    failed+=("throwaway_database_not_dropped")
  fi
  [ -z "$tmp" ] || rm -rf "$tmp"
  if [ "$status" -ne 0 ] || [ "${#failed[@]}" -gt 0 ]; then result=fail; fi
  if [ "$result" = fail ] && [ -z "$reason" ]; then
    if [ "${#failed[@]}" -gt 0 ]; then reason="checks failed"; else reason="stopped with status $status"; fi
  fi
  # bash 3.2 (macOS) takes an empty list for an unset one under set -u: every list that can be empty needs the `+` form.
  for item in ${failed[@]+"${failed[@]}"}; do quoted+=("\"$item\""); done
  line=$(printf '{"at":"%s","result":"%s","reason":"%s","file":"%s","bytes":%s,"age_minutes":%s,"restore_seconds":%s,"total_seconds":%s,"migrations":%s,"venues":%s,"checks_run":%s,"failed":[%s],"warnings":{%s}}' \
    "$(date -u +%FT%TZ)" "$result" "$reason" "$file" "$bytes" "$age_minutes" "$restore_seconds" "$(( $(date +%s) - start ))" \
    "$migrations" "$venues" "$checks_run" "$(json_list ${quoted[@]+"${quoted[@]}"})" "$(json_list ${warnings[@]+"${warnings[@]}"})")
  printf '%s\n' "$line"
  if [ -n "$report" ] && ! printf '%s\n' "$line" >> "$report"; then result=fail; fi
  # Standard error: the report stays the last line of standard output.
  if [ "$result" = pass ]; then
    notify "${DRILL_PING_OK_URL:-}" success >&2
    exit 0
  fi
  notify "${DRILL_PING_FAIL_URL:-}" failure >&2
  exit 1
}
trap finish EXIT
trap 'reason=interrupted; exit 129' HUP
trap 'reason=interrupted; exit 130' INT
trap 'reason=interrupted; exit 143' TERM

[ -f "$compose" ] || fail "compose file not found"
[ -f "$envfile" ] || fail "env file not found"
if [ "$keyfile" != "-" ] && [ ! -f "$keyfile" ]; then fail "key file not found"; fi
command -v age >/dev/null 2>&1 || fail "age is not installed (apt install age)"

if [ -n "$dir" ]; then
  [ -d "$dir" ] || fail "backup directory not found"
  shopt -s nullglob
  # The second dump of one minute carries seconds too. Plain byte order puts it after the first, so it counts as newer.
  dumps=()
  LC_COLLATE=C
  for candidate in "$dir"/opencovers-[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9][0-9][0-9]*.dump.age; do
    [[ ${candidate##*/} =~ T([0-9]{4}|[0-9]{6})\.dump\.age$ ]] && dumps+=("$candidate")
  done
  shopt -u nullglob
  [ "${#dumps[@]}" -gt 0 ] || fail "no dump in the backup directory"
  dump=${dumps[${#dumps[@]}-1]}
fi
[ -f "$dump" ] || fail "dump not found"
file=$(basename "$dump" | tr -c 'A-Za-z0-9._\n-' '_')
bytes=$(wc -c < "$dump" | tr -d ' ')

# backup.sh puts the UTC start of the dump in the name, which survives a copy. A renamed file falls back to its mtime.
if [[ $file =~ ^opencovers-([0-9]{4}-[0-9]{2}-[0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})?\.dump\.age$ ]]; then
  made=$(date -u -d "${BASH_REMATCH[1]} ${BASH_REMATCH[2]}:${BASH_REMATCH[3]}" +%s) || fail "the dump's name holds no valid time"
else
  made=$(stat -c %Y "$dump")
fi
age_seconds=$(( start - made ))
age_minutes=$(( age_seconds / 60 ))
if [ "$max_age" != 0 ]; then
  [ "$age_seconds" -ge -300 ] || fail "the dump is dated in the future"
  [ "$age_seconds" -le $(( max_age * 60 )) ] || fail "the dump is older than $max_age minutes"
fi

umask 077
tmp=$(mktemp -d)
drill_db="opencovers_drill_${start}_$$_$RANDOM"
exists=$(psql_admin -c "SELECT 1 FROM pg_database WHERE datname = '$drill_db'") || fail "cannot reach the database server"
[ -z "$exists" ] || fail "the throwaway database already exists"

log "restoring $file into $drill_db"
created=1
restore_start=$(date +%s)
status=0
# --foreground keeps Ctrl-C reaching the restore. restore.sh's output stays in a private file: pg_restore errors quote rows.
timeout --foreground -k 30 "$max_seconds" bash "$here/restore.sh" -f "$compose" -e "$envfile" -k "$keyfile" -i "$dump" -n "$drill_db" \
  > "$tmp/restore.out" 2> "$tmp/restore.err" || status=$?
restore_seconds=$(( $(date +%s) - restore_start ))
if [ "$status" = 124 ] || [ "$restore_seconds" -gt "$max_seconds" ]; then
  failed+=("restore_time_limit")
  fail "the restore took longer than $max_seconds seconds"
fi
if [ "$status" != 0 ]; then
  grep ' restore: ERROR: ' "$tmp/restore.err" >&2 || true
  failed+=("restore")
  fail "restore.sh failed. Run it by hand to see why"
fi

log "restored in ${restore_seconds}s, checking it"
# Constraints and triggers a restore can lose without any query noticing on today's rows (ADR-0003, ADR-0048, ADR-0049).
if missing=$(query <<'SQL'
SELECT 'missing_constraint_' || w.name
FROM (VALUES
  ('table_allocations_no_overlap', 'x'), ('api_keys_role', 'c'), ('reservations_status', 'c'),
  ('reservations_party_size', 'c'), ('reservations_window', 'c'), ('reservations_late_only_booked', 'c'),
  ('tables_seats', 'c'), ('venue_memberships_role', 'c'), ('waitlist_status', 'c'), ('waitlist_party_size', 'c'),
  ('waitlist_seated_reservation', 'c')) w(name, type)
WHERE NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
                  WHERE n.nspname = 'public' AND c.conname = w.name AND c.contype::text = w.type)
UNION ALL
SELECT 'missing_trigger_' || w.name
FROM (VALUES ('table_allocations_follow_reservation'), ('reservations_allocations_follow'),
  ('reservations_contact_key_follows')) w(name)
WHERE NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgname = w.name AND NOT t.tgisinternal AND t.tgenabled IN ('O', 'A'));
SQL
); then
  for name in $missing; do failed+=("$name"); done
else
  failed+=("schema_query_error")
fi

if migrations=$(query <<< 'SELECT count(*) FROM drizzle.__drizzle_migrations;'); then
  [ "$migrations" -ge 1 ] || failed+=("no_migrations_recorded")
else
  migrations=null
  failed+=("no_migrations_recorded")
fi
if venues=$(query <<< 'SELECT count(*) FROM public.venues;'); then
  [ "$venues" -ge "$min_venues" ] || failed+=("too_few_venues")
else
  venues=null
  failed+=("too_few_venues")
fi

shopt -s nullglob
checks=("$here"/invariants/*.sql)
shopt -u nullglob
[ "${#checks[@]}" -gt 0 ] || failed+=("no_invariant_queries")
for check in ${checks[@]+"${checks[@]}"}; do
  name=$(basename "$check" .sql)
  checks_run=$(( checks_run + 1 ))
  if ! rows=$(printf 'SELECT count(*) FROM (\n%s\n) q;\n' "$(cat "$check")" | query) || [[ ! $rows =~ ^[0-9]+$ ]]; then
    log "check $name: the query failed"
    failed+=("$name:query_error")
  elif [ "$rows" != 0 ]; then
    if grep -q '^-- drill: warn' "$check"; then
      log "check $name: warning, $rows row(s)"
      warnings+=("\"$name\":$rows")
    else
      log "check $name: failed, $rows row(s)"
      failed+=("$name")
    fi
  fi
done

if [ "${#failed[@]}" -eq 0 ]; then log "pass"; else log "fail: ${failed[*]}"; fi
