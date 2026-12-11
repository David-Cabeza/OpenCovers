#!/bin/sh
# Records every clip, wide and narrow, each pass on a fresh database. Needs the staff app (:5173) running and
# port 3000 free. See ../../FEATURES.md.
set -eu
site="$(cd "$(dirname "$0")/../.." && pwd)"
export DATABASE_URL=postgres://postgres:postgres@localhost:5432/opencovers_proto
api=
stop() { if [ -n "$api" ]; then kill "$api" 2>/dev/null || true; wait "$api" 2>/dev/null || true; api=; fi; }
trap stop EXIT
for variant in wide mobile; do
  sh "$site/scripts/record/reset.sh" >/dev/null
  # Started without pnpm in between, so that $! is the server itself.
  (cd "$site/../api" && exec node --import tsx src/index.ts) >/dev/null 2>&1 &
  api=$!
  curl -s -o /dev/null --retry 60 --retry-delay 1 --retry-connrefused http://localhost:3000/api/auth/get-session
  key=$(ALLDAY=1 pnpm --dir "$site/../.." demo:seed 2>&1 | sed -n 's/.*"OPENCOVERS_API_KEY": "\([^"]*\)".*/\1/p' | head -1)
  [ "$variant" = mobile ] && flag=--mobile || flag=
  node "$site/scripts/record/record.mjs" $flag
  [ "$variant" = wide ] && OPENCOVERS_API_KEY="$key" node "$site/scripts/record/agents.mjs"
  stop
done
