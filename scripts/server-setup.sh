#!/usr/bin/env bash
# Prepares a fresh Ubuntu 24.04 server for one OpenCovers instance (docs/instalar.md). Safe to run again.
#
#   sudo bash scripts/server-setup.sh           set up, then check
#   sudo bash scripts/server-setup.sh --check   only check, change nothing
#
#   -u USER   the account you log in with afterwards. Default operador
#   -z ZONE   time zone of the venue, which the reboot time is read in. Default Europe/Madrid
#   -r HH:MM  when to reboot after an update that needs it. Default 05:00
#
# With its standard input piped, the first line is USER's password, so scripts/instalar.sh can set it without a
# terminal and without putting it in an argument.
#
# A setup run keeps the three in /etc/opencovers/server-setup.conf, so later runs and --check need no flag.
#
# Root login over SSH is turned off only when this runs through sudo from USER's own session, which is the proof that
# USER can log in and use sudo. The first run, as root, keeps root's key login.
# The messages are in Spanish: they are read next to the Spanish guide.
set -Eeuo pipefail

conf=/etc/opencovers/server-setup.conf
saved() { if [ -r "$conf" ]; then sed -n "s/^$1=//p" "$conf"; fi; }
user=$(saved user) zone=$(saved zone) reboot_at=$(saved reboot_at) check_only=0
user=${user:-operador} zone=${zone:-Europe/Madrid} reboot_at=${reboot_at:-05:00}
while [ $# -gt 0 ]; do
  case "$1" in
    --check) check_only=1 ;;
    -u) user=${2:?-u needs a user name}; shift ;;
    -z) zone=${2:?-z needs a time zone}; shift ;;
    -r) reboot_at=${2:?-r needs HH:MM}; shift ;;
    *) echo "usage: server-setup.sh [--check] [-u USER] [-z ZONE] [-r HH:MM]" >&2; exit 2 ;;
  esac
  shift
done

step() { printf '\n== %s\n' "$*"; }
fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || fail "ejecútalo con sudo"
[[ "$user" =~ ^[a-z][a-z0-9_-]*$ ]] && [ "$user" != root ] || fail "nombre de usuario no válido: $user"
[[ "$reboot_at" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]] || fail "la hora debe ser HH:MM, por ejemplo 05:00"

# sshd -T needs this directory, and with socket activation it does not exist until the first SSH connection.
ssh_ports() { mkdir -p /run/sshd && sshd -T 2>/dev/null | awk '$1 == "port" { print $2 }'; }

bad=0
good() { printf '  BIEN  %s\n' "$*"; }
wrong() { printf '  MAL   %s\n' "$*"; bad=$((bad + 1)); }
is() { if [ "$2" = "$3" ]; then good "$1: $2"; else wrong "$1: ${2:-nada} (debe ser $3)"; fi; }

