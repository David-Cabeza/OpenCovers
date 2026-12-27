# shellcheck shell=bash
# How a run tells a monitor how it ended, shared by backup.sh, drill.sh and drill-box.sh. The caller defines `log`.

# notify URL OUTCOME. The address is a secret: it reaches curl on standard input, so it is not in the process list, and
# curl's own messages are dropped because they can quote it. A call that fails is logged and never fails the caller.
notify() {
  [ -n "$1" ] || return 0
  local status=0
  printf 'url = "%s"\n' "$1" | curl -q --config - --globoff --fail --silent --output /dev/null --max-time 10 --retry 2 \
    2> /dev/null || status=$?
  [ "$status" = 0 ] || log "warning: could not call the $2 address (curl exit $status)"
}
