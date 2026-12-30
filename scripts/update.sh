#!/usr/bin/env bash
# Update an instance to a pinned release, with a backup first (docs/deploy.md#updating-a-pinned-instance).
#
#   scripts/update.sh -f compose.prod.yaml -e .env.prod -r /etc/opencovers/backup-recipients.txt -d /var/backups/opencovers v0.3.0
#
# The instance's checkout stays at a release tag (vX.Y.Z). The steps, in this order, and any failure stops the rest:
#   1. refuse a dirty working tree, and a tag that is not vX.Y.Z or does not exist after `git fetch --tags`;
#   2. run scripts/backup.sh and check that it wrote a new, valid encrypted file. No backup, no update. There is no flag
#      and no variable that skips this step;
#   3. check out the tag (detached), rebuild and restart the API, then the rest of the stack;
#   4. wait for the API's /health/ready to answer ok (database reached, migrations applied), a bounded number of tries.
#      A release from before that route answers 404 there, and its /health is asked instead, so a rollback works.
# It prints the previous ref, the new ref, the backup file and how to go back. It never restores a backup and never
# deletes anything: the data path of a rollback is a deliberate act (scripts/restore.sh into a NEW database).
#
# Options: -f COMPOSE_FILE (default $COMPOSE_FILE), -e ENV_FILE, -r RECIPIENTS_FILE and -d BACKUP_DIR (both as backup.sh).
# Environment: the variables of backup.sh apply to the backup step. OC_DOCKER is the docker command, default `docker`.
#   UPDATE_HEALTH_TRIES (default 30) and UPDATE_HEALTH_INTERVAL (seconds, default 2) bound the health wait.
set -euo pipefail

usage() {
  echo "usage: update.sh [-f COMPOSE_FILE] -e ENV_FILE -r RECIPIENTS_FILE -d BACKUP_DIR vX.Y.Z" >&2
  echo "       COMPOSE_FILE defaults to \$COMPOSE_FILE" >&2
  exit 2
}
log() { printf '%s update: %s\n' "$(date -u +%FT%TZ)" "$*"; }
fail() { printf '%s update: ERROR: %s\n' "$(date -u +%FT%TZ)" "$*" >&2; exit 1; }

compose=${COMPOSE_FILE:-} envfile="" recipients="" target=""
while getopts "f:e:r:d:" opt; do
  case "$opt" in
    f) compose=$OPTARG ;;
    e) envfile=$OPTARG ;;
    r) recipients=$OPTARG ;;
    d) target=$OPTARG ;;
    *) usage ;;
  esac
done
shift $((OPTIND - 1))
[ "$#" -eq 1 ] || usage
tag=$1
[ -n "$compose" ] && [ -n "$envfile" ] && [ -n "$recipients" ] && [ -n "$target" ] || usage

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=$(cd "$here/.." && pwd)
docker_bin=${OC_DOCKER:-docker}
tries=${UPDATE_HEALTH_TRIES:-30}
interval=${UPDATE_HEALTH_INTERVAL:-2}
case "$tries$interval" in ''|*[!0-9]*) fail "UPDATE_HEALTH_TRIES and UPDATE_HEALTH_INTERVAL must be whole numbers" ;; esac

g() { git -C "$root" "$@"; }
oc() { "$docker_bin" compose -f "$compose" --env-file "$envfile" "$@"; }

[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "'$tag' is not a release tag (vX.Y.Z). An instance runs a release, not a branch or a commit"
[ -f "$compose" ] || fail "compose file not found: $compose"
[ -f "$envfile" ] || fail "env file not found: $envfile"
[ -f "$here/backup.sh" ] || fail "scripts/backup.sh not found next to this script"
g rev-parse --git-dir >/dev/null 2>&1 || fail "$root is not a git checkout"
[ -z "$(g status --porcelain)" ] || fail "the working tree has uncommitted changes; commit or discard them first"

if [ -n "$(g remote)" ]; then
  log "fetching tags"
  g fetch --tags --quiet || fail "git fetch --tags failed; no tag can be trusted to be current"
fi
g rev-parse -q --verify "refs/tags/$tag^{commit}" >/dev/null || fail "tag $tag does not exist in this checkout"
new_sha=$(g rev-parse "refs/tags/$tag^{commit}")

prev_sha=$(g rev-parse HEAD)
prev_ref=$(g describe --tags --exact-match HEAD 2>/dev/null || g symbolic-ref -q --short HEAD 2>/dev/null || echo "$prev_sha")
prev_version=$(g describe --tags --always HEAD)
log "running $prev_version ($prev_ref, ${prev_sha:0:12}); target $tag (${new_sha:0:12})"

# Backup first, and check its result without trusting its exit status alone.
mkdir -p "$target"
before=$(find "$target" -maxdepth 1 -name 'opencovers-*.dump.age' | sort)
log "running backup.sh"
BACKUP_MARK=0 bash "$here/backup.sh" -f "$compose" -e "$envfile" -r "$recipients" -d "$target" || fail "the backup failed; nothing was changed"
after=$(find "$target" -maxdepth 1 -name 'opencovers-*.dump.age' | sort)
backup_file=$(comm -13 <(printf '%s\n' "$before") <(printf '%s\n' "$after") | tail -n 1)
[ -n "$backup_file" ] || fail "backup.sh wrote no new file in $target; nothing was changed"
[ -s "$backup_file" ] || fail "the backup file is empty: $backup_file; nothing was changed"
[ "$(head -c 21 "$backup_file")" = "age-encryption.org/v1" ] || fail "the backup file is not a valid age file: $backup_file; nothing was changed"
log "backup ok: $backup_file"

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
force it: put the backup above in place with scripts/restore.sh -L. First look which restore.sh you have after going
back, as docs/hardening.md#restore says: an old one deletes the live database first and leaves old access open.
This script never restores and never deletes anything.
HELP
}

checked_out=0
trap '[ "$?" -eq 0 ] || [ "$checked_out" -eq 0 ] || rollback_help' EXIT

log "checking out $tag"
g checkout --quiet --detach "refs/tags/$tag"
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
If $tag applied a migration the old code may not run on the new schema. Then put the backup in place with
scripts/restore.sh -L. First look which restore.sh you have after going back, as docs/hardening.md#restore says: an old one
deletes the live database first and leaves old access open. See docs/deploy.md#updating-a-pinned-instance.
DONE
