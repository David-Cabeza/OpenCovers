#!/usr/bin/env bash
# Sets up the hourly encrypted backup of compose.prod.yaml to a Hetzner Storage Box, with a systemd timer
# (docs/instalar.md). Safe to run again: it rewrites its own files and keeps the key and the addresses it already has.
#
#   sudo bash scripts/backup-setup.sh -u uXXXXXX -r age1...
#
#   -u USER    Storage Box user
#   -r KEY     public half of the backup key (age1...)
#   -H HOST    default USER.your-storagebox.de
#   -p PORT    default 23
#   -c DIR     where its files live. Default /etc/opencovers
#
# It asks for the two addresses a monitor gives: one called when a run works, one when it fails.
# The messages are in Spanish: they are read next to the Spanish guide.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
# shellcheck source=lib-storagebox.sh
. "$root/scripts/lib-storagebox.sh"

user="" recipient="" host="" port=23 dir=/etc/opencovers
while getopts "u:r:H:p:c:" opt; do
  case "$opt" in
    u) user=$OPTARG ;;
    r) recipient=$OPTARG ;;
    H) host=$OPTARG ;;
    p) port=$OPTARG ;;
    c) dir=$OPTARG ;;
    *) echo "usage: backup-setup.sh -u BOX_USER -r AGE_PUBLIC_KEY [-H HOST] [-p PORT] [-c DIR]" >&2; exit 2 ;;
  esac
done

fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || fail "ejecútalo con sudo"
[[ "$user" =~ ^[A-Za-z0-9_-]+$ ]] || fail "falta -u con el usuario de la Storage Box (uXXXXXX)"
[[ "$recipient" =~ ^age1[0-9a-z]{58}$ ]] || fail "-r tiene que ser la mitad PÚBLICA de la clave de copias: empieza por age1"
host=${host:-$user.your-storagebox.de}
[ -f "$root/.env.prod" ] || fail "no existe $root/.env.prod: instala la aplicación antes"
for tool in age rclone curl ssh-keygen ssh-keyscan docker; do
  command -v "$tool" > /dev/null || fail "falta $tool: ejecuta antes scripts/server-setup.sh"
done

box_config "$dir" "$user" "$host" "$port" || exit 1
printf '%s\n' "$recipient" > "$dir/backup-recipients.txt"
install -d -m 700 /var/backups/opencovers

# The addresses a previous run stored, kept when the answer is empty.
env_file=$dir/backup.env
stored() { if [ -f "$env_file" ]; then sed -n "s/^$1='\(.*\)'\$/\1/p" "$env_file"; fi; }
ask_url() {
  local name=$1 prompt=$2 value=""
  printf '%s (no se ve al pegarla; Intro para conservar la actual o dejarla vacía): ' "$prompt" >&2
  IFS= read -rs value || true
  echo >&2
  value=${value:-$(stored "$name")}
  [ -z "$value" ] || [[ "$value" =~ ^https?://[^[:space:]\'\"\\]+$ ]] || fail "eso no es una dirección https://"
  printf '%s' "$value"
}
ok_url=$(ask_url BACKUP_PING_OK_URL "Dirección que se llama cuando la copia va BIEN")
fail_url=$(ask_url BACKUP_PING_FAIL_URL "Dirección que se llama cuando la copia FALLA")

# 23 days here and 7 daily snapshots on the box keep nothing longer than the 30 days of ADR-0045.
(
  umask 077
  cat > "$env_file" <<ENV
RCLONE_CONFIG='$dir/rclone.conf'
BACKUP_REMOTE='rclone:storagebox:opencovers'
BACKUP_RETENTION_DAYS='23'
BACKUP_PING_OK_URL='$ok_url'
BACKUP_PING_FAIL_URL='$fail_url'
ENV
)
chmod 600 "$env_file"

cat > /etc/systemd/system/opencovers-backup.service <<UNIT
[Unit]
Description=OpenCovers encrypted backup
Requires=docker.service
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
WorkingDirectory=$root
EnvironmentFile=$env_file
# A run that hangs would keep the next ones from starting.
TimeoutStartSec=45min
ExecStart=/usr/bin/env bash $root/scripts/backup.sh -f compose.prod.yaml -e .env.prod -r $dir/backup-recipients.txt -d /var/backups/opencovers
UNIT

# At minute 20, away from the 05:00 reboot and the start of the 06:00 updates.
cat > /etc/systemd/system/opencovers-backup.timer <<UNIT
[Unit]
Description=OpenCovers backup every hour

[Timer]
OnCalendar=*-*-* *:20:00
Persistent=true

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now opencovers-backup.timer

[ -n "$ok_url" ] && [ -n "$fail_url" ] || echo "AVISO: sin las dos direcciones nadie se entera si una copia falla. Vuelve a ejecutar este script para ponerlas."
box_key_help "$dir" "$user" "$host" "$port"
cat <<TXT

Después prueba una copia ahora y mira el resultado:

  sudo systemctl start opencovers-backup
  sudo journalctl -u opencovers-backup -n 8 --no-pager
TXT