check() {
  local sshd_conf ports rules proxied extra p

  step "Comprobación"
  mkdir -p /run/sshd
  sshd_conf=$(sshd -T 2>/dev/null || true)
  is "entrada SSH con contraseña" "$(awk '$1 == "passwordauthentication" { print $2 }' <<< "$sshd_conf")" no
  is "entrada SSH como root" "$(awk '$1 == "permitrootlogin" { print $2 }' <<< "$sshd_conf")" no
  if grep -qw sudo <<< "$(id -nG "$user" 2>/dev/null)"; then good "usuario $user con sudo"; else wrong "falta el usuario $user con sudo"; fi

  rules=$(ufw status verbose 2>/dev/null || true)
  if grep -q '^Status: active' <<< "$rules" && grep -q '^Default: deny (incoming)' <<< "$rules"; then
    good "cortafuegos encendido, entrada cerrada por defecto"
  else
    wrong "el cortafuegos no está encendido con la entrada cerrada por defecto"
  fi
  ports=$(ssh_ports || true)
  [ -n "$ports" ] || wrong "no se puede saber el puerto de SSH"
  for p in $ports 80 443; do
    if grep -Eq "^$p/tcp +ALLOW" <<< "$rules"; then good "cortafuegos: puerto $p abierto"; else wrong "cortafuegos: falta el puerto $p"; fi
  done
  extra=$(awk -v ports="${ports//$'\n'/ } 80 443" '
    BEGIN { split(ports, p, " "); for (i in p) { ok[p[i]] = 1; ok[p[i] "/tcp"] = 1 }; ok["OpenSSH"] = 1 }
    /(ALLOW|LIMIT)/ && !($1 in ok) { print $1 }' <<< "$rules" | sort -u | tr '\n' ' ')
  [ -z "$extra" ] || printf '  AVISO el cortafuegos también deja entrar por: %s(se quita con: sudo ufw delete allow <eso>)\n' "$extra"

  is "reinicio automático" "$(apt-config dump Unattended-Upgrade::Automatic-Reboot | cut -d'"' -f2)" true
  is "hora del reinicio" "$(apt-config dump Unattended-Upgrade::Automatic-Reboot-Time | cut -d'"' -f2)" "$reboot_at"
  is "actualizaciones automáticas" "$(apt-config dump APT::Periodic::Unattended-Upgrade | cut -d'"' -f2)" 1
  is "zona horaria" "$(timedatectl show -p Timezone --value)" "$zone"
  is "temporizador de actualizaciones" "$(systemctl is-enabled apt-daily-upgrade.timer 2>/dev/null || true)" enabled
  is "Docker arranca con el servidor" "$(systemctl is-enabled docker 2>/dev/null || true)" enabled

  # ufw does not filter a port that Docker publishes: what Docker listens on is what is really open.
  proxied=$(ss -tulnpH | awk '/docker-proxy/ && $5 !~ /^(127\.|\[::1\])/ { n = split($5, a, ":"); print a[n] }' | sort -un | tr '\n' ' ')
  if [ -z "$(tr ' ' '\n' <<< "$proxied" | grep -Evx '80|443|' || true)" ]; then
    good "puertos que Docker abre hacia fuera: ${proxied:-ninguno todavía}"
  else
    wrong "Docker abre hacia fuera puertos de más, aunque el cortafuegos no los liste: $proxied"
  fi

  if [ -f /var/run/reboot-required ]; then
    printf '  AVISO hay una actualización que pide reiniciar. Se hará sola a las %s, o ahora con: sudo reboot\n' "$reboot_at"
  fi
  if [ "$bad" -gt 0 ]; then
    printf '\nHay %s punto(s) MAL.\n' "$bad"
    return 1
  fi
  printf '\nTodo bien.\n'
}

if [ "$check_only" = 1 ]; then check; exit; fi

password=""
if [ ! -t 0 ]; then
  IFS= read -r password || true
  exec < /dev/null
fi

# shellcheck source=/dev/null
. /etc/os-release
[ "${ID:-} ${VERSION_ID:-}" = "ubuntu 24.04" ] || fail "este script es para Ubuntu 24.04"
[ -f "/usr/share/zoneinfo/$zone" ] || fail "zona horaria desconocida: $zone"

# Before anything changes: without a key to hand to USER, closing root would lock everybody out.
caller=${SUDO_USER:-root}
caller_keys=$(getent passwd "$caller" | cut -d: -f6)/.ssh/authorized_keys
user_keys=$(getent passwd "$user" | cut -d: -f6 || true)
user_keys=${user_keys:+$user_keys/.ssh/authorized_keys}
if [ -z "$user_keys" ] || ! ssh-keygen -l -f "$user_keys" > /dev/null 2>&1; then
  ssh-keygen -l -f "$caller_keys" > /dev/null 2>&1 \
    || fail "no encuentro tu llave SSH en $caller_keys. No se ha cambiado nada"
  ! grep -q 'command=' "$caller_keys" || fail "$caller_keys limita lo que puede hacer la llave. No se ha cambiado nada"
fi

mkdir -p /etc/opencovers
printf 'user=%s\nzone=%s\nreboot_at=%s\n' "$user" "$zone" "$reboot_at" > "$conf"

trap 'printf "\nERROR: ha fallado un paso; las líneas de arriba dicen cuál. Vuelve a lanzar la misma orden. Si se repite, pide ayuda con esas líneas.\n" >&2' ERR

step "Actualizar Ubuntu e instalar lo necesario (varios minutos)"
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a
# A run cut short, by a reboot for one, leaves packages half configured, and apt refuses to go on until they are.
dpkg --force-confold --configure -a || true
# Waits for another apt, such as the one of a run whose connection dropped, instead of failing on its lock.
apt=(apt-get -yq -o DPkg::Lock::Timeout=600 -o Dpkg::Options::=--force-confold)
"${apt[@]}" update
"${apt[@]}" full-upgrade
"${apt[@]}" install \
  openssh-server sudo ufw unattended-upgrades git curl openssl age rclone docker.io docker-compose-v2 docker-buildx

step "Zona horaria $zone"
timedatectl set-timezone "$zone"

step "Usuario $user"
id "$user" > /dev/null 2>&1 || adduser --disabled-password --gecos "" "$user"
usermod -aG sudo "$user"
home=$(getent passwd "$user" | cut -d: -f6)
if ! ssh-keygen -l -f "$home/.ssh/authorized_keys" > /dev/null 2>&1; then
  install -d -m 700 -o "$user" -g "$user" "$home/.ssh"
  install -m 600 -o "$user" -g "$user" "$caller_keys" "$home/.ssh/authorized_keys"
fi
if [ -n "$password" ]; then
  printf '%s:%s\n' "$user" "$password" | chpasswd || fail "la contraseña no se guardó. Ejecuta el script otra vez"
elif [ "$(passwd -S "$user" | awk '{ print $2 }')" != P ]; then
  echo "Elige la contraseña de $user (la pide sudo). Genérala en tu gestor de contraseñas. Al escribirla no se ve."
  passwd "$user" || fail "la contraseña no se guardó. Ejecuta el script otra vez"
fi

# Before root is closed below, the key and the password are on the disk: after a power cut they would be empty files, and
# nobody could log in.
sync

step "SSH: solo con llave"
# The first value wins in sshd_config, so this file has to sort before cloud-init's 50-*.conf.
drop_in=/etc/ssh/sshd_config.d/00-opencovers.conf
root_login=prohibit-password
if [ "${SUDO_USER:-}" = "$user" ] || grep -qx 'PermitRootLogin no' "$drop_in" 2>/dev/null; then root_login=no; fi
printf 'PubkeyAuthentication yes\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin %s\n' "$root_login" > "$drop_in"
sync
mkdir -p /run/sshd
sshd -t || { rm -f "$drop_in"; fail "la configuración de SSH no es válida, se deja como estaba"; }
systemctl try-reload-or-restart ssh

step "Cortafuegos: SSH, 80 y 443"
ports=$(ssh_ports) && [ -n "$ports" ] || fail "no puedo saber el puerto de SSH. El cortafuegos se queda como estaba"
ufw default deny incoming
ufw default allow outgoing
for p in $ports 80 443; do ufw allow "$p/tcp"; done
ufw --force enable

step "Actualizaciones automáticas y reinicio a las $reboot_at"
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > /etc/apt/apt.conf.d/20auto-upgrades
printf 'Unattended-Upgrade::Automatic-Reboot "true";\nUnattended-Upgrade::Automatic-Reboot-Time "%s";\n' "$reboot_at" \
  > /etc/apt/apt.conf.d/52opencovers
systemctl enable --now apt-daily.timer apt-daily-upgrade.timer

step "Docker: que los registros no llenen el disco"
# A power cut leaves this file empty or full of zeros, and Docker does not start with it, not even after a reboot.
if ! grep -q '{' /etc/docker/daemon.json 2> /dev/null; then
  printf '{\n  "log-driver": "json-file",\n  "log-opts": { "max-size": "10m", "max-file": "5" }\n}\n' > /etc/docker/daemon.json
  sync
  systemctl reset-failed docker 2> /dev/null || true
  systemctl restart docker
fi
systemctl enable --now docker
sync

if [ "$root_login" != no ]; then
  cat <<TXT

FALTA UN PASO. La entrada como root sigue abierta, con llave, hasta que compruebes que $user entra:
  1. No cierres esta ventana. Abre OTRA y entra con:  ssh $user@TU-SERVIDOR   (la misma dirección que acabas de usar)
  2. En esa otra ventana, ejecuta:  sudo bash /srv/opencovers/scripts/server-setup.sh

Preparado, menos ese paso.
TXT
  exit 0
fi
# A failed check prints its own summary.
trap - ERR
check
