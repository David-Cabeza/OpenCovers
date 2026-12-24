#!/usr/bin/env bash
# Restore drill from the Storage Box, for a spare machine and never the server (docs/instalar.md). It fetches the
# newest dumps, starts a database of its own, runs scripts/drill.sh and removes what it made. The private keys are
# asked for, passed on standard input and never written to disk.
#
#   sudo bash scripts/drill-box.sh -u uXXXXXX [-b VENUE_ID]
#
#   -u USER       Storage Box user
#   -b VENUE_ID   also restore into the throwaway database and open the venue's blocked data once (blocked:export).
#                 The opened values are thrown away: only the counts are shown
#   -H HOST       default USER.your-storagebox.de
#   -p PORT       default 23
#   -c DIR        where this machine keeps its box key. Default /etc/opencovers-drill
# The messages are in Spanish: they are read next to the Spanish guide.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
# shellcheck source=lib-storagebox.sh
. "$root/scripts/lib-storagebox.sh"

user="" venue="" host="" port=23 dir=/etc/opencovers-drill
while getopts "u:b:H:p:c:" opt; do
  case "$opt" in
    u) user=$OPTARG ;;
    b) venue=$OPTARG ;;
    H) host=$OPTARG ;;
    p) port=$OPTARG ;;
    c) dir=$OPTARG ;;
    *) echo "usage: drill-box.sh -u BOX_USER [-b VENUE_ID] [-H HOST] [-p PORT] [-c DIR]" >&2; exit 2 ;;
  esac
done

fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || fail "ejecútalo con sudo"
[[ "$user" =~ ^[A-Za-z0-9_-]+$ ]] || fail "falta -u con el usuario de la Storage Box (uXXXXXX)"
host=${host:-$user.your-storagebox.de}
for tool in age rclone ssh-keygen ssh-keyscan openssl docker; do
  command -v "$tool" > /dev/null || fail "falta $tool"
done
docker compose version > /dev/null 2>&1 || fail "falta docker compose, o Docker no está en marcha"
[ ! -f "$root/.env.prod" ] || fail "aquí hay un .env.prod: esto parece el servidor. El ensayo se hace en otra máquina"

box_config "$dir" "$user" "$host" "$port" || exit 1
export RCLONE_CONFIG=$dir/rclone.conf
if ! rclone lsf storagebox:opencovers > /dev/null 2>&1; then
  box_key_help "$dir" "$user" "$host" "$port"
  fail "no puedo leer las copias de la Storage Box. Autoriza la llave como arriba y repite"
fi

export COMPOSE_PROJECT_NAME=opencovers-drill
work=$(mktemp -d)
dc() { docker compose -f "$root/compose.prod.yaml" --env-file "$work/env" "$@"; }
cleanup() {
  [ ! -f "$work/env" ] || dc down --volumes > /dev/null 2>&1 || echo "AVISO: borra a mano el proyecto $COMPOSE_PROJECT_NAME" >&2
  rm -rf "$work"
}
trap cleanup EXIT

rclone copy storagebox:opencovers "$work/dumps" --max-age 3h --include 'opencovers-*.dump.age'
[ -n "$(ls "$work/dumps" 2> /dev/null)" ] || fail "no hay ninguna copia de las últimas 3 horas en la Storage Box. Las copias no están llegando"

# Throwaway values: compose refuses to start without them, and this database holds nothing afterwards.
(umask 077 && printf 'POSTGRES_PASSWORD=%s\nBETTER_AUTH_SECRET=%s\nBLOCKLIST_KEY=%s\nBLOCKING=off\n' \
  "$(openssl rand -hex 16)" "$(openssl rand -base64 32)" "$(openssl rand -base64 32)" > "$work/env")
dc --progress quiet up -d --wait db

printf 'Mitad PRIVADA de la clave de copias (empieza por AGE-SECRET-KEY-; no se ve al pegarla): ' >&2
IFS= read -rs dump_key || true
echo >&2
[[ "$dump_key" == AGE-SECRET-KEY-* ]] || fail "eso no es la mitad privada de la clave de copias"

report=/var/log/opencovers-drill.jsonl
# A pipe from a shell builtin: the key is in no command line and in no file.
printf '%s\n' "$dump_key" | bash "$root/scripts/drill.sh" -f "$root/compose.prod.yaml" -e "$work/env" -k - -d "$work/dumps" -o "$report"

if [ -n "$venue" ]; then
  printf 'Mitad PRIVADA de la clave de bloqueo (la línea que empieza por MC4CAQAwBQYDK2Vu; no se ve al pegarla): ' >&2
  IFS= read -rs blocking_key || true
  echo >&2
  dumps=("$work"/dumps/opencovers-*.dump.age)
  printf '%s\n' "$dump_key" | bash "$root/scripts/restore.sh" -f "$root/compose.prod.yaml" -e "$work/env" -k - -L -i "${dumps[${#dumps[@]} - 1]}" > /dev/null
  echo "Preparando la orden blocked:export (la primera vez tarda varios minutos)"
  dc build api > /dev/null
  printf '%s\n' "$blocking_key" | dc run --rm --no-deps -T api pnpm -s blocked:export -- --key-file - --venue "$venue" --reason "ensayo de restauracion" > /dev/null
fi
