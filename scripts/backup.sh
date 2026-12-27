#!/usr/bin/env bash
# Encrypted database backup for a docker compose stack (docs/hardening.md#backups).
#
#   scripts/backup.sh -f compose.prod.yaml -e .env.prod -r /etc/opencovers/backup-recipients.txt -d /var/backups/opencovers
#
# pg_dump -Fc runs inside the `db` service and its output goes straight into `age`, so a plaintext dump never touches
# the disk. The file is encrypted to PUBLIC keys only: the machine that makes backups cannot read them.
#
# KEY SEPARATION: the recipients here are the DUMP key. It is a different key from the BLOCKING key (ADR-0045), whose
# private half opens sealed guest data. Never use one in the other's place: whoever can read a dump can read every
# guest in it, and whoever has the blocking key can open sealed data in the database.
#
# Environment (nothing secret belongs in this repository):
#   BACKUP_RETENTION_DAYS        Days to keep encrypted dumps, local and remote. Default 30.
#   BACKUP_ALLOW_LONG_RETENTION  Set to 1 to accept more than 30. The 30-day rotation is what bounds how long an erased
#                                value survives in a backup (ADR-0045, decision 10). A longer value needs a reason
#                                written in the venue's register. Without this variable the script refuses.
#   BACKUP_REMOTE                Optional off-machine copy: `rclone:REMOTE:PATH` or `scp:USER@HOST:PATH`.
#                                Example, Hetzner Storage Box over SFTP: `rclone:storagebox:opencovers` with an rclone
#                                remote of type sftp (host uXXXX.your-storagebox.de, port 23) made by `rclone config`
#                                on the server. Credentials stay in rclone's config or in ssh keys, never here.
#   BACKUP_PING_OK_URL           Optional address to call (GET, no data) when the run ends well.
#   BACKUP_PING_FAIL_URL         Optional address to call when the run fails. A monitor that also expects the success
#                                call every hour notices a run that never happened. A call that fails is logged and
#                                never fails the backup. The addresses are secrets: they are never printed.
#   BACKUP_VERIFY_IDENTITY       Optional path to an age identity file. When set (a machine that may read backups),
#                                the dump is decrypted and read with `pg_restore --list`. Leave unset on the server.
#   BACKUP_MARK                  Set to 0 to leave no mark (below). update.sh and instalar.sh do, for the dump of an update.
#   DB_USER, DB_NAME             Default opencovers, as in compose.prod.yaml.
#   OC_DOCKER                    The docker command, default `docker`.
#
# A run that does everything, the off-machine copy included, ends by writing TARGET_DIR/.last-good: when it began, in
# seconds and in words (UTC), and its file. A dump in the directory proves less: its run can have failed afterwards.
set -euo pipefail

usage() {
  echo "usage: backup.sh -f COMPOSE_FILE -e ENV_FILE -r RECIPIENTS_FILE -d TARGET_DIR" >&2
  exit 2
}
log() { printf '%s backup: %s\n' "$(date -u +%FT%TZ)" "$*"; }
fail() { printf '%s backup: ERROR: %s\n' "$(date -u +%FT%TZ)" "$*" >&2; exit 1; }

# The address reaches curl on standard input, so it is not in the process list, and curl's own messages are dropped
# because they can quote it. --retry-max-time keeps the whole call under a minute, also when the monitor answers 429 and
# asks to wait. lib-ping.sh holds the same function for the drill: this script keeps its own, so that the copy is made
# when a file beside it is missing and when it is called through a link.
notify() {
  [ -n "$1" ] || return 0
  local status=0 code
  code=$(printf 'url = "%s"\n' "$1" | curl -q --config - --globoff --fail --silent --output /dev/null --max-time 10 \
    --retry 2 --retry-max-time 30 --write-out '%{http_code}' 2> /dev/null) || status=$?
  # curl 8.14 ends with status 0 when it gives up on a long Retry-After: the answer says what happened.
  [ "$status" = 0 ] && [ "$code" -lt 400 ] || log "warning: could not call the $2 address (curl exit $status, answer $code)"
}

partial="" finished=0
on_exit() {
  local status=$?
  [ -z "$partial" ] || rm -f "$partial"
  if [ "$finished" = 1 ]; then
    notify "${BACKUP_PING_OK_URL:-}" success
  else
    notify "${BACKUP_PING_FAIL_URL:-}" failure
    [ "$status" != 0 ] || status=1
  fi
  exit "$status"
}
trap on_exit EXIT

compose="" envfile="" recipients="" target=""
while getopts "f:e:r:d:" opt; do
  case "$opt" in
    f) compose=$OPTARG ;;
    e) envfile=$OPTARG ;;
    r) recipients=$OPTARG ;;
    d) target=$OPTARG ;;
    *) usage ;;
  esac
done
[ -n "$compose" ] && [ -n "$envfile" ] && [ -n "$recipients" ] && [ -n "$target" ] || usage

docker_bin=${OC_DOCKER:-docker}
db_user=${DB_USER:-opencovers}
db_name=${DB_NAME:-opencovers}
retention=${BACKUP_RETENTION_DAYS:-30}

