#!/usr/bin/env bash
# Update an instance to a pinned version, with a backup first (docs/deploy.md#updating-a-pinned-instance).
#
#   scripts/update.sh -f compose.prod.yaml -e .env.prod -r /etc/opencovers/backup-recipients.txt -d /var/backups/opencovers v0.3.0
#
# The instance's checkout stays at a release tag (vX.Y.Z), or at a commit of main that scripts/instalar.sh chose
# (ADR-0059). This script does NOT check that a commit passed CI: scripts/instalar.sh does before it calls this one.
# The steps, in this order, and any failure stops the rest:
#   1. refuse a dirty working tree; a ref that is neither vX.Y.Z nor a full commit id; a tag that does not exist after
#      `git fetch --tags`; and a commit that is not in origin/main;
#   2. run scripts/backup.sh and check that it wrote a new, valid encrypted file. No backup, no update. There is no flag
#      and no variable that skips this step. With -k, the API stops first and that file is restored into a new database,
#      whose row counts must equal the live ones. The copy stays, so there is a way back;
#   3. check out the version (detached), rebuild and restart the API, then the rest of the stack;
#   4. wait for the API's /health/ready to answer ok (database reached, migrations applied), a bounded number of tries.
#      A release from before that route answers 404 there, and its /health is asked instead, so a rollback works.
# It prints the previous ref, the new ref, the backup file and how to go back. It never restores a backup and never
# deletes anything: the data path of a rollback is a deliberate act (scripts/restore.sh into a NEW database).
#
# Options: -f COMPOSE_FILE (default $COMPOSE_FILE), -e ENV_FILE, -r RECIPIENTS_FILE and -d BACKUP_DIR (both as backup.sh).
#   -k KEY_FILE an age identity that RECIPIENTS_FILE encrypts to, as restore.sh takes it. It proves the backup.
# Environment: the variables of backup.sh apply to the backup step. OC_DOCKER is the docker command, default `docker`.
#   UPDATE_ROOT is the checkout to move, default the one this script is in. UPDATE_BRANCH is where a commit id must be,
#   default main. UPDATE_COPY_DB is the database -k restores into, default opencovers_previous; it must not exist.
#   UPDATE_OVERRIDE is one more compose file for every compose command here; scripts/instalar.sh keeps the web closed
#   to writes with it until it has checked the new version.
#   UPDATE_HEALTH_TRIES (default 30) and UPDATE_HEALTH_INTERVAL (seconds, default 2) bound the health wait.
set -euo pipefail

usage() {
  echo "usage: update.sh [-f COMPOSE_FILE] -e ENV_FILE -r RECIPIENTS_FILE -d BACKUP_DIR [-k KEY_FILE] vX.Y.Z|COMMIT" >&2
  echo "       COMPOSE_FILE defaults to \$COMPOSE_FILE" >&2
  exit 2
}
log() { printf '%s update: %s\n' "$(date -u +%FT%TZ)" "$*"; }
fail() { printf '%s update: ERROR: %s\n' "$(date -u +%FT%TZ)" "$*" >&2; exit 1; }

compose=${COMPOSE_FILE:-} envfile="" recipients="" target="" keyfile=""
while getopts "f:e:r:d:k:" opt; do
  case "$opt" in
    f) compose=$OPTARG ;;
    e) envfile=$OPTARG ;;
    r) recipients=$OPTARG ;;
    d) target=$OPTARG ;;
    k) keyfile=$OPTARG ;;
    *) usage ;;
  esac
done
shift $((OPTIND - 1))
[ "$#" -eq 1 ] || usage
tag=$1
[ -n "$compose" ] && [ -n "$envfile" ] && [ -n "$recipients" ] && [ -n "$target" ] || usage

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=$(cd "${UPDATE_ROOT:-$here/..}" && pwd)
docker_bin=${OC_DOCKER:-docker}
tries=${UPDATE_HEALTH_TRIES:-30}
interval=${UPDATE_HEALTH_INTERVAL:-2}
case "$tries$interval" in ''|*[!0-9]*) fail "UPDATE_HEALTH_TRIES and UPDATE_HEALTH_INTERVAL must be whole numbers" ;; esac

