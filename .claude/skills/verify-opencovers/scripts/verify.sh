#!/usr/bin/env bash
# up | doctor | down. One verification instance per worktree: its own database, ports and processes.
set -euo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
NAME="$(basename "$ROOT" | tr -c 'a-zA-Z0-9\n' '_')"
STATE="${TMPDIR:-/tmp}/verify-$NAME"
DB="opencovers_verify_$(echo "$NAME" | tr 'A-Z' 'a-z')"
API_PORT="${API_PORT:-3100}"
WEB_PORT="${WEB_PORT:-5183}"
[ -f "$STATE/env" ] && source "$STATE/env"
export DATABASE_URL="postgres://postgres:postgres@localhost:5432/$DB"

psql_server() { docker exec "$(docker ps -q --filter publish=5432 | head -1)" psql -U postgres -v ON_ERROR_STOP=1 -Atc "$1"; }
busy() { ss -ltn "sport = :$1" | grep -q LISTEN; }
wait_for() { for _ in $(seq 60); do curl -sf -o /dev/null "$1" && return 0; sleep 1; done; echo "not ready: $1" >&2; tail -20 "$STATE"/*.log >&2; return 1; }
# The command line of our process carries the worktree path, so a recycled pid is never mistaken for ours.
ours() { [ -f "$STATE/$1.pid" ] && ps -o args= -p "$(cat "$STATE/$1.pid")" 2>/dev/null | grep -qF "$ROOT"; }

up() {
  if ours api || ours web; then echo "already up (run down first)" >&2; exit 1; fi
  for p in "$API_PORT" "$WEB_PORT"; do
    if busy "$p"; then echo "port $p is taken by another process; set API_PORT/WEB_PORT" >&2; exit 1; fi
  done
  # The shared dev database.
  # Start the existing container as it is: `docker compose up` from a worktree recreates it with this worktree's paths.
  if ! busy 5432; then
    docker start opencovers-db-1 >/dev/null || { echo "no database: run 'docker compose up -d' in the main checkout" >&2; exit 1; }
    for _ in $(seq 30); do psql_server "select 1" >/dev/null 2>&1 && break; sleep 1; done
  fi
  mkdir -p "$STATE"
  printf 'API_PORT=%s\nWEB_PORT=%s\n' "$API_PORT" "$WEB_PORT" > "$STATE/env"
  cd "$ROOT"
  psql_server "drop database if exists $DB with (force)" >/dev/null
  psql_server "create database $DB" >/dev/null
  pnpm db:migrate >"$STATE/migrate.log" 2>&1
  pnpm --filter @opencovers/widget build >"$STATE/widget.log" 2>&1

  # node, not `pnpm start`, so the pid is the server itself and `down` kills exactly it.
  (cd apps/api
   PORT=$API_PORT RATE_LIMIT=off DIETARY=on \
    BETTER_AUTH_URL="http://localhost:$API_PORT" \
    TRUSTED_ORIGINS="http://localhost:$WEB_PORT,http://localhost:5173,http://localhost:$API_PORT" \
    setsid node --import tsx "$ROOT/apps/api/src/index.ts" >"$STATE/api.log" 2>&1 & echo $! >"$STATE/api.pid")
  wait_for "http://localhost:$API_PORT/health"
  ROOT="$ROOT" API_PORT=$API_PORT WEB_PORT=$WEB_PORT \
    setsid node "$ROOT/.claude/skills/verify-opencovers/scripts/web.mjs" >"$STATE/web.log" 2>&1 &
  echo $! >"$STATE/web.pid"
  wait_for "http://localhost:$WEB_PORT/"

  ALLDAY=1 BASE="http://localhost:$API_PORT" pnpm --filter @opencovers/api demo:seed >"$STATE/seed.log" 2>&1
  grep -o 'Booking widget: [^ ]*' "$STATE/seed.log" | sed "s#http://localhost:5173#http://localhost:$WEB_PORT#"
  echo "staff app: http://localhost:$WEB_PORT  (demo@opencovers.test / demo-password-123)"
  echo "state and logs: $STATE"
}

doctor() {
  local bad=0
  check() { if eval "$2" >/dev/null 2>&1; then echo "ok   $1"; else echo "FAIL $1"; bad=1; fi; }
  echo "head $(git -C "$ROOT" log --oneline -1)"
  check "api process is ours" "ours api"
  check "web process is ours" "ours web"
  check "api health on $API_PORT" "curl -sf http://localhost:$API_PORT/health"
  check "staff app on $WEB_PORT" "curl -sf http://localhost:$WEB_PORT/"
  check "demo sign-in through the proxy" "curl -sf -o /dev/null -H 'Origin: http://localhost:$WEB_PORT' -H 'content-type: application/json' -d '{\"email\":\"demo@opencovers.test\",\"password\":\"demo-password-123\"}' http://localhost:$WEB_PORT/api/auth/sign-in/email"
  check "seed has bookings today" "test \$(docker exec \$(docker ps -q --filter publish=5432 | head -1) psql -U postgres -d $DB -Atc \"select count(*) from reservations where starts_at::date = now()::date\") -gt 0"
  return $bad
}

down() {
  for s in web api; do
    if ours "$s"; then kill -- "-$(cat "$STATE/$s.pid")" && echo "stopped $s"; fi
    rm -f "$STATE/$s.pid"
  done
  psql_server "drop database if exists $DB with (force)" >/dev/null && echo "dropped $DB"
  rm -rf "$STATE"
}

case "${1:-}" in up|doctor|down) "$1" ;; *) echo "usage: verify.sh up|doctor|down" >&2; exit 2 ;; esac
