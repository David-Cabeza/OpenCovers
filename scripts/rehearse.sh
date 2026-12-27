#!/usr/bin/env bash
# The weekly recovery rehearsal (docs/hardening.md#restore-drill), the same on a laptop and in CI:
#
#   scripts/rehearse.sh
#
# A PostgreSQL of its own from compose.yaml, the real migrations, INVENTED data (apps/api/scripts/drill-seed.ts),
# backup.sh with a key made here, drill.sh on that dump, a second restore whose row counts must equal the source's, and
# the API booted on that restored copy. It proves the scripts and the schema, not any real backup.
#
# Needs Docker, age, curl, Node.js and `pnpm install`. Removes its containers, volume and files on the way out.
# REHEARSAL_PG_IMAGE overrides the image of the `db` service. GITHUB_STEP_SUMMARY, if set, gets the outcome.
set -euo pipefail

log() { printf '%s rehearse: %s\n' "$(date -u +%FT%TZ)" "$*"; }
fail() { printf '%s rehearse: ERROR: %s\n' "$(date -u +%FT%TZ)" "$*" >&2; exit 1; }

root=$(cd "$(dirname "$0")/.." && pwd)
for tool in docker age age-keygen curl node; do command -v "$tool" >/dev/null 2>&1 || fail "$tool is not installed"; done

# Nothing from the caller's environment may point backup.sh or restore.sh at a real remote or stack.
unset OC_DOCKER BACKUP_REMOTE BACKUP_VERIFY_IDENTITY BACKUP_RETENTION_DAYS COMPOSE_FILE COMPOSE_PROFILES
unset DRILL_PING_OK_URL DRILL_PING_FAIL_URL
export COMPOSE_PROJECT_NAME="opencovers-rehearsal-$$-$RANDOM"
export DB_USER=postgres DB_NAME=opencovers
restored=opencovers_rehearsal

umask 077
tmp=$(mktemp -d)
api_pid=""
compose="$tmp/compose.yaml"
envfile="$tmp/env"
: > "$envfile"
oc() { docker compose -f "$compose" --env-file "$envfile" "$@"; }