case "$retention" in
  ''|*[!0-9]*) fail "BACKUP_RETENTION_DAYS must be a whole number of days, got '$retention'" ;;
esac
[ "$retention" -ge 1 ] || fail "BACKUP_RETENTION_DAYS must be at least 1"
if [ "$retention" -gt 30 ] && [ "${BACKUP_ALLOW_LONG_RETENTION:-}" != "1" ]; then
  fail "BACKUP_RETENTION_DAYS=$retention is above 30. Erased guest data survives in old dumps until they are deleted, so 30 days is the limit (ADR-0045, decision 10). Set BACKUP_ALLOW_LONG_RETENTION=1 only with a written reason."
fi

[ -f "$compose" ] || fail "compose file not found: $compose"
[ -f "$envfile" ] || fail "env file not found: $envfile"
[ -f "$recipients" ] || fail "recipients file not found: $recipients"
command -v age >/dev/null 2>&1 || fail "age is not installed (apt install age)"
if grep -q 'AGE-SECRET-KEY-' "$recipients"; then
  fail "$recipients holds a private key. It must list public keys (age1...) only"
fi
grep -Eq '^[[:space:]]*(age1|ssh-)' "$recipients" || fail "$recipients lists no recipient (a line starting with age1 or ssh-)"
mkdir -p "$target"
[ -d "$target" ] && [ -w "$target" ] || fail "target directory is not writable: $target"

oc() { "$docker_bin" compose -f "$compose" --env-file "$envfile" "$@"; }

began=$(date -u '+%s %d-%m-%Y %H:%M')
stamp=$(date -u +%Y-%m-%dT%H%M)
name="opencovers-$stamp.dump.age"
# One per run: an update and the hourly timer can dump at once.
partial="$target/.$name.$$.partial"

log "dumping $db_name to $name"
if ! oc exec -T db pg_dump -U "$db_user" -Fc "$db_name" | age -R "$recipients" -o "$partial"; then
  fail "pg_dump or age failed; no backup was written"
fi

[ -s "$partial" ] || fail "the encrypted file is empty"
# age has no list command; a valid age file starts with this header line.
[ "$(head -c 21 "$partial")" = "age-encryption.org/v1" ] || fail "the file is not a valid age file"
size=$(wc -c < "$partial" | tr -d ' ')
[ "$size" -gt 200 ] || fail "the encrypted file is implausibly small ($size bytes)"

if [ -n "${BACKUP_VERIFY_IDENTITY:-}" ]; then
  age -d -i "$BACKUP_VERIFY_IDENTITY" "$partial" | oc exec -T db pg_restore --list > /dev/null \
    || fail "the dump decrypts but pg_restore cannot read it"
  log "verified: decrypts and pg_restore can list it"
fi

# A copy never replaces another: a second one in the same minute takes the seconds in its name.
while [ -e "$target/$name" ]; do
  name="opencovers-$(date -u +%Y-%m-%dT%H%M%S).dump.age"
  [ ! -e "$target/$name" ] || sleep 1
done
mv "$partial" "$target/$name"
log "wrote $target/$name ($size bytes)"

# Local rotation.
mins=$((retention * 1440))
expired=$(find "$target" -maxdepth 1 -name 'opencovers-*.dump.age' -mmin +"$mins" | wc -l | tr -d ' ')
find "$target" -maxdepth 1 -name 'opencovers-*.dump.age' -mmin +"$mins" -delete
kept=$(find "$target" -maxdepth 1 -name 'opencovers-*.dump.age' | wc -l | tr -d ' ')
log "deleted $expired local dump(s) older than $retention days; $kept kept"

# Off-machine copy and its rotation.
if [ -n "${BACKUP_REMOTE:-}" ]; then
  kind=${BACKUP_REMOTE%%:*}
  dest=${BACKUP_REMOTE#*:}
  case "$kind" in
    rclone)
      command -v rclone >/dev/null 2>&1 || fail "rclone is not installed"
      rclone copyto "$target/$name" "$dest/$name" || fail "rclone copy failed"
      rclone delete "$dest" --min-age "${retention}d" --include 'opencovers-*.dump.age' || fail "rclone rotation failed"
      ;;
    scp)
      host=${dest%%:*}
      path=${dest#*:}
      scp -q "$target/$name" "$host:$path/$name" || fail "scp failed"
      ssh "$host" "find '$path' -maxdepth 1 -name 'opencovers-*.dump.age' -mmin +$mins -delete" || fail "remote rotation failed"
      ;;
    *) fail "BACKUP_REMOTE must start with rclone: or scp:" ;;
  esac
  log "copied $name to the remote and rotated it ($retention days)"
fi
if [ "${BACKUP_MARK:-1}" != 0 ]; then
  { printf '%s %s\n' "$began" "$name" > "$target/.last-good.$$" && mv -f "$target/.last-good.$$" "$target/.last-good"; } \
    || log "warning: could not write $target/.last-good, so an update will say that this backup is missing"
fi
log "done"
finished=1
