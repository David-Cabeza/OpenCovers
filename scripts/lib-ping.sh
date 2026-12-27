# shellcheck shell=bash
# How a drill tells a monitor how it ended, shared by drill.sh and drill-box.sh. The caller defines `log`.
# backup.sh has the same function of its own: the hourly copy must not depend on a file beside it.

# notify URL OUTCOME. The address is a secret: it reaches curl on standard input, so it is not in the process list, and
# curl's own messages are dropped because they can quote it. A call that fails is logged and never fails the caller.
# --retry-max-time keeps the whole call under a minute, also when the monitor answers 429 and asks to wait.
notify() {
  [ -n "$1" ] || return 0
  local status=0 code
  code=$(printf 'url = "%s"\n' "$1" | curl -q --config - --globoff --fail --silent --output /dev/null --max-time 10 \
    --retry 2 --retry-max-time 30 --write-out '%{http_code}' 2> /dev/null) || status=$?
  # curl 8.14 ends with status 0 when it gives up on a long Retry-After: the answer says what happened.
  [ "$status" = 0 ] && [ "$code" -lt 400 ] || log "warning: could not call the $2 address (curl exit $status, answer $code)"
}
