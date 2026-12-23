#!/usr/bin/env bash
# Starts the PostgreSQL 16 preinstalled on the ubuntu-24.04 runner as the test server, so CI downloads no database image.
# Usage: scripts/ci-postgres.sh [database]. Serves postgres://postgres:postgres@localhost:5432/<database>.
# CI only: it drops the runner's cluster and gives up durability for speed. Never copy these settings to a server with real data.
set -euo pipefail

[ "${CI:-}" = true ] || { echo "ci-postgres.sh destroys the local PostgreSQL 16 cluster; it runs in CI only" >&2; exit 1; }
database=${1:-opencovers_test}
locale=en_US.UTF-8

locale -a | grep -qix 'en_US\.utf-\?8' || sudo locale-gen "$locale"

# A new cluster, so that template0 and template1 (which the tests create their databases from) get the locale too.
# The settings are the ones of the official postgres:16 image, which production and compose.yaml run.
if pg_lsclusters -h | grep -q '^16 *main '; then sudo pg_dropcluster --stop 16 main; fi
sudo pg_createcluster 16 main --port 5432 --locale "$locale" --encoding UTF8 \
  -o TimeZone=Etc/UTC -o log_timezone=Etc/UTC -o "datestyle=iso, mdy" -o "lc_messages=$locale" \
  -o max_connections=100 -o shared_buffers=128MB -o password_encryption=scram-sha-256 -o ssl=off \
  -o fsync=off -o synchronous_commit=off -o full_page_writes=off \
  -- --auth-host=scram-sha-256
sudo systemctl daemon-reload
sudo systemctl start postgresql@16-main.service

sudo -u postgres psql -p 5432 -v ON_ERROR_STOP=1 -v db="$database" <<'SQL'
ALTER USER postgres PASSWORD 'postgres';
CREATE DATABASE :"db";
SQL

# Read back over TCP with the password, as the tests connect. The log shows each value; a different one fails the job.
query() { PGPASSWORD=postgres psql -h localhost -p 5432 -U postgres -d "$database" -v ON_ERROR_STOP=1 -tAc "$1"; }
wrong=0
expect() {
  local got
  got=$(query "$2")
  echo "$1 = $got"
  [ "$got" = "$3" ] || { echo "::error::PostgreSQL $1 is '$got', expected '$3'"; wrong=1; }
}
setting() { expect "$1" "SHOW $1" "$2"; }

echo "server_version = $(query 'SHOW server_version')"
expect "major version" "SELECT current_setting('server_version_num')::int / 10000" 16
setting TimeZone Etc/UTC
setting DateStyle "ISO, MDY"
setting lc_messages "$locale"
setting server_encoding UTF8
setting max_connections 100
setting shared_buffers 128MB
setting password_encryption scram-sha-256
setting fsync off
setting synchronous_commit off
setting full_page_writes off
for db in template1 "$database"; do
  expect "$db (encoding, provider, collate, ctype)" \
    "SELECT concat_ws(' ', pg_encoding_to_char(encoding), datlocprovider, datcollate, datctype) FROM pg_database WHERE datname = '$db'" \
    "UTF8 c $locale $locale"
done
expect "TCP auth methods" "SELECT string_agg(DISTINCT auth_method, ',') FROM pg_hba_file_rules WHERE type LIKE 'host%'" scram-sha-256
expect "password hash" "SELECT split_part(rolpassword, '\$', 1) FROM pg_authid WHERE rolname = 'postgres'" SCRAM-SHA-256
exit "$wrong"
