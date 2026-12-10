#!/bin/sh
# Rebuilds the throwaway database the clips are recorded against. Stop the API first. See ../../FEATURES.md.
set -eu
cd "$(dirname "$0")/../../../.."
sql() { docker compose exec -T db psql -q -U postgres -c "$1"; }
sql "DROP DATABASE IF EXISTS opencovers_proto WITH (FORCE)"
sql "CREATE DATABASE opencovers_proto"
export DATABASE_URL=postgres://postgres:postgres@localhost:5432/opencovers_proto
pnpm db:migrate