cleanup() {
  local status=$?
  trap '' INT TERM HUP
  set +e
  if [ -n "$api_pid" ]; then kill "$api_pid" 2>/dev/null; wait "$api_pid" 2>/dev/null; fi
  if [ -s "$compose" ] && ! oc down --volumes --remove-orphans --timeout 5 > "$tmp/down.log" 2>&1; then
    cat "$tmp/down.log" >&2
    log "ERROR: could not remove the compose project $COMPOSE_PROJECT_NAME" >&2
    status=1
  fi
  local outcome=pass
  [ "$status" = 0 ] || outcome=fail
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    {
      echo "### Restore rehearsal on invented data: $outcome"
      echo "Duration: ${SECONDS}s. It proves the scripts and the schema, not any real backup."
      echo '```json'
      tail -n 1 "$tmp/drill.jsonl" 2>/dev/null || echo "no drill report: it stopped before the drill"
      echo '```'
    } >> "$GITHUB_STEP_SUMMARY"
  fi
  rm -rf "$tmp"
  log "$outcome in ${SECONDS}s"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# The `db` service of compose.yaml, on a random local port so it never collides with a development database.
cat > "$tmp/override.yaml" <<YAML
services:
  db:
    image: ${REHEARSAL_PG_IMAGE:-postgres:16}
    ports: !override
      - "127.0.0.1::5432"
YAML
docker compose -f "$root/compose.yaml" -f "$tmp/override.yaml" --env-file "$envfile" config > "$compose"

log "starting PostgreSQL as $COMPOSE_PROJECT_NAME"
oc up -d db
# The image's first start listens on the socket only while it initialises, so ask over TCP.
for _ in $(seq 60); do
  if oc exec -T db pg_isready -q -h 127.0.0.1 -U "$DB_USER" -d "$DB_NAME" < /dev/null; then break; fi
  sleep 1
done
oc exec -T db pg_isready -h 127.0.0.1 -U "$DB_USER" -d "$DB_NAME" < /dev/null || fail "PostgreSQL did not start"
address=$(oc port db 5432)
url="postgres://postgres:postgres@127.0.0.1:${address##*:}"

# A bare environment: no .env file and none of the caller's variables, so no mail or other outgoing service is set up.
api_env() { env -i PATH="$PATH" HOME="$HOME" DATABASE_URL="$1" "${@:2}"; }
psql_in() { oc exec -T db psql -U "$DB_USER" -d "$1" -v ON_ERROR_STOP=1 -qAt -F ' ' -c "$2" < /dev/null; }
row_counts() {
  psql_in "$1" "
    SELECT table_schema || '.' || table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text
    FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1"
}

log "migrating and seeding invented data"
for script in src/db/run-migrate.ts scripts/drill-seed.ts; do
  (cd "$root/apps/api" && api_env "$url/$DB_NAME" node --import tsx "$script")
done

age-keygen -o "$tmp/dump.key" 2>/dev/null
age-keygen -y "$tmp/dump.key" > "$tmp/recipients.txt"
bash "$root/scripts/backup.sh" -f "$compose" -e "$envfile" -r "$tmp/recipients.txt" -d "$tmp/backups"
bash "$root/scripts/drill.sh" -f "$compose" -e "$envfile" -k "$tmp/dump.key" -d "$tmp/backups" -o "$tmp/drill.jsonl"

log "restoring again and comparing row counts"
dumps=("$tmp"/backups/*.dump.age)
bash "$root/scripts/restore.sh" -f "$compose" -e "$envfile" -k "$tmp/dump.key" -i "${dumps[0]}" -n "$restored"
row_counts "$DB_NAME" > "$tmp/source.counts"
row_counts "$restored" > "$tmp/restored.counts"
grep -Eq '^public\.reservations [1-9]' "$tmp/source.counts" || fail "the source holds no reservation, so equal counts would prove nothing"
diff -u --label source --label restored "$tmp/source.counts" "$tmp/restored.counts" || fail "row counts differ between the source and the restored copy"
log "$(wc -l < "$tmp/source.counts") tables hold the same rows"

log "booting the API on the restored copy"
key="rehearsal-$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
hash=$(printf %s "$key" | sha256sum | cut -d' ' -f1)
psql_in "$restored" "INSERT INTO api_keys (hash, principal, role) VALUES ('$hash', 'rehearsal', 'read');
  INSERT INTO grants (key_hash, venue_id) VALUES ('$hash', 'drill-venue')"
date=$(psql_in "$restored" "SELECT max(date) FROM reservations")
(cd "$root/apps/api" && exec env -i PATH="$PATH" HOME="$HOME" DATABASE_URL="$url/$restored" PORT=0 node --import tsx src/index.ts) > "$tmp/api.log" 2>&1 &
api_pid=$!
port=""
for _ in $(seq 60); do
  port=$(sed -n 's/^opencovers api listening on port \([0-9]*\).*/\1/p' "$tmp/api.log")
  if [ -n "$port" ] || ! kill -0 "$api_pid" 2>/dev/null; then break; fi
  sleep 1
done
[ -n "$port" ] || { cat "$tmp/api.log" >&2; fail "the API did not start"; }
health=$(curl -fsS --max-time 10 "http://127.0.0.1:$port/health") || fail "/health did not answer"
[[ $health == *'"ok":true'* ]] || fail "/health answered $health"
agenda=$(curl -fsS --max-time 10 -H "apikey: $key" "http://127.0.0.1:$port/v1/venues/drill-venue/agenda?date=$date") \
  || { cat "$tmp/api.log" >&2; fail "the agenda read failed"; }
[[ $agenda == *'Zzdrill 1'* ]] || fail "the agenda of $date does not show the seeded booking"
log "the API is healthy and serves the seeded booking of $date"