g() { git -C "$root" "$@"; }
oc() { "$docker_bin" compose -f "$compose" ${UPDATE_OVERRIDE:+-f "$UPDATE_OVERRIDE"} --env-file "$envfile" "$@"; }

if [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then ref="refs/tags/$tag"
elif [[ "$tag" =~ ^[0-9a-f]{40}$ ]]; then ref=$tag
else fail "'$tag' is not a release tag (vX.Y.Z) or a full commit id. An instance runs a fixed version, not a branch"
fi
[ -f "$compose" ] || fail "compose file not found: $compose"
[ -f "$envfile" ] || fail "env file not found: $envfile"
[ -f "$here/backup.sh" ] || fail "scripts/backup.sh not found next to this script"
g rev-parse --git-dir >/dev/null 2>&1 || fail "$root is not a git checkout"
[ -z "$(g status --porcelain)" ] || fail "the working tree has uncommitted changes; commit or discard them first"

if [ -n "$(g remote)" ]; then
  log "fetching tags"
  g fetch --tags --quiet || fail "git fetch --tags failed; no tag can be trusted to be current"
fi
g rev-parse -q --verify "$ref^{commit}" >/dev/null || fail "$tag does not exist in this checkout"
new_sha=$(g rev-parse "$ref^{commit}")
if [ "$ref" = "$tag" ]; then
  branch=${UPDATE_BRANCH:-main}
  g merge-base --is-ancestor "$new_sha" "refs/remotes/origin/$branch" 2>/dev/null || fail "$tag is not in origin/$branch"
  log "note: this script does not check that $tag passed CI; check it before you use it (scripts/instalar.sh does)"
fi
[ -z "$keyfile" ] || [ -f "$keyfile" ] || fail "key file not found: $keyfile"

prev_sha=$(g rev-parse HEAD)
prev_ref=$(g describe --tags --exact-match HEAD 2>/dev/null || g symbolic-ref -q --short HEAD 2>/dev/null || echo "$prev_sha")
prev_version=$(g describe --tags --always HEAD)
log "running $prev_version ($prev_ref, ${prev_sha:0:12}); target $tag (${new_sha:0:12})"

stopped=0 checked_out=0
on_exit() {
  local status=$?
  [ "$status" -ne 0 ] || return 0
  if [ "$checked_out" -eq 1 ]; then
    rollback_help
  elif [ "$stopped" -eq 1 ]; then
    oc start api >&2 || printf 'update: ERROR: the API is stopped and did not start again\n' >&2
  fi
}
trap on_exit EXIT

# The copy that -k leaves can only be compared with, and go back to, a database nobody is writing.
if [ -n "$keyfile" ]; then
  log "stopping the API"
  stopped=1
  oc stop api || fail "the API did not stop; nothing was changed"
fi

# Backup first, and check its result without trusting its exit status alone.
mkdir -p "$target"
before=$(find "$target" -maxdepth 1 -name 'opencovers-*.dump.age' | sort)
log "running backup.sh"
bash "$here/backup.sh" -f "$compose" -e "$envfile" -r "$recipients" -d "$target" || fail "the backup failed; nothing was changed"
after=$(find "$target" -maxdepth 1 -name 'opencovers-*.dump.age' | sort)
backup_file=$(comm -13 <(printf '%s\n' "$before") <(printf '%s\n' "$after") | tail -n 1)
[ -n "$backup_file" ] || fail "backup.sh wrote no new file in $target; nothing was changed"
[ -s "$backup_file" ] || fail "the backup file is empty: $backup_file; nothing was changed"
[ "$(head -c 21 "$backup_file")" = "age-encryption.org/v1" ] || fail "the backup file is not a valid age file: $backup_file; nothing was changed"
log "backup ok: $backup_file"

if [ -n "$keyfile" ]; then
  db_user=${DB_USER:-opencovers}
  copy_db=${UPDATE_COPY_DB:-opencovers_previous}
  counts() {
    oc exec -T db psql -U "$db_user" -d "$1" -v ON_ERROR_STOP=1 -qAt -F ' ' -c "
      SELECT table_schema || '.' || table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text
      FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1" < /dev/null
  }
  log "restoring the backup into $copy_db"
  bash "$here/restore.sh" -f "$compose" -e "$envfile" -k "$keyfile" -i "$backup_file" -n "$copy_db" \
    || fail "the backup could not be restored; nothing was changed"
  live=$(counts "${DB_NAME:-opencovers}") && restored=$(counts "$copy_db") && [ -n "$live" ] \
    || fail "the rows of the copy could not be counted; nothing was changed"
  [ "$live" = "$restored" ] || fail "the restored copy does not hold the same rows as the database; nothing was changed"
  log "the backup restores, with the same rows: $copy_db"
fi

rollback_help() {
  cat >&2 <<HELP

Previous ref:  $prev_ref ($prev_sha)
New ref:       $tag ($new_sha)
Backup:        $backup_file

To go back to the code:
  git -C "$root" checkout --detach $prev_sha
  $docker_bin compose -f $compose --env-file $envfile build
  $docker_bin compose -f $compose --env-file $envfile up -d --no-build --wait api
  $docker_bin compose -f $compose --env-file $envfile up -d --no-build
  (for a previous release tag, scripts/update.sh ... $prev_ref does the same and takes a new backup first)
Migrations only go forward. If $tag applied a migration, the previous code may not run on the new schema. Then do not
force it: restore the backup above into a NEW database with scripts/restore.sh, check it, and switch deliberately.
This script never restores and never deletes anything.
HELP
}

log "checking out $tag"
g checkout --quiet --detach "$ref"
checked_out=1

log "building and starting the stack"
# Built once, then the API alone, then the rest. One `up` for everything stops Caddy before it starts the new API,
# while Caddy holds requests for it, so Caddy is killed with them. The same if Caddy goes while a migration still runs,
# hence --wait. A second build would replace the API again (ADR-0057).
oc build
oc up -d --no-build --wait api || fail "the API did not become healthy; read the logs with: $docker_bin compose -f $compose --env-file $envfile logs api --tail 100"
oc up -d --no-build

log "waiting for the API (up to $tries tries, ${interval}s apart)"
probe="const get = (path) => fetch('http://localhost:3000' + path); get('/health/ready').then(r => r.status === 404 ? get('/health') : r).then(r => r.json()).then(j => process.exit(j.ok === true ? 0 : 1)).catch(() => process.exit(1))"
healthy=0
for ((i = 1; i <= tries; i++)); do
  if oc exec -T api node -e "$probe" >/dev/null 2>&1; then healthy=1; break; fi
  sleep "$interval"
done
[ "$healthy" -eq 1 ] || fail "the API was not ready after $tries tries; read the logs with: $docker_bin compose -f $compose --env-file $envfile logs api --tail 100"

new_version=$(g describe --tags --always HEAD)
log "updated: $prev_version -> $new_version"
cat <<DONE

Previous ref:  $prev_ref ($prev_sha)
New ref:       $tag ($new_sha), version $new_version
Backup:        $backup_file

To roll the code back, for a previous release tag:
  scripts/update.sh -f $compose -e $envfile -r $recipients -d $target $prev_ref
Otherwise: git checkout --detach $prev_sha, then, with \`$docker_bin compose -f $compose --env-file $envfile\`, run
\`build\`, \`up -d --no-build --wait api\` and \`up -d --no-build\`.
If $tag applied a migration the old code may not run on the new schema. Then restore the backup into a NEW database
with scripts/restore.sh, check it, and switch deliberately. See docs/deploy.md#updating-a-pinned-instance.
DONE
