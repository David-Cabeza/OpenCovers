#!/usr/bin/env bash
# Installs an instance on a new Ubuntu 24.04 server, or updates it, with one command (docs/instalar.md, ADR-0059).
#
#   bash instalar.sh SERVIDOR     the server's address, or user@address
#   bash instalar.sh ensayo       every check and question, changing nothing on the server
#
# It runs on Ubuntu or macOS (bash 3.2) with ssh and curl or wget, and installs nothing there. The steps on the server
# are the project's own scripts, from the version being installed. Keys are read without echo and travel on standard
# input only, never as an argument. The messages are in Spanish, for somebody who does not know these tools.
#
# What it installs is the latest published release, if its tests passed. For a fork: OPENCOVERS_REPO and OPENCOVERS_API. To rehearse a branch
# that nobody has published: OPENCOVERS_RAMA.
set -Eeuo pipefail

# anterior A B: the release number A is lower than B.
anterior() { [ "$1" != "$2" ] && [ "$(printf '%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | head -n 1)" = "$1" ]; }

# The part that runs on the server, as root: `remoto.sh ACTION ...`. It prints only its own messages; the output of
# apt, git and Docker goes to a log, so a normal warning never reads as an error. It ignores a dropped connection and
# finishes the step it is on. Lines that start with @ are for the other side.
guion_remoto() {
  cat <<'REMOTO'
set -Eeuo pipefail
export LC_ALL=C.UTF-8
umask 022
R=${OC_RAIZ:-}
app_dir=$R/srv/opencovers
nueva=$R/srv/opencovers-nueva
etc=$R/etc/opencovers
log=$R/var/log/opencovers-instalar.log
instalando=$etc/instalando
ultimo=$etc/ultimo-intento
# Only what this script writes: the backup of each update, never the ones that `backup.sh` leaves elsewhere.
copias=$R/var/backups/opencovers-actualizaciones
nota=$etc/copia-de-antes
git_roto=$R/srv/opencovers-git-roto
llaves=$etc/backup-recipients.txt
# What an update makes and must not keep, its key among it. In /run, which is memory: a server without power keeps none
# of it.
trabajo=$R/run/opencovers-actualizando
# How an update keeps the data safe (ADR-0059). The good database takes a name nobody else knows, `antes`, so nothing
# can write to it. The new version runs on a restored copy, `prueba` until it takes the usual name, and that copy
# refuses writes until it is opened. Before it opens, going back is a rename. After it opens, nothing goes back.
antes=opencovers_antes
prueba=opencovers_nueva
reserva=opencovers_ensayo
marca="OpenCovers update copy"
dicho=0 tocado=0 limpia=0 vigila=0 guardada=0
# No step counts as done because its program ended well: an empty program does too, and a power cut makes them. Each step
# is followed by something that is only true if it happened: a last line of the program, or what PostgreSQL, Docker or git
# answer when asked. An empty answer is never a yes.
#
# What git writes reaches the disk before git goes on, so a power cut leaves no empty reference behind.
export GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=core.fsync GIT_CONFIG_VALUE_0=all GIT_CONFIG_KEY_1=core.fsyncMethod GIT_CONFIG_VALUE_1=fsync

say() { printf '%s\n' "$*" 2>/dev/null || true; }
# A failure also shows the errors in the log: whoever helps needs them, and they are on the server. Notices and
# container progress are left out, so that nothing harmless reads as the cause.
DETALLE="" desde=0
detalle() {
  local util
  # Only this run's lines: the log keeps the earlier ones, and their errors are not the cause.
  util=$(tail -n "+$((desde + 1))" "$log" 2> /dev/null | grep -vE '^(NOTICE:| *(Container|Image|Volume|Network) |#[0-9]+ (DONE|CACHED)|$)' || true)
  { grep -iE 'error|unhealthy|fatal|failed|^E:|no space' <<< "$util" || true; } | tail -n 4 | cut -c 1-160 | sed 's/^/    | /'
}
motivo() {
  local d
  dicho=1
  if [ "$tocado" = 1 ]; then
    d=${DETALLE:-$(detalle)}
    [ -z "$d" ] || { say "  Para quien te ayude, esto apuntó el servidor:"; say "$d"; }
  else
    say "@NADA"
  fi
  say "@MOTIVO|$1|$(lleno)$2"
  exit 1
}
# Docker's folders can be on a disk of their own, and they are the ones the database and the images fill.
libre_kb() { df -Pk "$R/" "$R/var/lib/docker" "$R/var/lib/containerd" 2> /dev/null | awk 'NR > 1 && (min == "" || $4 < min) { min = $4 } END { print min + 0 }'; }
lleno() {
  [ "$(libre_kb)" -ge 500000 ] || printf 'Lo primero: el disco del servidor está casi lleno. Pon uno más grande desde el panel de tu proveedor, o pide ayuda. '
}
# What is true of the server when a step stops: the other side shows it as it is.
queda() { say "@QUEDA|$1"; }
# For an installed application it is asked, never remembered from the step the script was on.
como_queda() {
  local puesta r=0
  puesta=$(publicada HEAD)
  [ -n "$puesta" ] || puesta=$(git_app rev-parse --short=7 HEAD 2> /dev/null || true)
  se_puede_reservar || r=$?
  case "$r" in
    0) queda "La aplicación está abierta${puesta:+ con la versión $puesta} y se puede reservar."; return 0 ;;
    1) say "@CERRADA|1" ;;
    2) say "@CERRADA|quizas" ;;
  esac
  case "$(situacion 2> /dev/null || true)" in
    a-medias) queda "La aplicación está cerrada a mitad de la actualización. Los datos de antes están guardados en el servidor." ;;
    dudosa) queda "No sé si la aplicación está usando los datos buenos. Esta orden no ha tocado ninguno." ;;
    "") queda "No puedo leer la base de datos. Esta orden no ha borrado tus datos." ;;
    *) queda "La aplicación${puesta:+ tiene la versión $puesta, pero} no deja reservar: $FALLO." ;;
  esac
}
al_salir() {
  local status=$?
  rm -rf "$trabajo"
  [ "$status" != 0 ] || return 0
  [ "$limpia" = 0 ] || quitar_nueva
  [ "$vigila" = 0 ] || como_queda
  [ "$dicho" = 1 ] || say "@MOTIVO|El servidor no ha podido terminar este paso|$(lleno)Vuelve a lanzar la misma orden: sigue desde donde quedó. Si se repite, pide ayuda."
}
# What a script of the project complained of in this run, or that it did not get to its last line.
queja() {
  local q
  q=$(tail -n "+$((desde + 1))" "$log" | grep -E '^(ERROR| +MAL)' | tail -n 1 | tr '|' ' ' || true)
  say "${q:-no ha llegado hasta el final}"
}
hecho() { say "@HECHO|$1"; }
quiet() { "$@" >> "$log" 2>&1 < /dev/null; }
# Runs a program that has to say PATTERN, a whole line, when its work is done.
dice() {
  local linea=$1 salida r=0
  shift
  salida=$("$@" 2>&1) || r=$?
  printf '%s\n' "$salida" >> "$log"
  [ "$r" = 0 ] && grep -qxE -- "$linea" <<< "$salida"
}
# How an update that failed ended. The connection may be gone when it does, so the next run says it.
recordar() { printf '%s\n' "$1" > "$ultimo" || true; motivo "$1" "$2"; }
otra_vez="Vuelve a lanzar la misma orden. Si se repite, pide ayuda."
oc() { docker compose -f "$app_dir/compose.prod.yaml" --env-file "$app_dir/.env.prod" "$@"; }
valor() { sed -n "s/^$1=//p" "$2" 2> /dev/null | head -n 1; }
git_app() { git -C "$app_dir" "$@"; }
# The number of the release that COMMIT is, or nothing. Never a failure: it is asked when the folder may be broken.
publicada() {
  { git_app tag --points-at "$1" 2> /dev/null || true; } | sed -nE 's/^v([0-9]+\.[0-9]+\.[0-9]+)$/\1/p' | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1
}
borrar() {
  rm -rf -- "$1" || true
  [ ! -e "$1" ] || motivo "No he podido borrar un archivo de trabajo del servidor ($1)" "$otra_vez"
}
solo_uno() {
  mkdir -p "$etc" "$R/var/log" "$R/run"
  touch "$log" && chmod 600 "$log"
  exec 9> "$R/run/opencovers-instalar.lock"
  flock -n 9 || ocupado
  tocado=1
  # The step ends on the server even if the connection drops, so the next run finds a known state.
  trap '' HUP PIPE INT
  trap al_salir EXIT
  # A run that was killed leaves it behind. Under the lock, nobody else is using it.
  rm -rf "$trabajo"
  desde=$(($(wc -l < "$log")))
}
ocupado() {
  local mientras=" Mientras tanto, puede que nadie pueda reservar."
  if [ -f "$instalando" ] || [ ! -f "$app_dir/.env.prod" ]; then mientras=""; fi
  motivo "El servidor todavía está trabajando en una orden anterior" "Espera 15 minutos y vuelve a lanzar la misma orden.$mientras"
}

sql() { oc exec -T db psql -U opencovers -d "$1" -v ON_ERROR_STOP=1 -qAt -c "$2" < /dev/null; }
# 1, 0, or nothing when PostgreSQL does not answer.
cuantas() { sql postgres "SELECT count(*) FROM pg_database WHERE datname = '$1'" 2>> "$log" || true; }
borrar_base() {
  sql postgres "DROP DATABASE IF EXISTS $1 WITH (FORCE)" >> "$log" 2>&1 || true
  if [ "$(cuantas "$1")" != 0 ]; then motivo "No he podido borrar una copia de trabajo de los datos" "$otra_vez Esa copia tiene datos de clientes, por eso hay que quitarla."; fi
}
# Which database is the good one, read from PostgreSQL and never from a note:
#   normal    `opencovers`; there is no other.
#   a-medias  `opencovers_antes`; `opencovers` is missing, or is our copy and refuses writes.
#   abierta   `opencovers`, our copy once opened; `opencovers_antes` is what it was made from.
#   dudosa    somebody else made a database in the middle, so a person has to look.
situacion() {
  sql postgres "WITH b AS (
      SELECT datname, coalesce(shobj_description(oid, 'pg_database'), '') = '$marca' AS nuestra, EXISTS (
        SELECT 1 FROM pg_db_role_setting WHERE setdatabase = oid AND 'default_transaction_read_only=on' = ANY (setconfig)) AS cerrada
      FROM pg_database WHERE datname IN ('opencovers', '$antes')), viva AS (SELECT * FROM b WHERE datname = 'opencovers')
    SELECT CASE
      WHEN NOT EXISTS (SELECT 1 FROM b WHERE datname = '$antes') THEN CASE WHEN EXISTS (SELECT 1 FROM viva) THEN 'normal' ELSE 'dudosa' END
      WHEN NOT EXISTS (SELECT 1 FROM viva) OR (SELECT nuestra AND cerrada FROM viva) THEN 'a-medias'
      WHEN (SELECT nuestra FROM viva) THEN 'abierta'
      ELSE 'dudosa' END"
}
# PostgreSQL renames a database only while nobody is connected to it. So each rename is a clean cut: what was accepted
# before it is inside, and nothing gets in afterwards. Copying one has the same condition.
# renombrar SQL NAMES [NEW]: which of the three databases of an update there are afterwards, and the one it made.
renombrar() {
  local i
  for i in 1 2 3 4 5; do
    sql postgres "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('opencovers', '$antes', '$prueba')" >> "$log" 2>&1 || true
    sql postgres "$1" >> "$log" 2>&1 || true
    [ "$(sql postgres "SELECT string_agg(datname, ' ' ORDER BY datname) FROM pg_database WHERE datname IN ('opencovers', '$antes', '$prueba')" 2>> "$log")" != "$2" ] || { [ -n "${3:-}" ] && [ "$(cuantas "$3")" != 1 ]; } || return 0
  done
  return 1
}
# 0: the database holds an account or a venue. 1: it holds none. 2: it cannot be read.
tiene_datos() {
  local t hay
  for t in '"user"' venues; do
    hay=$(sql opencovers "SELECT to_regclass('public.$t') IS NOT NULL" 2> /dev/null) || return 2
    case "$hay" in t) ;; f) continue ;; *) return 2 ;; esac
    hay=$(sql opencovers "SELECT EXISTS (SELECT 1 FROM public.$t)" 2> /dev/null) || return 2
    case "$hay" in t) return 0 ;; f) ;; *) return 2 ;; esac
  done
  return 1
}
# How far the first install got, in $instalando: `nueva`; `base` once it starts with PostgreSQL; `abierta` from just before
# the application starts for the first time, when there may be data. A file that says nothing proves nothing. It tells what
# this script did, not what somebody did by hand, so it never proves that there is no data: only reading the database does.
fase() { head -n 1 "$instalando" 2> /dev/null || true; }
sin_abrir() { case "$(fase)" in nueva | base) ;; *) return 1 ;; esac }
# What was done before is on the disk before the note is.
apuntar_fase() { sync && printf '%s\n' "$1" > "$instalando" && sync && [ "$(fase)" = "$1" ]; }
# Who must not do it goes first. A restored copy can also be in a database that this script does not look at.
desde_cero="Si alguien ha llegado a abrir OpenCovers en este servidor o ha recuperado aquí una copia de seguridad, o no lo sabes, no reinstales ni borres nada: pide ayuda. Si seguro que no, empieza de cero: reinstala Ubuntu 24.04 desde el panel de tu proveedor y repite desde el primer paso: pon tu llave en el servidor y lanza la misma orden. Tu ordenador avisará de que el servidor ha cambiado: es normal, y la pantalla te dirá cómo seguir."
# Docker is asked too, because somebody may have started the application by hand. The heading comes even with no container.
nunca_abierta() {
  local v
  sin_abrir && v=$(docker ps -a --format 'table {{.Names}}' 2>> "$log") && [[ "$v" == NAMES* ]] && ! grep -qE '^opencovers-(api|web)-' <<< "$v"
}
# Docker Hub is asked without using anything that this server had downloaded: a damaged download fails like a lost one.
llega_a_docker_hub() { timeout 60 docker manifest inspect "$1" 2>> "$log" < /dev/null | grep -q schemaVersion; }
# PostgreSQL does not work, and an earlier run was cut while it was being fetched or made. Nothing is mended or deleted:
# the way out is an empty server, if nobody put data in this one. A full disk is another cause, and has its own advice.
a_medias() {
  [ "$(fase)" = base ] && nunca_abierta && [ "$(libre_kb)" -ge 500000 ] || return 0
  queda "La aplicación no está en marcha. Esta orden no ha borrado nada."
  motivo "La base de datos no funciona, y esta orden no llegó a terminar la primera instalación" "$desde_cero"
}
# Whether PostgreSQL lets the application in: over the network and with its password.
deja_entrar() {
  [ "$(oc exec -T db sh -c 'PGPASSWORD=$POSTGRES_PASSWORD exec psql -h db -U opencovers -d opencovers -qAt -c "SELECT 1"' < /dev/null 2>> "$log")" = 1 ]
}

hay_volumen() {
  local v nuevo=""
  command -v docker > /dev/null 2>&1 || return 1
  # The heading comes even when there is no volume.
  v=$(timeout 60 docker volume ls 2> /dev/null) || v=""
  if [[ "$v" != DRIVER* ]]; then
    # Without a configuration the application never ran: the install goes on, and mends Docker.
    if [ -f "$instalando" ]; then
      [ -f "$app_dir/.env.prod" ] || return 1
      ! sin_abrir || nuevo=" $desde_cero"
    fi
    motivo "El programa que hace funcionar OpenCovers en el servidor (Docker) no responde" "Reinicia el servidor desde el panel de tu proveedor, espera 5 minutos y vuelve a lanzar la orden. Si después vuelve a salir esto, reiniciar no lo arregla: pide ayuda.$nuevo"
  fi
  grep -qE ' opencovers_pgdata$' <<< "$v"
}

# Inside the server only: the database is reached and the migrations are applied. A version from before /health/ready
# answers 404 there, and its /health is asked instead.
lista() {
  local probe="const g = (p) => fetch('http://localhost:3000' + p); g('/health/ready').then(r => r.status === 404 ? g('/health') : r).then(r => r.json()).then(j => console.log(j.ok === true ? 'lista' : 'no')).catch(() => process.exit(1))"
  [ "$(oc exec -T api node -e "$probe" < /dev/null 2> /dev/null)" = lista ]
}
# CODE TYPE, or only the code when a page that should have something comes empty.
respuesta() {
  local r
  r=$(curl -s --max-time 10 -o /dev/null -w '%{http_code} %{size_download} %{content_type}' "$1" 2> /dev/null < /dev/null || true)
  case "$r" in "200 0 "*) say 200 ;; *) awk '{ $2 = ""; sub("  ", " "); print }' <<< "$r" ;; esac
}
# Whether the database in use saves what it is given, with room to spare. Nothing of it stays.
guarda() {
  [ "$(sql opencovers "BEGIN; CREATE TABLE opencovers_prueba_de_escritura AS SELECT repeat('x', 1000) AS x FROM generate_series(1, 2000); SELECT count(*) FROM opencovers_prueba_de_escritura; ROLLBACK" 2> /dev/null)" = 2000 ]
}
# What fails first, or nothing. Every route of the web server is asked from outside; `toda` adds the ones that an old
# version may lack. `prueba` is `toda` on the copy that refuses writes, where the API says that it is not ready.
primer_fallo() {
  local app=$1 book=$2 toda=${3:-} espera url que codigo
  if [ "$toda" != prueba ]; then
    lista || { say "la aplicación no está lista dentro del servidor"; return 0; }
    guarda || { say "el servidor no puede guardar reservas"; return 0; }
  fi
  codigo=$(curl -s --max-time 10 "https://$app/" 2> /dev/null < /dev/null | grep -oE '/assets/[^"]+\.js' | head -n 1 || true)
  while IFS='|' read -r espera url que; do
    [[ "$url" != https:///* ]] || continue
    # shellcheck disable=SC2053
    [[ "$(respuesta "$url")" == $espera ]] || { say "$que"; return 0; }
  done << RUTAS
200 application/json*|https://$app/health|https://$app no responde desde internet
200 text/html*|https://$app/|la pantalla del personal en https://$app no responde
204*|https://$book/favicon.ico|la página de reservas en https://$book no responde
${toda:+200 *javascript*|https://$app$codigo|la pantalla del personal en https://$app sale en blanco
200 application/json*|https://$app/api/auth/get-session|en https://$app no se puede entrar con una cuenta
401 application/json*|https://$app/v1/venues|la pantalla del personal en https://$app no llega a los datos
200 text/html*|https://$book/r|en https://$book un cliente no puede ver su reserva
200 *javascript*|https://$book/w/embed.js|la página de reservas en https://$book sale en blanco
404 application/json*|https://$book/v1/public/prueba|la página de reservas en https://$book no llega a los datos}
RUTAS
}
# 0 when everything answers within SECONDS seconds. Otherwise FALLO says what did not.
FALLO=""
salud() {
  local hasta=$((SECONDS + $3))
  while :; do
    FALLO=$(primer_fallo "$1" "$2" "${4:-}")
    [ -n "$FALLO" ] || return 0
    [ "$SECONDS" -lt "$hasta" ] || return 1
    sleep "${OC_ESPERA:-3}"
  done
}
dominio() { local d; d=$(valor "$1" "$app_dir/.env.prod"); say "${d#https://}"; }
# 0: yes. 1: no. 2: the web answers, but the database cannot be asked (a full disk does that to Docker) or nobody knows
# which data it is using.
se_puede_reservar() {
  local s
  s=$(situacion 2> /dev/null || true)
  case "$s" in
    normal | abierta) ;;
    a-medias) FALLO="la aplicación está cerrada a mitad de una actualización"; return 1 ;;
    *)
      FALLO="no se puede leer la base de datos"
      [ "$s" != dudosa ] || FALLO="no se sabe cuáles son los datos buenos"
      [[ "$(respuesta "https://$(dominio SITE_ADDRESS)/health")" != 200* ]] || return 2
      return 1 ;;
  esac
  salud "$(dominio SITE_ADDRESS)" "$(dominio WIDGET_ADDRESS)" "${1:-0}"
}

# Whose key opens the account of USER, for `ssh-keygen` to judge.
llaves_de() { printf '%s/.ssh/authorized_keys' "$(getent passwd "$1" | cut -d: -f6)"; }
# What would stop the install half way, asked while nothing has changed yet: `estorbo=WHAT|WHAT TO DO` of the first thing
# found. `operador=1`: that user already has a key, and only this computer can tell whether it is the owner's.
estorbo() {
  local v f de=${SUDO_USER:-root} solo="OpenCovers necesita un servidor para él solo: usa uno vacío, o pide ayuda para quitar lo que hay."
  # Docker's packages and Microsoft's, and a Docker that apt did not put: Ubuntu's does not install beside them.
  v=$(dpkg-query -W -f '${db:Status-Abbrev} ${Package}\n' 'docker-ce*' 'docker-*-plugin' containerd.io 'moby-*' podman-docker 2> /dev/null | awk '$1 !~ /^.[nc]/ { print $2; exit }' || true)
  if [ -z "$v" ] && v=$(command -v docker); then
    if dpkg-query -S "$(readlink -f "$v")" 2> /dev/null | grep -qE '^docker(\.io|-cli)[:,]'; then v=""; fi
  fi
  [ -z "$v" ] || { say "estorbo=el servidor ya tiene otro Docker instalado ($v), que no puede estar con el que pone OpenCovers|$solo Si al crearlo elegiste «Ubuntu con Docker», hace falta «Ubuntu 24.04» sin nada más."; return 0; }
  # `KIND|PORT|NAME` of the first one. `fuera`: open to the outside, besides SSH and what Ubuntu's own images may have
  # (DHCP, mDNS and rpcbind; avahi, which is mDNS, also opens a port at random). On 80 and 443 the web could not start
  # beside anybody: `dentro` listens only inside the server, and `ssh` is SSH open to the outside.
  v=$(ss -tulnpH 2> /dev/null | awk '$5 !~ /:(68|546|5353|111)$/ && !/"(docker-proxy|avahi-daemon)"/ {
      p = $5; sub(/.*:/, "", p)
      web = p == "80" || p == "443"
      dentro = $5 ~ /^(127\.|\[::1\]|\[::ffff:127\.)/
      ssh = /"sshd"/
      if (!web && (dentro || ssh)) next
      if (!sub(/.*users:\(\("/, "")) $0 = "otro programa"
      sub(/".*/, "")
      print (dentro ? "dentro" : ssh ? "ssh" : "fuera") "|" p "|" $0; exit }' || true)
  # Of another container, any port that is open to the outside: server-setup.sh does not accept it.
  [ -n "$v" ] || v=$(timeout 60 docker ps --format '{{.Label "com.docker.compose.project"}}|{{.Names}}|{{.Ports}}' 2> /dev/null | awk -F '|' '$1 != "opencovers" {
      n = split($3, p, ", ")
      for (i = 1; i <= n; i++) if (p[i] ~ /->/) {
        if (p[i] !~ /^(127\.|\[::1\])/) { print "fuera||" $2; exit }
        if (match(p[i], /:(80|443)->/)) { print "dentro|" substr(p[i], RSTART + 1, RLENGTH - 3) "|" $2; exit }
      }
    }' || true)
  if [ -n "$v" ]; then
    local clase puerto nombre
    IFS='|' read -r clase puerto nombre <<< "$v"
    case "$clase" in
      dentro) say "estorbo=el puerto $puerto del servidor está ocupado por un programa ($nombre) que solo escucha dentro del servidor, no está abierto a internet|La página web de OpenCovers necesita ese puerto. $solo" ;;
      ssh) say "estorbo=el acceso por SSH del servidor usa el puerto $puerto, que necesita la página web de OpenCovers|Quita ese puerto de SSH antes de instalar, pero comprueba primero que entras por el puerto 22, o te quedarías fuera. Si no sabes hacerlo, pide ayuda, o usa un servidor nuevo." ;;
      *) say "estorbo=el servidor ya tiene otra página web u otro programa abierto a internet ($nombre${puerto:+, puerto $puerto})|$solo" ;;
    esac
    return 0
  fi
  if ssh-keygen -l -f "$(llaves_de operador)" > /dev/null 2>&1; then
    say "operador=1"
  else
    f=$(llaves_de "$de")
    if ! ssh-keygen -l -f "$f" > /dev/null 2>&1 || grep -q 'command=' "$f"; then
      say "estorbo=en el servidor no encuentro una llave tuya que sirva para el usuario nuevo, «operador» (miro en $f)|Sin ella no podrías volver a entrar. Pon tu llave pública en ese archivo, o pide ayuda, y repite la orden."
    fi
  fi
}

# `copia=STATE|SECONDS OLD|WHEN` of the last hourly backup that ended well. Only the mark of `backup.sh` proves one, and only
# while its file is there.
copia_de_cada_hora() {
  local dir=$R/var/backups/opencovers marca edad
  marca=$dir/.last-good
  if ! ls "$dir/" > /dev/null 2>&1 && { [ -e "$dir" ] || [ -L "$dir" ]; }; then say "copia=ilegible"; return 0; fi
  if [ ! -e "$marca" ] && [ ! -L "$marca" ]; then say "copia=ninguna"; return 0; fi
  if ! [[ "$(cat "$marca" 2> /dev/null)" =~ ^([1-9][0-9]{0,10})\ ([0-9-]{10})\ ([0-9:]{5})\ (opencovers-[0-9T-]+\.dump\.age)$ ]]; then
    say "copia=ilegible"
    return 0
  fi
  if [ ! -s "$dir/${BASH_REMATCH[4]}" ]; then say "copia=ninguna"; return 0; fi
  edad=$(($(date +%s) - BASH_REMATCH[1]))
  if [ "$edad" -lt 0 ]; then marca=futura; elif [ "$edad" -le 86400 ]; then marca=buena; else marca=vieja; fi
  say "copia=$marca|$edad|${BASH_REMATCH[2]} a las ${BASH_REMATCH[3]}, hora UTC"
}

# mirar REHEARSAL. Changes nothing, and what it writes to see whether the database takes it is undone. The exception is
# the script's own files: the note of the first install, which has nothing left to say once there is data, and the
# temporary key that a killed run left. In a rehearsal both stay.
mirar() {
  local r p
  ID="" VERSION_ID=""
  [ ! -f "$R/etc/os-release" ] || . "$R/etc/os-release"
  say "so=$ID $VERSION_ID"
  say "ram=$(awk '/^MemTotal/ { print $2 }' "$R/proc/meminfo")"
  say "disco=$(libre_kb)"
  # Under the lock, no run is using the key. There is none without the lock: both are in /run.
  if [ -e "$R/run/opencovers-instalar.lock" ]; then
    exec 9> "$R/run/opencovers-instalar.lock"
    flock -n 9 || ocupado
    [ "$1" = 1 ] || rm -rf "$trabajo"
    exec 9>&-
  fi
  [ ! -f "$ultimo" ] || say "ultimo=$(head -n 1 "$ultimo")"
  if [ -d "$app_dir/.git" ]; then
    say "version=$(git_app rev-parse HEAD 2> /dev/null || true)"
    say "publicada=$(publicada HEAD)"
  fi
  ! clave_parece_valer || say "copias=1"
  [ ! -f "$etc/backup.env" ] || say "fuera=1"
  copia_de_cada_hora
  [ ! -f "$R/var/run/reboot-required" ] || say "reinicio=1"
  if [ -f "$app_dir/.env.prod" ]; then
    say "env=1"
    say "app=$(dominio SITE_ADDRESS)"
    say "book=$(dominio WIDGET_ADDRESS)"
  fi
  hay_volumen || { estorbo; return 0; }
  [ -f "$app_dir/.env.prod" ] || motivo "En el servidor hay datos de OpenCovers, pero falta su archivo de configuración" "No reinstales ni borres nada. Pide ayuda: hay que volver a poner la configuración que guardaste en tu gestor de contraseñas."
  # What is on the server decides, not a mark: with an account or a venue there, it is an update.
  r=0
  tiene_datos || r=$?
  if [ "$r" != 0 ] && [ -f "$instalando" ]; then
    if [ "$r" = 1 ]; then say "leida=1"; else say "ilegible=1"; fi
    estorbo
    return 0
  fi
  [ "$r" != 0 ] || [ "${1:-1}" = 1 ] || rm -f "$instalando" || true
  say "instalado=1"
  p=$(situacion 2> /dev/null || true)
  say "situacion=$p"
  [ "$p" != abierta ] || say "pendiente=1"
  r=0
  se_puede_reservar "${OC_SEGUNDOS:-10}" || r=$?
  case "$r" in 1) say "cerrada=1" ;; 2) say "cerrada=quizas" ;; esac
  [ "$r" = 0 ] || say "fallo=$FALLO"
}

# An address that nobody reaches from the internet.
privada() { [[ "$1" =~ ^(0|10|127)\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2[0-9]|3[01])\.|^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\. ]]; }
# dns MODE SEEN NAME...: each name has to point to this server, and have no IPv6 address (docs/instalar.md). Behind a
# provider's NAT the server does not know its public address. SEEN is the one that the owner's computer reached it at,
# or `-`. `dudosa` is what could not be checked.
dns() {
  local modo=$1 d v4 v6 a mias publica="" dudosas="" poner
  mias=" $(hostname -I) $2 "
  shift 2
  for a in $mias; do
    if [[ "$a" =~ ^[0-9.]+$ ]] && ! privada "$a"; then publica=$a; break; fi
  done
  poner="el valor $publica"
  [ -n "$publica" ] || poner="la dirección pública de tu servidor, que sale en el panel de tu proveedor como «IP pública»,"
  for d in "$@"; do
    v4=$(getent ahostsv4 "$d" | awk '{ print $1 }' | sort -u || true)
    [ -n "$v4" ] || motivo "La dirección $d todavía no existe en internet" "Entra en la web donde compraste el dominio, busca el apartado «DNS», crea un registro de tipo A con el nombre $d y pon en él $poner. Espera unos minutos y repite la orden."
    for a in $v4; do
      if privada "$a"; then
        # An installed one that already answers may live in a private network.
        [ "$modo" = actualizar ] && [[ "$mias" == *" $a "* ]] \
          || motivo "La dirección $d lleva a $a, una dirección privada a la que no se llega desde internet" "Entra en la web donde llevas el dominio, apartado «DNS», y pon $poner en el registro A de $d. Espera unos minutos y repite la orden."
        dudosas="$dudosas $a"
      elif [[ "$mias" == *" $a "* ]]; then :
      elif [ -n "$publica" ]; then
        motivo "La dirección $d lleva a otro servidor, no a este" "Entra en la web donde llevas el dominio, apartado «DNS», y pon $poner en el registro A de $d. Si es Cloudflare, pulsa la nube naranja de esa línea hasta que quede gris («Solo DNS»). Espera unos minutos y repite la orden."
      else dudosas="$dudosas $a"; fi
    done
    v6=$(getent ahostsv6 "$d" | awk '$1 !~ /^::ffff:/ { print $1 }' || true)
    [ -z "$v6" ] || motivo "La dirección $d tiene una segunda entrada, de tipo AAAA, que aquí estorba" "Entra en la web donde llevas el dominio, apartado «DNS», y borra la línea de tipo AAAA de $d. Deja la de tipo A. Espera unos minutos y repite la orden."
  done
  [ -z "$dudosas" ] || say "dudosa=$(tr ' ' '\n' <<< "$dudosas" | sort -u | xargs)"
}

# Taking the latest for the one in place would end in «nothing to do» on a server that runs an older one.
sin_version() {
  motivo "En el servidor falta la carpeta que dice qué versión de OpenCovers está puesta (/srv/opencovers/.git), o está rota" "No la adivino ni actualizo a ciegas. Repetir la orden no lo arregla: pide ayuda."
}
# A power cut leaves files of zeros or empty, and git then refuses everything. What can be fetched again is removed.
# VERSION is the one that has to be in place, when HEAD itself was lost.
sanar_git() {
  local git=$app_dir/.git f version=${1:-}
  [ -e "$git" ] || [ ! -d "$git_roto" ] || mv "$git_roto" "$git"
  [ -d "$git" ] || sin_version
  find "$git" -name '*.lock' -type f -delete
  find "$git/objects" -type f -empty -delete
  while IFS= read -r f; do
    grep -qxE '[0-9a-f]{40}|ref: refs/.+' "$f" || rm -f "$f"
  done < <(find "$git/refs" -type f)
  f=$git/packed-refs
  [ ! -f "$f" ] || tr -d '\0' < "$f" | cmp -s - "$f" || rm -f "$f"
  if ! grep -qxE '[0-9a-f]{40}|ref: refs/heads/.+' "$git/HEAD" 2> /dev/null; then
    [ -n "$version" ] || version=$(awk '$2 ~ /^[0-9a-f]+$/ { v = $2 } END { print v }' "$git/logs/HEAD" 2> /dev/null || true)
    [ -n "$version" ] || [ -f "$instalando" ] || sin_version
    printf '%s\n' "${version:-ref: refs/heads/main}" > "$git/HEAD"
  fi
  if ! grep -q '\[core\]' "$git/config" 2> /dev/null; then printf '[core]\n\trepositoryformatversion = 0\n\tbare = false\n' > "$git/config"; fi
  git_app ls-files > /dev/null 2>&1 || rm -f "$git/index"
}
# The version is here, whole, and so is the one in place.
contiene() { local base; base=$(git_app merge-base "$1" "$2" 2> /dev/null) && [ -n "$base" ] && [ "$base" = "$(git_app rev-parse "$1")" ]; }
puesta_en() { [ "$(git_app rev-parse HEAD 2> /dev/null)" = "$1" ] && [ -z "$(git_app status --porcelain --untracked-files=no 2>&1)" ]; }
# igual_que VERSION FOLDER. Without its own index, git would write over the one in use.
igual_que() {
  local arbol
  arbol=$(GIT_INDEX_FILE=$2.index git -C "$2" --git-dir="$app_dir/.git" --work-tree=. add -A -f . >> "$log" 2>&1 \
    && GIT_INDEX_FILE=$2.index git --git-dir="$app_dir/.git" write-tree 2>> "$log") || arbol=""
  rm -f "$2.index"
  [ -n "$arbol" ] && [ "$arbol" = "$(git_app rev-parse "$1^{tree}" 2>> "$log")" ]
}
# bajada SHA REF REPOSITORY. REF is the tag of a release, or the branch of a rehearsal.
bajada() {
  quiet git_app fetch --tags "$3" "+$2:refs/opencovers/elegida" && quiet git_app fsck --connectivity-only --no-dangling "$1" HEAD
}
# A new download in place of a damaged one. The files in use and the configuration are not touched.
rehacer_git() {
  local origen=$1 version
  version=$(cat "$app_dir/.git/HEAD")
  borrar "$nueva"
  quiet git clone --no-checkout "$origen" "$nueva" || return 1
  borrar "$git_roto"
  mv "$app_dir/.git" "$git_roto" && mv "$nueva/.git" "$app_dir/.git" || return 1
  case "$version" in ref:*) ;; *) quiet git_app update-ref --no-deref HEAD "$version" || return 1 ;; esac
  borrar "$git_roto"
  borrar "$nueva"
}
sin_descarga() {
  local espera="Espera unos minutos y vuelve a lanzar la misma orden. Si se repite, pide ayuda."
  if [ "$(libre_kb)" -lt 500000 ]; then motivo "No cabe la descarga de OpenCovers en el disco del servidor" "Después, vuelve a lanzar la misma orden."; fi
  quiet git ls-remote "$1" HEAD || motivo "El servidor no llega a la página de donde se descarga OpenCovers (GitHub)" "$espera"
  motivo "El servidor llega a la página de OpenCovers (GitHub), pero la descarga no ha terminado bien" "$espera"
}
traer() {
  local sha=$1 ref=$2 origen
  sanar_git
  origen=$(git_app config --get remote.origin.url 2> /dev/null || say "$3")
  bajada "$sha" "$ref" "$origen" || { quiet git ls-remote "$origen" HEAD && rehacer_git "$origen" && bajada "$sha" "$ref" "$origen"; } || sin_descarga "$origen"
  sync
  [ -f "$app_dir/.git/index" ] || quiet git_app reset -q || true
  if [ ! -f "$instalando" ] && [ -n "$(git_app status --porcelain)" ]; then
    motivo "Alguien ha cambiado a mano archivos del programa en el servidor" "No los toco, porque no sé si hacen falta. Pide ayuda. Los cambios están en /srv/opencovers."
  fi
  contiene "$sha" refs/opencovers/elegida \
    || motivo "La versión elegida ha cambiado mientras tanto" "Vuelve a lanzar la misma orden."
}

# stdin: the password of operador.
preparar() {
  local sha=$1 ref=$2 repo=$3 clave=""
  local apt="apt-get -yq -o DPkg::Lock::Timeout=600 -o Dpkg::Options::=--force-confold"
  solo_uno
  borrar "$ultimo"
  IFS= read -r clave || true
  [ -n "$clave" ] || motivo "No ha llegado la contraseña de operador" "Vuelve a lanzar la misma orden."
  # With an account or a venue there, nothing may migrate without a copy.
  if [ -f "$app_dir/.env.prod" ] && hay_volumen; then
    local r=0
    queda "No he cambiado la aplicación ni sus datos."
    quiet oc up -d --no-build --wait db || { a_medias; motivo "La base de datos no arranca" "$otra_vez"; }
    tiene_datos || r=$?
    if [ "$r" = 0 ]; then
      rm -f "$instalando" || true
      motivo "El servidor ya tiene cuentas o locales: hay que actualizarlo, no instalarlo" "Vuelve a lanzar la misma orden: lo actualizará, con una copia de seguridad antes."
    fi
    if [ "$r" = 2 ] || ! deja_entrar; then a_medias; fi
    [ "$r" != 2 ] || motivo "No puedo leer la base de datos, así que no sé si tiene datos de clientes" "Reinicia el servidor desde el panel de tu proveedor, espera 5 minutos y repite la orden. Si se repite, pide ayuda."
    # Nobody may create an account while an unfinished install is redone.
    quiet oc stop web api || true
    queda "La aplicación a medio instalar, que no tenía cuentas ni locales, está parada."
  fi
  # Without a configuration the application has never started. With one and no note, nobody knows.
  if [ -s "$instalando" ] || [ -f "$app_dir/.env.prod" ]; then touch "$instalando"
  else apuntar_fase nueva || motivo "No he podido escribir en el disco del servidor" "$otra_vez"; fi
  export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a
  say "  Instalando lo básico..."
  quiet dpkg --force-confold --configure -a || true
  quiet $apt update && quiet $apt install git curl ca-certificates \
    || motivo "El servidor no ha podido instalar los programas que necesita" "$otra_vez"
  if [ ! -d "$app_dir/.git" ] && [ ! -d "$git_roto" ]; then
    # Cloned aside, so a clone cut short is never taken for a whole one.
    borrar "$nueva"
    mkdir -p "$R/srv"
    quiet git clone "$repo" "$nueva" || sin_descarga "$repo"
    sync
    rmdir "$app_dir" 2> /dev/null || true
    mv "$nueva" "$app_dir"
  fi
  traer "$sha" "$ref" "$repo"
  # Forced: a checkout cut short, on a full disk for one, leaves files half written, and nobody works in them yet.
  { quiet git_app checkout -f --detach "$sha" && puesta_en "$sha"; } || motivo "No he podido colocar OpenCovers en el servidor" "$otra_vez"
  sync
  hecho "OpenCovers descargado"
  say "  Preparando Ubuntu (varios minutos)..."
  # The second line is of the first run, as root, which stays open until operador has got in.
  printf '%s\n' "$clave" | dice 'Todo bien\.|Preparado, menos ese paso\.' bash "$app_dir/scripts/server-setup.sh" -u operador \
    || motivo "La preparación del servidor ha fallado: $(queja)" "$otra_vez"
  command -v age-keygen > /dev/null && docker compose version > /dev/null 2>&1 \
    || motivo "Faltan programas en el servidor (Docker o age)" "$otra_vez"
  hecho "Servidor al día, con el usuario operador y las puertas que no se usan cerradas"
}

cerrar_root() {
  solo_uno
  say "  Cerrando la entrada con root y repasando..."
  dice 'Todo bien\.' bash "$app_dir/scripts/server-setup.sh" -u operador < /dev/null \
    || motivo "El repaso del servidor ha encontrado algo mal: $(queja)" "$otra_vez"
  hecho "Al servidor ya no se entra con root ni con contraseña: tú entras con operador y tu llave"
}

# The backup of an update is also encrypted to a key that dies with it, which would hide that the owner has none: nobody
# could open that backup afterwards. `age` itself judges the file. What it says is not kept: it can quote a private key.
clave_vale() { [ "$(age -R "${1:-$llaves}" < /dev/null 2> /dev/null | head -n 1)" = age-encryption.org/v1 ]; }
# Without `age` nobody can judge the file yet: the update installs it first, and then does.
clave_parece_valer() { clave_vale || { ! command -v age > /dev/null && grep -qsE '^(age1|ssh-)' "$llaves"; }; }
# KEY is what was typed, or nothing. The file that did not work is kept aside: it may hold somebody else's key.
guardar_llave() {
  ! clave_vale || return 0
  [ -n "$1" ] || motivo "En el servidor no hay ninguna clave tuya que sirva para cerrar las copias de seguridad" "Sin ella nadie podría abrir la copia que se hace antes de actualizar, así que no sigo. @PONER_CLAVE@"
  printf '%s\n' "$1" > "$llaves.nueva"
  clave_vale "$llaves.nueva" || { rm -f "$llaves.nueva"; false; } \
    || motivo "La clave pública de copias que has pegado no es correcta: le falta, le sobra o le cambia alguna letra" "Cópiala entera de tu gestor de contraseñas y vuelve a lanzar la misma orden. @PONER_CLAVE@"
  if [ -s "$llaves" ]; then
    chmod 600 "$llaves" && mv -f "$llaves" "$llaves.no-vale"
    say "  El archivo de claves que había no servía entero. Lo he apartado en $llaves.no-vale, por si dentro hay la clave de otra persona."
  fi
  mv -f "$llaves.nueva" "$llaves"
  sync
  clave_vale || motivo "No he podido guardar la clave pública de copias en el servidor" "$otra_vez"
}

# stdin: staff host, booking host, blocking key, Resend key, sender, backup key. Empty lines when .env.prod exists.
config() {
  local app="" book="" bloqueo="" resend="" remitente="" copia=""
  solo_uno
  IFS= read -r app || true; IFS= read -r book || true; IFS= read -r bloqueo || true
  IFS= read -r resend || true; IFS= read -r remitente || true; IFS= read -r copia || true
  guardar_llave "$copia"
  if [ -f "$app_dir/.env.prod" ]; then
    say "  La configuración ya estaba y no se toca."
    return 0
  fi
  { printf '%s\n' "$app" "$book" "$bloqueo" "$resend"; [ -z "$resend" ] || printf '%s\n' "$remitente"; } \
    | bash "$app_dir/scripts/env-prod-init.sh" -o "$app_dir/.env.prod" >> "$log" 2>&1 \
    && [ "$(dominio SITE_ADDRESS) $(dominio WIDGET_ADDRESS)" = "$app $book" ] && [ -n "$(valor POSTGRES_PASSWORD "$app_dir/.env.prod")" ] \
    || motivo "No se ha podido escribir la configuración: $(queja)" "Vuelve a lanzar la misma orden y revisa lo que escribes."
  sync
  hecho "Configuración escrita"
}

# construir_imagenes FOLDER PREFIX [FLAG]. One image at a time: together they need more memory than a small server has.
construir_imagenes() {
  local servicio
  for servicio in api web; do
    quiet docker compose -p "$2" -f "$1/compose.prod.yaml" --env-file "$app_dir/.env.prod" build ${3:+"$3"} "$servicio" || return 1
  done
}
# The images carry the version in FOLDER, file by file, and not only its name. A version from before this check has none:
# it can only be the one that already ran here.
lleva_la_version() {
  local guion=$1/scripts/check-images.sh
  if [ ! -e "$guion" ] && [ "$1" = "$app_dir" ]; then return 0; fi
  dice 'check-images: [1-9][0-9]* files are the ones of this version' bash "$guion" "$1" "$2-api" "$2-web" < /dev/null && sync
}
# Builds the version in FOLDER as PREFIX-api and PREFIX-web. A power cut leaves Docker's cache with empty files, which
# every later build takes for good, so when the images are not the version, the cache goes and they are built again.
construir_version() {
  local carpeta=$1 prefijo=$2
  FALLO="no se ha podido construir"
  if construir_imagenes "$carpeta" "$prefijo" && lleva_la_version "$carpeta" "$prefijo"; then return 0; fi
  [ "$(libre_kb)" -ge 500000 ] || return 1
  say "  Lo construido no ha salido bien. Suele pasar tras un apagón. Lo construyo otra vez desde cero..."
  # An image keeps its layers out of the clean-up. The ones in use stay: the way back starts them.
  if [ "$prefijo" != opencovers ] || [ -f "$instalando" ]; then quiet docker image rm -f "$prefijo-api" "$prefijo-web" || true; fi
  quiet docker builder prune -af || true
  construir_imagenes "$carpeta" "$prefijo" --no-cache || return 1
  FALLO="se construye, pero lo construido no es esa versión"
  lleva_la_version "$carpeta" "$prefijo"
}
imagen() { docker image inspect -f '{{.Id}}' "$1" 2> /dev/null || true; }
# Image names are moved, never rebuilt, while the application is closed.
imagenes() {
  local servicio
  for servicio in api web; do
    quiet docker tag "$1-$servicio" "$2-$servicio" || return 1
    [ -n "$(imagen "$1-$servicio")" ] && [ "$(imagen "$1-$servicio")" = "$(imagen "$2-$servicio")" ] || return 1
  done
}
# The API first: Caddy holds the requests that arrive while it restarts (ADR-0057).
levantar() { quiet oc up -d --no-build --wait api && quiet oc up -d --no-build --wait && en_marcha opencovers; }
# The containers that run are of the images PREFIX-api and PREFIX-web.
en_marcha() {
  local servicio
  for servicio in api web; do
    [ -n "$(imagen "$1-$servicio")" ] && [ "$(docker inspect -f '{{.Image}}' "$(oc ps -q "$servicio")" 2>> "$log")" = "$(imagen "$1-$servicio")" ] || return 1
  done
}
quitar_nueva() {
  rm -rf "$nueva"
  docker image rm opencovers-nueva-{api,web} > /dev/null 2>&1 || true
}
# Only once nothing has to go back: the way back starts the images it keeps.
recoger() {
  quitar_nueva
  docker image rm opencovers-antes-{api,web} > /dev/null 2>&1 || true
}

# Before the application starts for the first time, PostgreSQL works and is on the disk. The first run that fails here may
# only have been slow, so it asks to repeat.
preparar_base() {
  local antes imagen_db
  antes=$(fase)
  apuntar_fase base || motivo "No he podido escribir en el disco del servidor" "$otra_vez"
  if ! { quiet oc up -d --no-build --wait db && deja_entrar; }; then
    imagen_db=$(oc config --images db 2>> "$log")
    [ -n "$(imagen "$imagen_db")" ] || llega_a_docker_hub "$imagen_db" \
      || motivo "El servidor no llega a la página de donde se descarga la base de datos (Docker Hub), o no le deja descargar más por ahora" "Espera una hora y vuelve a lanzar la misma orden. Si se repite, pide ayuda."
    [ "$antes" != base ] || a_medias
    motivo "La base de datos no arranca" "$otra_vez"
  fi
  apuntar_fase abierta || motivo "No he podido escribir en el disco del servidor" "$otra_vez"
}
arrancar() {
  solo_uno
  say "  Construyendo la aplicación (la primera vez, unos 10 minutos)..."
  construir_version "$app_dir" opencovers || motivo "La aplicación $FALLO" "$otra_vez"
  say "  Arrancando..."
  if sin_abrir; then preparar_base; fi
  levantar || motivo "La aplicación no arranca" "$otra_vez"
  hecho "Aplicación construida y en marcha"
}

comprobar_instalacion() {
  solo_uno
  salud "$1" "$2" "${OC_SEGUNDOS:-300}" toda || motivo "Todavía no va todo: $FALLO" "Espera 5 minutos y vuelve a lanzar la misma orden: la primera vez, el certificado de seguridad de la web puede tardar. Si tu proveedor tiene un cortafuegos en su panel, abre en él los puertos 80 y 443. Si se repite, pide ayuda."
  borrar "$instalando"
}

solo_adelante() {
  contiene HEAD "$1" \
    || motivo "El servidor tiene una versión más nueva que la publicada, o distinta" "No la cambio por una más antigua. Pide ayuda."
}
# The install puts it. A server prepared by hand may lack it, and without it there is no backup.
poner_age() {
  command -v age > /dev/null && command -v age-keygen > /dev/null && return 0
  say "  Instalando «age», el programa que cierra con llave las copias de seguridad..."
  quiet apt-get update || true
  quiet env DEBIAN_FRONTEND=noninteractive apt-get -yq -o DPkg::Lock::Timeout=600 install age && command -v age-keygen > /dev/null
}
con_age() {
  poner_age \
    || motivo "Falta «age» en el servidor, el programa que cierra con llave las copias de seguridad, y no he podido instalarlo" "Vuelve a lanzar la misma orden dentro de una hora: lo intenta otra vez. Si se repite, pide a quien te ayuda que lo instale en el servidor con: sudo apt install age"
}
# The backup of an update holds guests who may ask to be erased later, so it lasts 30 days (ADR-0045), also when it is the
# only one. The slash: `find` does not go into a link without it.
caducar_copias() {
  local unidad=$R/etc/systemd/system/opencovers-copias
  mkdir -p "$copias" "${unidad%/*}" && chmod 700 "$copias"
  printf '[Unit]\nDescription=Deletes the backups of OpenCovers updates older than 30 days\n\n[Service]\nType=oneshot\nExecStart=/usr/bin/find %s/ -maxdepth 1 -type f -name *.dump.age* -mmin +43200 -delete\n' "$copias" > "$unidad.service"
  printf '[Unit]\nDescription=Deletes the backups of OpenCovers updates older than 30 days\n\n[Timer]\nOnCalendar=hourly\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n' > "$unidad.timer"
  sync
  quiet systemctl daemon-reload && quiet systemctl enable --now opencovers-copias.timer && [ "$(systemctl is-enabled opencovers-copias.timer 2>> "$log")" = enabled ]
}
# Builds the new version beside the running one. Nothing that runs changes.
# stdin: the backup key, when the server has none that works.
construir() {
  local sha=$1 ref=$2 repo=$3 copia=""
  solo_uno
  vigila=1 limpia=1
  IFS= read -r copia || true
  con_age
  guardar_llave "$copia"
  caducar_copias || motivo "No he podido dejar puesto el borrado de las copias de seguridad a los 30 días" "$otra_vez"
  traer "$sha" "$ref" "$repo"
  solo_adelante "$sha"
  borrar "$nueva"
  mkdir -p "$nueva"
  git_app archive "$sha" | tar -x -C "$nueva" && igual_que "$sha" "$nueva" || motivo "No he podido preparar la versión nueva" "$otra_vez"
  say "  Construyendo la versión nueva aparte, sin tocar la que está puesta..."
  construir_version "$nueva" opencovers-nueva || motivo "La versión nueva $FALLO" "Vuelve a lanzar la misma orden más tarde. Si se repite, pide ayuda."
}

# --no-recreate: with the new version's files in place, the database must not be replaced by theirs.
arrancar_base() { quiet oc up -d --no-build --no-recreate --wait db; }
# Leaves one database, the good one, whatever an earlier run left. Safe to repeat from any point.
arreglar_datos() {
  local version
  # Docker waits longer and longer between tries when the database fails, on a full disk for one: restart it once.
  arrancar_base || { quiet oc restart db; arrancar_base; } || motivo "La base de datos no arranca" "$otra_vez"
  case "$(situacion 2>> "$log" || true)" in
    normal) ;;
    abierta) asentar ;;
    a-medias)
      say "  Dejando la versión y los datos de antes de la actualización..."
      version=$(sql postgres "SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname = '$antes'")
      sanar_git "$version"
      # The old code before the old data: from the rename on, whoever starts the application starts that code.
      quiet git_app checkout -f --detach "$version" && puesta_en "$version" && { imagenes opencovers-antes opencovers || construir_version "$app_dir" opencovers; } \
        && quiet oc up -d --no-build --wait db && quiet oc stop api \
        || motivo "No he podido volver a la versión de antes" "Vuelve a lanzar la misma orden: sigue desde aquí, y tus datos están a salvo. Si se repite, pide ayuda."
      borrar_base "$prueba"
      case "$(cuantas opencovers)" in
        1) renombrar "ALTER DATABASE opencovers RENAME TO $prueba; ALTER DATABASE $antes RENAME TO opencovers" "opencovers $prueba" ;;
        0) renombrar "ALTER DATABASE $antes RENAME TO opencovers" opencovers ;;
        *) false ;;
      esac || motivo "No he podido devolver los datos a su sitio" "Vuelve a lanzar la misma orden: sigue desde aquí, y tus datos están a salvo. Si se repite, pide ayuda." ;;
    dudosa)
      DETALLE="    | bases «opencovers» y «${antes}»: no las ha dejado así este script; hay que ver cuál tiene los datos"
      motivo "Los datos del servidor no están como los deja esta orden, y no puedo saber cuáles son los buenos" "No borres ni reinstales nada. Repetir la orden no lo arregla: manda esta pantalla a quien te ayuda con OpenCovers." ;;
    *) motivo "No puedo leer la base de datos" "Reinicia el servidor desde el panel de tu proveedor, espera 5 minutos y repite la orden. Si se repite, pide ayuda." ;;
  esac
  # Nobody could write to the copy, so there is nothing in it that the good one lacks.
  borrar_base "$prueba"
  borrar_base "$reserva"
}

# What to do first when a run finds the application closed. A version that does not start is not the end: the run goes
# on, and a newer one can replace it.
recuperar() {
  solo_uno
  vigila=1
  arreglar_datos
  say "  Arrancando la aplicación..."
  if levantar || { construir_version "$app_dir" opencovers && levantar; }; then recoger; fi
  avisar_guardada
}

huella() {
  sql "$1" "SELECT format('%I.%I', table_schema, table_name), query_to_xml(format('SELECT count(*) AS filas, sum(hashtextextended(fila_::text, 0)) AS contenido FROM %I.%I fila_', table_schema, table_name), true, true, '')
    FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1"
}
preparar_llave() {
  poner_age || return 1
  [ -d "$trabajo" ] || mkdir -m 700 "$trabajo" || return 1
  [ -s "$trabajo/llave" ] || quiet age-keygen -o "$trabajo/llave" || return 1
  [ -s "$trabajo/llave" ]
}
# The dump is also encrypted to a key that lives only for this step, to restore that very file. What it is gets written
# down, and both reach the disk before anything relies on them.
copia_probada() {
  local fichero buena guiones=$app_dir/scripts
  [ ! -d "$nueva/scripts" ] || guiones=$nueva/scripts
  # The database keeps its number when it is renamed: a note from an update that failed would pass for this one's.
  rm -f "$nota"
  FALLO="no se ha podido hacer la copia de seguridad"
  preparar_llave || return 1
  FALLO="en el servidor no hay ninguna clave tuya que sirva para cerrar la copia de seguridad"
  clave_vale || return 1
  FALLO="no se ha podido hacer la copia de seguridad"
  # The empty line: a file written by hand may lack its last line break, and the two keys would become one.
  { cat "$llaves"; echo; age-keygen -y "$trabajo/llave"; } > "$trabajo/destinatarios" 2>> "$log" && clave_vale "$trabajo/destinatarios" || return 1
  fichero=$(BACKUP_MARK=0 DB_NAME=$antes bash "$guiones/backup.sh" -f "$app_dir/compose.prod.yaml" -e "$app_dir/.env.prod" -r "$trabajo/destinatarios" -d "$copias" \
    2>> "$log" < /dev/null | tee -a "$log" | sed -n 's/.* wrote \(.*\.dump\.age\) (.*/\1/p') || return 1
  # One lock per key in the header of the file: the owner's, and the one of this step.
  [ -s "$fichero" ] && [ "$(sed -n '/^---/q; /^-> /p' "$fichero" | wc -l)" -ge "$(grep -cE '^[[:space:]]*(age1|ssh-)' "$trabajo/destinatarios")" ] || return 1
  FALLO="la copia de seguridad no se ha podido recuperar"
  quiet bash "$guiones/restore.sh" -f "$app_dir/compose.prod.yaml" -e "$app_dir/.env.prod" -k "$trabajo/llave" -i "$fichero" -n "$prueba" || return 1
  FALLO="la copia de seguridad no tiene los mismos datos que el original"
  buena=$(huella "$antes" 2>> "$log") && [ -n "$buena" ] && [ "$buena" = "$(huella "$prueba" 2>> "$log")" ] || return 1
  FALLO="no se ha podido guardar la copia de seguridad en el disco"
  sync && printf 'base=%s\nfichero=%s\nbytes=%s\nsha256=%s\n' "$(numero_de "$antes")" "$fichero" "$(peso "$fichero")" "$(suma "$fichero")" > "$nota" && sync && copia_en_regla
}
numero_de() { sql postgres "SELECT oid FROM pg_database WHERE datname = '$1'"; }
peso() { wc -c < "$1" | tr -d ' '; }
suma() { sha256sum < "$1" | cut -d ' ' -f 1; }
# The backup written down is of this very database, and it is still whole on the disk.
copia_en_regla() {
  local fichero
  fichero=$(valor fichero "$nota")
  [ -n "$fichero" ] && [ -s "$fichero" ] && [ -n "$(valor base "$nota")" ] && [ "$(valor base "$nota")" = "$(numero_de "$antes")" ] \
    && [ "$(valor bytes "$nota")" = "$(peso "$fichero")" ] && [ -n "$(valor sha256 "$nota")" ] && [ "$(valor sha256 "$nota")" = "$(suma "$fichero")" ]
}
# The only place that deletes the database from before an update, and only with a good backup of it. A migration may
# have dropped something on purpose, so what the open one holds does not replace it.
borrar_antes() {
  local bien=0
  borrar_base "$reserva"
  case "$(cuantas "$antes")" in 0) return 0 ;; 1) ;; *) return 1 ;; esac
  if ! copia_en_regla; then
    say "  La copia de seguridad de la última actualización no está o está estropeada. Hago otra..."
    borrar_base "$prueba"
    copia_probada || bien=1
    borrar_base "$prueba"
    [ "$bien" = 0 ] || return 1
  fi
  borrar_base "$antes"
  rm -f "$nota"
}
avisar_guardada() {
  [ "$guardada" = 1 ] || return 0
  if clave_parece_valer; then
    say "@AVISO|Los datos de antes de la última actualización siguen guardados en el servidor, porque no he podido hacer una copia de seguridad buena de ellos. Pide ayuda antes de volver a actualizar."
  else
    say "@AVISO|Los datos de antes de la última actualización siguen guardados en el servidor. No los borro sin una copia de seguridad que tú puedas abrir, y no hay ninguna clave tuya que sirva para cerrarla. @PONER_CLAVE@"
  fi
}
# con_base DATABASE LINE COMMAND: runs a command of the new version against DATABASE instead of the one in use. It counts
# only if it says LINE.
con_base() {
  local base=$1 linea=$2
  shift 2
  printf 'services:\n  api:\n    environment:\n      DATABASE_URL: postgres://opencovers:${POSTGRES_PASSWORD}@db:5432/%s\n      RESEND_API_KEY: ""\n' "$base" > "$trabajo/prueba.yaml"
  dice "$linea" docker compose -f "$app_dir/compose.prod.yaml" -f "$trabajo/prueba.yaml" --env-file "$app_dir/.env.prod" run --rm --no-deps -T api "$@" < /dev/null
}
# The number of the newest migration of the version in place.
ultima_migracion() { grep -oE '"when": *[0-9]+' "$app_dir/apps/api/migrations/meta/_journal.json" 2>> "$log" | grep -oE '[0-9]+$' | sort -n | tail -n 1; }
# The new version, whole, on its real addresses, over a copy that refuses every write.
probar_nueva() {
  local sha=$1 app=$2 book=$3 ultima
  FALLO="no se ha podido colocar la versión nueva"
  quiet git_app checkout --detach "$sha" && sync && puesta_en "$sha" && imagenes opencovers-nueva opencovers \
    && ultima=$(ultima_migracion) && [ -n "$ultima" ] || return 1
  # A damaged download of the base image fails here as a bad version does, and nothing tells them apart.
  FALLO="al adaptar los datos ha fallado la versión nueva o su descarga"
  con_base "$prueba" "migrate: done, the database is at $ultima" pnpm db:migrate || return 1
  FALLO="no se ha podido hacer la copia para la reserva de prueba"
  renombrar "CREATE DATABASE $reserva TEMPLATE $prueba STRATEGY FILE_COPY" "$antes $prueba" "$reserva" || return 1
  FALLO="al guardar una reserva de prueba ha fallado la versión nueva o su descarga"
  con_base "$reserva" "try-booking: 1 booking saved" pnpm db:try-booking "$reserva" || return 1
  # Never a reason to stop here, with the application closed: `borrar_antes` insists once it is open.
  sql postgres "DROP DATABASE IF EXISTS $reserva WITH (FORCE)" >> "$log" 2>&1 || true
  FALLO="no se ha podido preparar la copia para probar la versión nueva"
  sql "$prueba" "ANALYZE" >> "$log" 2>&1 || return 1
  sql postgres "ALTER DATABASE $prueba SET default_transaction_read_only = on; COMMENT ON DATABASE $prueba IS '$marca'" >> "$log" 2>&1 || return 1
  # Asked to the copy itself: opened without this, it would take bookings before anybody has tried it.
  [ "$(sql "$prueba" "SHOW default_transaction_read_only" 2>> "$log")" = on ] || return 1
  renombrar "ALTER DATABASE $prueba RENAME TO opencovers" "opencovers $antes" || return 1
  [ "$(situacion 2>> "$log")" = a-medias ] || return 1
  FALLO="al arrancar ha fallado la versión nueva o su descarga"
  levantar || return 1
  salud "$app" "$book" "${OC_SEGUNDOS:-60}" prueba || return 1
  FALLO="alguien ha cambiado la aplicación durante la actualización"
  en_marcha opencovers-nueva
}
# Closes the connections made while the copy refused writes, so that the application opens new ones. Twice, because one
# may have been starting.
asentar() {
  local i
  for i in 1 2; do
    sql postgres "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'opencovers'" >> "$log" 2>&1 || true
    [ "$i" = 2 ] || sleep "${OC_ESPERA:-1}"
  done
  borrar_antes || guardada=1
}

actualizar() {
  local sha=$1 app=$2 book=$3 actual fallo
  solo_uno
  vigila=1 limpia=1
  borrar "$ultimo"
  con_age
  guardar_llave ""
  arreglar_datos
  [ "$guardada" = 0 ] || motivo "En el servidor siguen los datos de antes de la última actualización, y no he podido hacer una copia de seguridad buena de ellos" "No los borro ni actualizo encima. Pide ayuda antes de volver a intentarlo."
  # From here on it is an update, whatever became of the install.
  borrar "$instalando"
  actual=$(git_app rev-parse HEAD)
  solo_adelante "$sha"
  preparar_llave || motivo "No he podido preparar la copia de seguridad" "$otra_vez"
  imagenes opencovers opencovers-antes || { construir_version "$app_dir" opencovers && imagenes opencovers opencovers-antes; } \
    || motivo "No he podido guardar la versión de ahora para poder volver a ella" "$otra_vez"
  [ "$(libre_kb)" -gt "$(sql postgres "SELECT pg_database_size('opencovers') / 1024 * 4 + 1000000")" ] \
    || motivo "No queda sitio en el disco del servidor para copiar los datos" "Pon un disco más grande desde el panel de tu proveedor, o pide ayuda, y repite la orden."

  say "  Desde ahora y hasta que acabe nadie puede reservar. Copiando los datos y comprobando la copia..."
  FALLO="no se han podido apartar los datos"
  if quiet oc stop api && renombrar "ALTER DATABASE opencovers RENAME TO $antes; COMMENT ON DATABASE $antes IS '$actual'" "$antes" \
    && [ "$(situacion 2>> "$log")" = a-medias ] && copia_probada && say "  Copia comprobada. Probando la versión nueva antes de abrirla..." && probar_nueva "$sha" "$app" "$book"; then
    FALLO="no se ha podido abrir la versión nueva"
    sql postgres "ALTER DATABASE opencovers RESET default_transaction_read_only" >> "$log" 2>&1 || true
  fi
  if [ "$(situacion 2>> "$log" || true)" != abierta ]; then
    fallo=$FALLO DETALLE=$(detalle)
    arreglar_datos
    # Twice: somebody who starts the application by hand at that moment makes the first try fail.
    if levantar || levantar; then recoger; fi
    salud "$app" "$book" "${OC_SEGUNDOS:-60}" \
      || recordar "La actualización no ha salido ($fallo). He dejado la versión de antes, pero $FALLO" "Vuelve a lanzar la misma orden: lo primero que hace es arrancarla. Si se repite, pide ayuda."
    recordar "La actualización no ha salido ($fallo). He dejado la versión de antes, que funciona y guarda reservas" "No tienes que arreglar nada. Pide ayuda antes de volver a intentarlo."
  fi
  asentar
  salud "$app" "$book" "${OC_SEGUNDOS:-60}" \
    || recordar "La versión nueva funcionaba, pero ha dejado de responder al abrirla ($FALLO)" "Vuelve a lanzar la misma orden: lo primero que hace es arrancarla. Si se repite, pide ayuda."
  recoger
  avisar_guardada
  hecho "Actualizado"
}

accion=$1
shift
"$accion" "$@"
say "@FIN"
REMOTO
}

# ---- From here on, this computer. ----

repo=${OPENCOVERS_REPO:-https://github.com/David-Cabeza/OpenCovers.git}
rama=${OPENCOVERS_RAMA:-}
api=${OPENCOVERS_API:-https://api.github.com/repos/David-Cabeza/OpenCovers}
guia=https://github.com/David-Cabeza/OpenCovers/blob/main/docs/instalar.md

paso_n=0 paso_titulo="" hechos="" tmp="" rdir="" direccion="" usuario="" login="" clave="" clave_op="" sudo_clave=0
terminado=0 ensayo=0 en_marcha=0 cambios=0 nada=0 queda="" agente=0 modo="" cerrada="" aviso=""

paso() { paso_n=$((paso_n + 1)); paso_titulo=$1; printf '\nPaso %s. %s\n' "$paso_n" "$1"; }
bien() { printf '  BIEN  %s\n' "$*"; }
anota() { hechos="$hechos  - $1"$'\n'; }

nadie() { if [ "$cerrada" = quizas ]; then printf 'PUEDE QUE AHORA MISMO NADIE PUEDA RESERVAR'; else printf 'AHORA MISMO NADIE PUEDE RESERVAR'; fi; }
avisar() { [ -z "$aviso" ] || printf 'AVISO: %s\n' "$aviso"; }

# copias_hora START_OR_END: what to say of the hourly backup, from what step 3 saw. Nothing when a good one is a day old at
# most, or when step 3 did not get to look. It stops nothing.
copias_hora() {
  local estado edad cuando que titulo="NO TIENES UNA COPIA DE SEGURIDAD BUENA DE LAS ÚLTIMAS 24 HORAS" orden="sudo systemctl start opencovers-backup; sudo journalctl -u opencovers-backup -n 8 --no-pager"
  [ -n "$modo" ] || return 0
  IFS='|' read -r estado edad cuando <<< "$(valor_de copia)"
  if [ "$estado" = buena ]; then return 0; fi
  if [ "$modo$estado" = instalarninguna ]; then
    if [ "$1" = principio ]; then
      printf '  Copias de seguridad de cada hora: aún no hay ninguna. En una instalación nueva es normal. Al acabar te digo cómo se ponen.\n'
    else
      printf '\nTe falta un paso antes de abrir: las copias de seguridad de cada hora. Aún no hay ninguna, y en una instalación nueva es normal.\n'
      printf 'Un restaurante real no abre sin ellas y sin haber probado a recuperar una.\n'
      printf '  Cómo se ponen: %s#parte-4-la-copia-de-cada-hora\n' "$guia"
      printf '  Cómo se prueba: %s#parte-6-ensayo-de-restauración\n' "$guia"
    fi
    return 0
  fi
  case "$estado" in
    vieja)
      if [ "$edad" -lt 172800 ]; then que="hace $((edad / 3600)) horas"; else que="hace $((edad / 86400)) días"; fi
      que="La última copia buena de cada hora es de $que ($cuando)." ;;
    futura)
      titulo="NO SÉ SI TIENES UNA COPIA DE SEGURIDAD BUENA DE LAS ÚLTIMAS 24 HORAS"
      que="La última copia buena de cada hora tiene una fecha que aún no ha llegado ($cuando). El reloj del servidor ha cambiado, así que no sé de cuándo es."
      orden="date; $orden" ;;
    ninguna) que="No consta ninguna copia buena de cada hora." ;;
    *)
      titulo="NO SÉ SI TIENES UNA COPIA DE SEGURIDAD BUENA DE LAS ÚLTIMAS 24 HORAS"
      que="No he podido leer cuándo fue la última copia buena de cada hora." ;;
  esac
  printf '\nAVISO: %s.\n' "$titulo"
  printf '  %s\n  Si el servidor se estropea, puedes perder las reservas.\n' "$que"
  if [ -z "$(valor_de fuera)" ]; then
    printf '  Qué hacer: no veo que las copias de cada hora estén puestas. Ponlas hoy: %s#parte-4-la-copia-de-cada-hora\n' "$guia"
  else
    printf '  Qué hacer: cuando acabe esta orden, haz una. Copia esta línea y pulsa Intro:\n    ssh -t %s "%s"\n' "$login@$direccion" "$orden"
    if [ "$estado" = futura ]; then printf '  La primera línea que sale es la hora del servidor. Si no es la de ahora, pide ayuda.\n'; fi
    printf '  Ha ido bien si sale «backup: done». Si sale ERROR, esa línea dice por qué. Más: %s#paso-20-hacer-la-primera-copia\n' "$guia"
    if [ "$estado" = ninguna ]; then printf '  Si es la primera vez que actualizas con esta orden, puede que vayan bien: las versiones de antes no lo apuntaban.\n'; fi
  fi
  if [ "$1" = principio ]; then printf '  Esto no para la actualización. Te lo repito al acabar.\n'; fi
}

# Everything that ends early goes through here. When nobody can book, that is the first line.
parar() {
  terminado=1
  printf '\n'
  case "$cerrada" in
    1 | quizas) printf 'ATENCIÓN: %s.\n' "$(nadie)" ;;
  esac
  printf 'PARADO en el paso %s: %s\n' "$paso_n" "$paso_titulo"
  printf 'Qué ha pasado: %s.\nQué hacer: %s\n' "${1%.}" "$2"
  [ -z "$hechos" ] || printf 'Ya hecho en el servidor:\n%s' "$hechos"
  if [ "$en_marcha" = 1 ]; then
    printf 'Cómo queda: el servidor termina solo lo que estaba haciendo, si no se ha apagado. Al repetir la orden sigue desde ahí.\n'
  elif [ -n "$queda" ]; then
    printf 'Cómo queda: %s\n' "$queda"
  elif [ "$cambios" = 0 ] || [ "$nada" = 1 ]; then
    printf 'Cómo queda: esta orden no ha cambiado nada en el servidor.\n'
  else
    printf 'Cómo queda: a medias. Repetir la misma orden no hace daño: sigue desde donde se quedó.\n'
  fi
  avisar
  printf 'Si necesitas ayuda: copia esta pantalla desde «PARADO» y mándasela a quien te ayuda con OpenCovers. No lleva claves.\n'
  printf 'No mandes nunca contraseñas, claves ni la configuración del servidor. El detalle está allí, en /var/log/opencovers-instalar.log.\n'
  exit 1
}

limpiar() {
  local status=$? copias=""
  trap '' INT TERM HUP
  set +e
  if [ -t 0 ]; then stty echo 2> /dev/null; fi
  if [ "$status" != 0 ] && [ "$terminado" = 0 ]; then
    (parar "se ha interrumpido" "Vuelve a lanzar la misma orden. Si el servidor sigue trabajando, te lo dirá.")
  fi
  if [ "$status" = 0 ] || [ "$modo" = actualizar ]; then copias=$(copias_hora final); fi
  if [ -n "$rdir" ] && [ -n "$login" ]; then
    conectar "rm -rf '$rdir'" < /dev/null > /dev/null 2>&1
  fi
  if [ "$agente" = 1 ]; then ssh-agent -k > /dev/null 2>&1; fi
  if [ -n "$tmp" ]; then
    cerrar_conexion
    rm -rf "$tmp"
  fi
  # The last thing on the screen, however the run ends.
  [ -z "$copias" ] || printf '%s\n' "$copias"
  exit "$status"
}

ssh_opciones=()
conectar_como() {
  local quien=$1
  shift
  ssh "${ssh_opciones[@]}" "$quien@$direccion" "$@"
}
conectar() { conectar_como "$login" "$@"; }
cerrar_conexion() {
  local u
  for u in $usuarios_vistos; do
    ssh -o "ControlPath=$tmp/%C" -O exit "$u@$direccion" > /dev/null 2>&1
  done
}
usuarios_vistos=""

# The server's progress, line by line as it comes. Not awk: Ubuntu's mawk keeps a pipe's lines until it ends.
mostrar() {
  local l
  while IFS= read -r l || [ -n "$l" ]; do
    case "$l" in @*) ;; *) printf '%s\n' "$l" ;; esac
  done
}

como_root() {
  if [ "$login" = root ]; then return 0; fi
  if [ "$sudo_clave" = 1 ]; then printf "sudo -k -S -p ''"; else printf 'sudo'; fi
}
con_clave() { if [ "$sudo_clave" = 1 ] && [ "$login" != root ]; then printf '%s\n' "$clave"; fi; }

# Runs one action on the server. Its standard input is $entrada. Stops with the server's own reason.
entrada=""
# The one place that says how to put the backup key by hand.
poner_clave() {
  printf 'Para ponerla tú, copia esta línea, cambia age1... por tu clave PÚBLICA de copias entera (está en tu gestor de contraseñas), pulsa Intro y repite la orden:  ssh -t %s "sudo sh -c '"'mkdir -p /etc/opencovers; echo age1... > /etc/opencovers/backup-recipients.txt'"'"  . Si no la tienes, cómo se crea: %s#paso-5-el-par-de-claves-de-las-copias' "$login@$direccion" "$guia"
}
remoto() {
  local como
  como=$(poner_clave)
  local status linea que="" hacer="" args="" a fin=0 estaba=$cerrada
  for a in "$@"; do args="$args '$a'"; done
  en_marcha=1 cambios=1 queda="" nada=0
  # These two close the application or open it. If the connection drops, what became of it is not known here.
  case "$1" in recuperar | actualizar) cerrada=quizas estaba="" ;; esac
  set +e
  { con_clave; printf '%s' "$entrada"; } \
    | conectar "$(como_root) bash '$rdir/remoto.sh' $args" 2> "$tmp/ssh.err" \
    | tee "$tmp/salida" | mostrar
  status=${PIPESTATUS[1]}
  set -e
  entrada=""
  while IFS= read -r linea; do
    case "$linea" in
      @HECHO\|*) anota "${linea#@HECHO|}" ;;
      @QUEDA\|*) queda=${linea#@QUEDA|} ;;
      @AVISO\|*) aviso=${linea#@AVISO|} aviso=${aviso//@PONER_CLAVE@/$como} ;;
      @NADA) nada=1 ;;
      @CERRADA\|*) estaba=${linea#@CERRADA|} ;;
      @FIN) fin=1 ;;
      @MOTIVO\|*) linea=${linea#@MOTIVO|}; que=${linea%%|*}; hacer=${linea#*|} hacer=${hacer//@PONER_CLAVE@/$como} ;;
    esac
  done < "$tmp/salida"
  # A reason from the server, or its success, means the step ended there, so what it did is known.
  if [ "$fin" = 1 ] || [ -n "$que" ]; then en_marcha=0 cerrada=$estaba; fi
  [ "$fin" = 0 ] || return 0
  [ -z "$que" ] || parar "$que" "$hacer"
  queda=""
  # 255 is ssh losing the server; 128 and up is ssh itself being killed here.
  [ "$status" != 255 ] && [ "$status" -lt 128 ] || parar "se ha cortado la conexión con el servidor" \
    "Vuelve a lanzar la misma orden en cuanto tengas conexión. Si el servidor sigue trabajando, te lo dirá."
  parar "el servidor no ha podido terminar este paso: $(tail -n 1 "$tmp/ssh.err")" "Vuelve a lanzar la misma orden. Si se repite, pide ayuda."
}

# What ssh said, when the cause is the disk and not the connection.
sin_disco() {
  ! grep -qiE 'no space left|disk quota|read-only file system' "$tmp/ssh.err" \
    || parar "el disco del servidor está lleno o no deja escribir" "Pon un disco más grande desde el panel de tu proveedor, o pide ayuda, y vuelve a lanzar la misma orden."
}
# In memory when the disk has no room, since a full disk is one of the things this has to get out of.
subir() {
  local donde
  [ -z "$rdir" ] || return 0
  for donde in /tmp /dev/shm; do
    rdir=$(conectar "mktemp -d $donde/opencovers.XXXXXX" < /dev/null 2>> "$tmp/ssh.err") \
      && guion_remoto | conectar "cat > '$rdir/remoto.sh'" 2>> "$tmp/ssh.err" && return 0
    [ -z "$rdir" ] || conectar "rm -rf '$rdir'" < /dev/null > /dev/null 2>&1 || true
    rdir=""
  done
  sin_disco
  parar "no he podido empezar a trabajar en el servidor: $(tail -n 1 "$tmp/ssh.err")" "Comprueba tu conexión a internet y vuelve a lanzar la misma orden. Si se repite, pide ayuda."
}

# Read only, without leaving a file there: the script goes in on standard input. Its answers go to FILE.
mirar_servidor() {
  local fichero=$1 r=0 m
  shift
  { con_clave; guion_remoto; } | conectar "$(como_root) bash -s -- $*" > "$fichero" 2> "$tmp/ssh.err" || r=$?
  if [ "$r" = 0 ] && grep -qx '@FIN' "$fichero"; then return 0; fi
  corte_si "$r"
  m=$(sed -n 's/^@MOTIVO|//p' "$fichero")
  [ -z "$m" ] || parar "${m%%|*}" "${m#*|}"
  sin_disco
  parar "no puedo revisar el servidor: $(tail -n 1 "$tmp/ssh.err")" "Vuelve a lanzar la misma orden. Si se repite, pide ayuda."
}

# read -s shows nothing and leaves nothing in the shell history. `falta_algo` and `si_no` say, when nobody answers, what
# the question was for and what else can be done.
falta_algo="" si_no=""
preguntar() {
  local var=$1 texto=$2 oculto=$3 valida=$4 pista=$5 x intentos=0
  while :; do
    printf '  %s: ' "$texto"
    if [ "$oculto" = 1 ]; then
      IFS= read -r -s x || parar "${falta_algo}no has contestado" "Vuelve a lanzar la misma orden y responde a las preguntas.$si_no"
      printf '\n'
    else
      IFS= read -r x || parar "${falta_algo}no has contestado" "Vuelve a lanzar la misma orden y responde a las preguntas.$si_no"
    fi
    x=${x%$'\r'}
    x=${x#"${x%%[![:space:]]*}"}
    x=${x%"${x##*[![:space:]]}"}
    if "$valida" "$x"; then break; fi
    intentos=$((intentos + 1))
    [ "$intentos" -lt 3 ] || parar "${falta_algo}lo que has escrito no es lo que hace falta" "$pista Búscalo y vuelve a lanzar la misma orden.$si_no"
    printf '  Eso no es. %s\n' "$pista"
  done
  printf -v "$var" '%s' "$x"
}
v_dominio() { [[ "$1" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]]; }
v_direccion() { [[ "$1" =~ ^([a-z_][a-z0-9_-]*@)?[A-Za-z0-9._:-]+$ ]] && [[ "$1" != -* ]]; }
v_bloqueo() { [[ "$1" =~ ^MCowBQYDK2VuAyEA[A-Za-z0-9+/]{43}=$ ]]; }
v_copia() { [[ "$1" =~ ^age1[0-9a-z]{58}$ ]]; }
v_resend() { [[ -z "$1" || "$1" =~ ^re_[A-Za-z0-9_-]+$ ]]; }
v_remitente() { [[ "$1" == *?@?* && "$1" != *[\"\$\\\`]* ]]; }
v_clave_nueva() { [ "${#1}" -ge 12 ]; }
v_clave() { [ -n "$1" ]; }

# A dropped connection must never read as a wrong password or as an application that is down.
# 255 is ssh losing the server; 128 and up is ssh itself being killed here.
corte_si() {
  if [ "$1" = 255 ] || [ "$1" -ge 128 ]; then
    parar "se ha cortado la conexión con el servidor" "Comprueba tu conexión a internet y vuelve a lanzar la misma orden."
  fi
}

pedir_clave_sudo() {
  local intentos=0 r de=", el usuario que administra el servidor" cual="Es la que elegiste al instalar; está en tu gestor de contraseñas."
  [ "$login" = operador ] || de=" en el servidor" cual="Es la que ese usuario escribe allí para usar sudo."
  while :; do
    preguntar clave "Contraseña de «${login}»$de (al escribir no se ve nada, es normal)" 1 v_clave "$cual"
    r=0
    printf '%s\n' "$clave" | conectar "sudo -k -S -p '' true" > /dev/null 2>&1 || r=$?
    [ "$r" != 0 ] || return 0
    corte_si "$r"
    intentos=$((intentos + 1))
    [ "$intentos" -lt 3 ] || parar "la contraseña de $login no es correcta" "Búscala en tu gestor de contraseñas y vuelve a lanzar la misma orden."
    printf '  Esa contraseña no entra.\n'
  done
}

# Logs in as USER, or explains why not. 1 when the server refuses the key for that user.
probar_entrada() {
  usuarios_vistos="$usuarios_vistos $1"
  if conectar_como "$1" true < /dev/null > /dev/null 2> "$tmp/ssh.err"; then return 0; fi
  if grep -q 'IDENTIFICATION HAS CHANGED' "$tmp/ssh.err"; then
    parar "este servidor no es el mismo que la última vez que entraste" \
      "Si lo has reinstalado tú, es normal: tu ordenador recuerda el de antes. Para que lo olvide, copia esta línea, pulsa Intro y repite la orden:  ssh-keygen -R $direccion  . Si no lo has reinstalado, no sigas y pide ayuda: alguien podría estar haciéndose pasar por tu servidor."
  fi
  if grep -q 'Permission denied' "$tmp/ssh.err"; then return 1; fi
  local detalle_ssh
  detalle_ssh=$(tail -n 1 "$tmp/ssh.err")
  parar "no consigo llegar a tu servidor${detalle_ssh:+ ($detalle_ssh)}" \
    "Comprueba que la dirección está bien escrita, que tienes internet y que el servidor está encendido (se ve en el panel de tu proveedor). Si te ha pedido la frase de tu llave, repite y contesta antes de 2 minutos."
}

# The IPv4 address that this computer reaches the server at, or `-`. On a connection of its own: an open one does not say.
direccion_vista() {
  local v
  v=$(ssh -o LogLevel=DEBUG1 -o ControlPath=none -o BatchMode=yes "${ssh_opciones[@]}" "$login@$direccion" true < /dev/null 2>&1 \
    | sed -n 's/^debug1: Connecting to .* \[\([0-9.]*\)\] port .*/\1/p' | tail -n 1) || v=""
  printf '%s' "${v:--}"
}

# A login from scratch, not one more session on a connection that is already open.
entrada_nueva() {
  usuarios_vistos="$usuarios_vistos $1"
  ssh -o ControlPath=none "${ssh_opciones[@]}" "$1@$direccion" 'echo dentro' < /dev/null 2> "$tmp/ssh.err" | grep -qx dentro
}

# A key with a passphrase is asked for once: an agent made for this run holds it, and dies with the run. Someone whose
# own agent already holds keys keeps it.
preparar_agente() {
  local r=0
  command -v ssh-agent > /dev/null && command -v ssh-add > /dev/null || return 0
  ssh-add -l > /dev/null 2>&1 || r=$?
  [ "$r" != 0 ] || return 0
  SSH_AGENT_PID=""
  eval "$(ssh-agent -s -t 14400 2> /dev/null)" > /dev/null 2>&1 || return 0
  [ -n "$SSH_AGENT_PID" ] || return 0
  agente=1
  ssh_opciones+=(-o AddKeysToAgent=yes)
}

valor_de() { sed -n "s/^$1=//p" "$tmp/hechos" | head -n 1; }
como_esta() {
  mirar_servidor "$tmp/hechos" mirar "$ensayo"
  modo=instalar
  [ -z "$(valor_de instalado)" ] || modo=actualizar
  cerrada=$(valor_de cerrada)
}

main() {
  [ "$#" -le 1 ] || { echo "Uso: bash instalar.sh SERVIDOR   (o: bash instalar.sh ensayo)" >&2; exit 2; }
  local objetivo=${1:-}
  if [ "$objetivo" = ensayo ]; then ensayo=1 objetivo=""; fi
  case "$objetivo" in -*) echo "Uso: bash instalar.sh SERVIDOR   (o: bash instalar.sh ensayo)" >&2; exit 2 ;; esac

  paso "Tu ordenador tiene lo necesario"
  local falta="" h
  for h in ssh mktemp awk sed grep tr tee; do command -v "$h" > /dev/null || falta="$falta $h"; done
  command -v curl > /dev/null || command -v wget > /dev/null || falta="$falta curl"
  [ -z "$falta" ] || parar "en este ordenador falta:$falta" "Usa un ordenador con Ubuntu o un Mac, que ya lo traen, o pide ayuda."
  tmp=$(mktemp -d /tmp/oc-instalar.XXXXXX) || { tmp=""; parar "no queda sitio en este ordenador" "Libera espacio en el disco y repite la orden."; }
  # One connection per user, so a key with a passphrase asks once. A new server's key is recorded; a changed one stops.
  ssh_opciones=(-o ControlMaster=auto -o "ControlPath=$tmp/%C" -o ControlPersist=900 -o StrictHostKeyChecking=accept-new
    -o ConnectTimeout=15 -o ServerAliveInterval=15 -o LogLevel=ERROR -o PreferredAuthentications=publickey)
  bien "tu ordenador puede hacerlo; no se instala nada en él"
  if [ "$ensayo" = 1 ]; then printf '  ENSAYO: solo se comprueba; no se cambiará nada en el servidor.\n'; fi

  paso "Entrar en el servidor"
  if [ -z "$objetivo" ]; then
    preguntar objetivo "Dirección del servidor" 0 v_direccion "Es la que te dio el proveedor, sin https://."
  fi
  v_direccion "$objetivo" || parar "«${objetivo}» no parece la dirección de un servidor" "Escríbela como te la dio el proveedor, sin https:// ni barras."
  case "$objetivo" in *@*) usuario=${objetivo%@*}; direccion=${objetivo#*@} ;; *) direccion=$objetivo ;; esac
  preparar_agente
  printf '  Si ahora sale en inglés «Enter passphrase for key», tu ordenador te pide la frase de tu llave (el archivo que te\n'
  printf '  deja entrar en el servidor). Es la que pusiste al crearla. Al escribirla no se ve nada, es normal. Tienes 2 minutos.\n'
  if probar_entrada "${usuario:-root}"; then
    login=${usuario:-root}
  elif [ "$usuario" != operador ] && probar_entrada operador; then
    login=operador
    case "$usuario" in
      "") ;;
      root) printf '  Con «root» ya no se entra: esta orden lo cierra al instalar. Entro con «operador».\n' ;;
      *) printf '  Con «%s» no se entra. Entro con «operador», el usuario que administra el servidor.\n' "$usuario" ;;
    esac
  else
    parar "el servidor no reconoce la llave de este ordenador" \
      "Usa el mismo ordenador y el mismo usuario con los que creaste la llave. Si el servidor es nuevo, añade tu llave pública en el panel del proveedor. Cómo se hace: $guia#paso-2-comprueba-tu-llave-ssh"
  fi
  bien "he entrado en tu servidor"

  local r=0
  if [ "$login" != root ]; then
    conectar 'sudo -n true' < /dev/null > /dev/null 2>&1 || r=$?
    corte_si "$r"
    if [ "$r" != 0 ]; then
      sudo_clave=1
      pedir_clave_sudo
    fi
  fi

  # Before the version, the disk or anything else that could stop the run: a closed application is opened first.
  paso "Cómo está el servidor"
  como_esta
  if [ -n "$cerrada" ] && [ "$ensayo" = 1 ]; then
    printf '  ATENCIÓN: %s. Esto es un ensayo y no lo arregla: lanza la orden sin «ensayo».\n' "$(nadie)"
  elif [ "$ensayo" = 0 ] && [ -n "$cerrada$(valor_de pendiente)" ]; then
    if [ -n "$cerrada" ]; then printf '  ATENCIÓN: %s. Intento abrir la aplicación antes de nada...\n' "$(nadie)"
    else printf '  La última actualización se cortó cuando ya estaba abierta. Termino lo que faltaba...\n'; fi
    subir
    remoto recuperar
    como_esta
    if [ "$cerrada" = quizas ]; then
      queda="No sé si se puede reservar: $(valor_de fallo)."
      printf '  No sé si ha quedado abierta: %s. Miro si una versión más nueva lo arregla.\n' "$(valor_de fallo)"
    elif [ -n "$cerrada" ]; then
      queda="No se puede reservar: $(valor_de fallo)."
      printf '  Sigue cerrada: %s. Miro si una versión más nueva lo arregla.\n' "$(valor_de fallo)"
    else
      queda="La aplicación está abierta y se puede reservar."
      bien "la aplicación está abierta y se puede reservar"
    fi
  fi
  local so version app="" book=""
  so=$(valor_de so) version=$(valor_de version) app=$(valor_de app) book=$(valor_de book)
  if [ "$so" != "ubuntu 24.04" ]; then
    local arreglo="Si alguien ha llegado a abrir OpenCovers en este servidor o ha recuperado aquí una copia de seguridad, o no lo sabes, no lo reinstales: pide ayuda. Si seguro que no, reinstálalo con Ubuntu 24.04 desde el panel de tu proveedor."
    [ "$modo" = instalar ] || arreglo="NO lo reinstales: tiene tus datos. Pide ayuda."
    parar "el servidor no es Ubuntu 24.04 (es: ${so:-desconocido})" "$arreglo"
  fi
  [ "$(valor_de ram)" -ge 3500000 ] || parar "el servidor tiene poca memoria" "Hacen falta 4 GB o más: cambia a un plan mayor en el panel de tu proveedor."
  [ "$(valor_de disco)" -ge 8000000 ] || parar "quedan menos de 8 GB libres en el disco del servidor" "Pon un disco más grande desde el panel de tu proveedor, o pide ayuda, y repite la orden."
  local estorbo
  estorbo=$(valor_de estorbo)
  [ -z "$estorbo" ] || parar "${estorbo%%|*}" "${estorbo#*|}"
  [ -z "$(valor_de operador)" ] || [ "$login" = operador ] || entrada_nueva operador \
    || parar "en el servidor ya hay un usuario «operador», y no entra con la llave de este ordenador" "Lanza la orden desde el ordenador con el que empezaste a instalar. Si no puedes, pide ayuda para añadir la llave de este ordenador al usuario operador."
  [ -z "$(valor_de ultimo)" ] || printf '  La última vez: %s.\n' "$(valor_de ultimo)"
  bien "el servidor sirve: sistema, memoria y disco"
  if [ -n "$(valor_de ilegible)" ]; then bien "esta orden no llegó a terminar la instalación: la retomo"
  elif [ -n "$(valor_de leida)" ]; then bien "la aplicación todavía no tiene cuentas ni restaurantes: se instala"
  elif [ "$modo" = instalar ]; then bien "se instala OpenCovers en él"
  else bien "OpenCovers ya está instalado: se actualiza"; fi
  copias_hora principio

  paso "Qué versión se va a poner"
  local sha ref numero="" nombre puesta codigo no_se="no puedo saber cuál es la última versión publicada de OpenCovers"
  if [ -n "$rama" ]; then
    ref=refs/heads/$rama nombre="la rama $rama"
    printf '  AVISO: vas a usar la rama %s, no la versión publicada.\n' "$rama"
  else
    codigo=$(pedir "$api/releases?per_page=100" application/vnd.github+json)
    [ "$codigo" = 200 ] || sin_github "$codigo" "$no_se"
    entera '[' || sin_github cortada "$no_se"
    numero=$(ultima_publicada < "$tmp/respuesta")
    [ -n "$numero" ] || parar "todavía no hay ninguna versión publicada de OpenCovers" "No es cosa tuya: hay que esperar a que se publique una, y entonces volver a lanzar la misma orden."
    ref=refs/tags/v$numero nombre="la versión $numero"
    printf '  La última versión publicada de OpenCovers es la %s.\n' "$numero"
  fi
  codigo=$(pedir "$api/commits/${ref#refs/}" application/vnd.github.sha)
  [ "$codigo" = 200 ] || sin_github "$codigo" "$no_se"
  sha=$(cat "$tmp/respuesta")
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || sin_github cortada "$no_se"
  puesta=$(valor_de publicada)
  if [ "$modo" = actualizar ] && [ "$version" != "$sha" ] && [ -n "$puesta" ] && [ -n "$numero" ] && anterior "$numero" "$puesta"; then
    [ -z "$cerrada" ] || parar "el servidor tiene la versión $puesta, más nueva que la última publicada ($numero), y $(valor_de fallo)" "No la cambio por una más antigua. Pide ayuda."
    parar "el servidor tiene la versión $puesta, más nueva que la última publicada ($numero). No la cambio por una más antigua" "Ahora no hay nada que actualizar. Cuando se publique una posterior a la $puesta, esta misma orden la pondrá."
  fi
  if [ "$modo" = actualizar ] && [ "$version" = "$sha" ]; then
    [ -z "$cerrada" ] || [ "$ensayo" = 0 ] || parar "$(nadie | tr '[:upper:]' '[:lower:]'): $(valor_de fallo)" "Lanza la misma orden sin la palabra «ensayo»: es lo que lo arregla."
    [ -z "$cerrada" ] || parar "el servidor ya tiene la última versión, pero $(valor_de fallo)" "Pide ayuda. Si es cosa de la versión, esta misma orden pondrá la arreglada cuando salga."
    terminado=1
    printf '\nNada que hacer: ya tienes la última versión%s y se puede reservar.\n' "${numero:+, la $numero,}"
    [ -n "$aviso$(valor_de copias)" ] || aviso="en el servidor no hay ninguna clave tuya que sirva para cerrar las copias de seguridad. $(poner_clave)"
    avisar
    return 0
  fi
  if [ -z "$(valor_de copias)" ]; then aviso=""; fi
  if [ -n "$aviso" ]; then
    aviso=""
    parar "los datos de antes de la última actualización siguen guardados en el servidor, porque no he podido hacer una copia de seguridad buena de ellos" "No actualizo encima. Pide ayuda antes de volver a intentarlo."
  fi
  # A version from before this script lacks what it needs on the server, and would fail half way through.
  codigo=$(pedir "$api/contents/scripts/instalar.sh?ref=$sha" application/vnd.github+json)
  [ "$codigo" != 404 ] || parar "${numero:+la última versión publicada, la $numero,}${rama:+la rama $rama} es anterior a esta orden y no trae lo que necesita en el servidor" "No es cosa tuya: hay que esperar a que se publique la siguiente, y entonces volver a lanzar la misma orden."
  [ "$codigo" = 200 ] || sin_github "$codigo" "$no_se"
  local runs total resultados
  codigo=$(pedir "$api/commits/$sha/check-runs?check_name=test" application/vnd.github+json)
  [ "$codigo" = 200 ] || sin_github "$codigo" "no puedo saber si $nombre ha pasado sus pruebas"
  runs=$(tr -d '[:space:]' < "$tmp/respuesta")
  total=$(printf '%s' "$runs" | grep -oE '"total_count":[0-9]+' | head -n 1 | cut -d: -f2 || true)
  resultados=$(printf '%s' "$runs" | grep -oE '"conclusion":("[a-z_]+"|null)' | sort -u | tr '\n' ' ' || true)
  entera '{' && [ -n "$total" ] || sin_github cortada "no puedo saber si $nombre ha pasado sus pruebas"
  [ "$total" != 0 ] || parar "$nombre no tiene ninguna ejecución de sus pruebas en GitHub" "Si se acaba de publicar, espera 15 minutos y vuelve a lanzar la misma orden. Si se repite, no es cosa tuya: hay que esperar a que se publique la siguiente."
  case "$resultados" in
    '"conclusion":"success" ') [ "${total:-0}" -ge 1 ] || parar "$nombre todavía no se ha probado" "Espera 15 minutos y vuelve a lanzar la misma orden." ;;
    '' | *null*) parar "las pruebas de $nombre todavía no han terminado" "Espera 15 minutos y vuelve a lanzar la misma orden." ;;
    *) parar "$nombre no pasa sus pruebas" "No es cosa tuya: hay que esperar a que la arreglen. Repite la orden mañana." ;;
  esac
  bien "$nombre ha pasado sus pruebas: es la que se va a poner"

  paso "Las direcciones de internet llevan al servidor"
  if [ -z "$app" ]; then
    preguntar app "Dirección donde entrará tu personal (como app.example.com)" 0 v_dominio "Va en minúsculas, sin https:// ni barras."
    preguntar book "Dirección donde reservarán tus clientes (como book.example.com)" 0 v_dominio "Va en minúsculas, sin https:// ni barras."
  fi
  [ "$app" != "$book" ] || parar "las dos direcciones son la misma" "Hacen falta dos distintas, por ejemplo app. y book. delante de tu dominio."
  mirar_servidor "$tmp/salida" dns "$modo" "'$(direccion_vista)'" "'$app'" ${book:+"'$book'"}
  local dudosa
  dudosa=$(sed -n 's/^dudosa=//p' "$tmp/salida")
  if [ -z "$dudosa" ]; then bien "las direcciones llevan a tu servidor"
  else
    printf '  AVISO  no puedo comprobar que las direcciones lleven a tu servidor desde internet. Ahora llevan a: %s\n' "$dudosa"
    printf '         Mira en el panel de tu proveedor la dirección pública de tu servidor («IP pública»). Si no es esa, sal y\n'
    printf '         corrígela en la web donde llevas el dominio, apartado «DNS».\n'
  fi

  paso "Las claves"
  local bloqueo="" resend="" remitente="" copia="" otra=""
  if [ "$modo" = instalar ] || [ -z "$(valor_de copias)" ]; then printf '  Al pegar o escribir una clave no se ve nada: es normal. Pulsa Intro después.\n'; fi
  if [ "$modo" = instalar ] && { [ "$sudo_clave" = 0 ] || [ "$login" != operador ]; }; then
    printf '\n  1) La contraseña de «operador», el usuario que administrará el servidor. Invéntala en tu gestor de contraseñas\n'
    printf '     (12 letras o más) y guárdala allí: te la pediré cada vez que actualices.\n'
    local intentos=0
    while :; do
      preguntar clave_op "Contraseña nueva de operador" 1 v_clave_nueva "Tiene que tener 12 letras o más."
      preguntar otra "Escríbela otra vez" 1 v_clave "Tiene que ser la misma."
      [ "$clave_op" != "$otra" ] || break
      intentos=$((intentos + 1))
      [ "$intentos" -lt 3 ] || parar "las dos contraseñas no coinciden" "Cópiala de tu gestor de contraseñas y vuelve a lanzar la misma orden."
      printf '  No coinciden.\n'
    done
  fi
  if [ -z "$(valor_de env)" ]; then
    printf '\n  2) La clave de los datos borrados. Si un cliente pide que borres sus datos, la ley obliga a guardarlos un tiempo\n'
    printf '     bajo llave, y esta clave los cierra. Tiene dos partes: pega la PÚBLICA, que empieza por MCow. La otra es solo tuya.\n'
    printf '     Cómo se crea: %s#paso-6-el-par-de-claves-de-bloqueo\n' "$guia"
    preguntar bloqueo "Clave pública de datos borrados (MCow...)" 1 v_bloqueo "Son 60 letras y números que empiezan por MCowBQYDK2VuAyEA."
    printf '\n  3) La clave de Resend, el servicio que envía a tus clientes el correo que confirma su reserva. Si pulsas Intro sin\n'
    printf '     poner nada, se podrá reservar igual, pero ningún cliente recibirá correos. Se puede añadir más adelante.\n'
    printf '     Cómo se consigue: %s#paso-7-resend-para-el-correo\n' "$guia"
    preguntar resend "Clave de Resend (re_...), o Intro para no enviar correos" 1 v_resend "Empieza por re_."
    if [ -n "$resend" ]; then
      printf '     Los correos llegarán a tus clientes con el nombre y la dirección que pongas ahora. La dirección tiene que ser\n'
      printf '     del dominio que diste de alta en Resend. Ejemplo: Reservas <reservas@example.com>\n'
      preguntar remitente "Nombre y dirección de los correos" 0 v_remitente 'Tiene que llevar una dirección con @, y no puede llevar ninguno de estos signos: " $ \ `.'
    fi
  fi
  if [ -z "$(valor_de copias)" ]; then
    if [ "$modo" = actualizar ]; then
      printf '\n  En el servidor no hay ninguna clave tuya que sirva para cerrar las copias de seguridad: falta, está vacía o no es\n'
      printf '  correcta. Antes de actualizar se hace una copia, y sin esa clave nadie podría abrirla. Por eso te la pido.\n'
      falta_algo="en el servidor no hay ninguna clave tuya que sirva para cerrar las copias de seguridad, y " si_no=" $(poner_clave)"
      [ -n "$queda" ] || queda="La aplicación sigue abierta y se puede reservar. Esta orden no ha cambiado nada."
    fi
    printf '\n  4) La clave de las copias de seguridad, que se guardan cerradas con ella. Tiene dos partes: pega la PÚBLICA, que\n'
    printf '     empieza por age1. La otra (AGE-SECRET-KEY...) es la única que las abre: guárdala en tu gestor y no la pegues aquí.\n'
    printf '     Cómo se crea: %s#paso-5-el-par-de-claves-de-las-copias\n' "$guia"
    preguntar copia "Clave pública de copias (age1...)" 1 v_copia "Son 62 letras y números que empiezan por age1."
    falta_algo="" si_no=""
  fi
  bien "tengo todas las claves"

  paso "Tu sí"
  printf '\n  En el servidor %s:\n' "$direccion"
  if [ "$modo" = instalar ]; then
    printf '  - Se pone al día el servidor y se crea «operador», el usuario que lo administra.\n'
    printf '  - Ya no se podrá entrar con root ni con contraseña. Tú entrarás con operador y tu llave.\n'
    case "$login" in root | operador) ;; *) printf '    El usuario «%s» no cambia: con su llave se seguirá entrando.\n' "$login" ;; esac
    printf '  - Se cierran todas las puertas del servidor menos la de administrarlo y las de la web.\n'
    printf '  - Se instala OpenCovers %s en %s y %s.\n' "${numero:-(rama $rama)}" "$app" "$book"
    printf '  Si algo falla: te lo digo, con lo que hay que hacer.\n'
  else
    local de="la versión que tiene"
    [ -z "$version" ] || de="una versión sin publicar"
    [ -z "$puesta" ] || de="la versión $puesta"
    printf '  - Se pasa de %s a %s.\n' "$de" "${numero:+la $numero}${rama:+la rama $rama}"
    printf '  - Se prepara la versión nueva (unos 10 minutos)%s.\n' "$([ -n "$cerrada" ] || printf ', y mientras se puede reservar')"
    printf '  - Después, durante uno o dos minutos, nadie puede reservar ni usar la aplicación. En ese rato se hace una copia de\n'
    printf '    seguridad, se comprueba y se prueba la versión nueva, también con una reserva inventada en una copia aparte.\n'
    printf '    Con el servidor muy cargado puede tardar bastante más.\n'
    printf '  Si algo falla: se queda la versión de antes, con todos sus datos.\n'
  fi
  local si=""
  printf '\n  Escribe  sí  (entero) para empezar; otra cosa para salir: '
  IFS= read -r si || si=""
  si=${si%$'\r'}
  case "$si" in
    si | Si | SI | sí | Sí | SÍ) ;;
    *) terminado=1; printf '\nNo has escrito sí, así que no sigo.\n'; return 1 ;;
  esac

  if [ "$ensayo" = 1 ]; then
    if [ "$modo" = instalar ]; then
      for h in "Preparar el servidor" "Cerrar la entrada con root" "Escribir la configuración" \
        "Construir y arrancar la aplicación" "Comprobar que todo responde"; do
        paso "$h"; printf '  ENSAYO: aquí se haría; no se ha tocado nada.\n'
      done
    else
      for h in "Construir la versión nueva" "Copiar los datos, probar la versión nueva y abrirla"; do
        paso "$h"; printf '  ENSAYO: aquí se haría; no se ha tocado nada.\n'
      done
    fi
    terminado=1
    printf '\nEnsayo completo: las comprobaciones están bien y el servidor sigue como estaba.\n'
    return 0
  fi

  subir
  if [ "$modo" = instalar ]; then
    paso "Preparar el servidor"
    entrada="${clave_op:-$clave}"$'\n'
    remoto preparar "$sha" "$ref" "$repo"

    paso "Cerrar la entrada con root"
    if [ "$login" != operador ]; then
      entrada_nueva operador || parar "el usuario nuevo, operador, todavía no puede entrar con tu llave" "La entrada con contraseña ya está cerrada. La de «${login}» con tu llave, no. Vuelve a lanzar la misma orden. Si se repite, pide ayuda."
      conectar "rm -rf '$rdir'" < /dev/null > /dev/null 2>&1 || true
      rdir="" login=operador sudo_clave=0 clave=$clave_op
      if ! conectar 'sudo -n true' < /dev/null > /dev/null 2>&1; then sudo_clave=1; fi
      subir
    fi
    remoto cerrar_root

    paso "Escribir la configuración"
    entrada=$(printf '%s\n' "$app" "$book" "$bloqueo" "$resend" "$remitente" "$copia")$'\n'
    remoto config

    paso "Construir y arrancar la aplicación"
    remoto arrancar

    paso "Comprobar que todo responde"
    printf '  El certificado de seguridad de la web puede tardar unos minutos...\n'
    remoto comprobar_instalacion "$app" "$book"
    bien "la aplicación responde en sus dos direcciones"

    terminado=1
    printf '\nHECHO. OpenCovers está instalado y funciona.\n'
    printf 'Ahora, en este orden:\n'
    printf '  1. Abre la dirección de tu personal en el navegador y crea tu cuenta YA: la primera cuenta es la del dueño.\n'
    printf '  2. Guarda en tu gestor de contraseñas la contraseña de operador y la de tu cuenta.\n'
    printf '  3. Guarda también la configuración del servidor: sin ella, una copia de seguridad no sirve del todo.\n'
    printf '     Cómo se hace: %s#paso-15-guardar-la-configuración\n' "$guia"
  else
    paso "Construir la versión nueva"
    entrada="$copia"$'\n'
    remoto construir "$sha" "$ref" "$repo"

    paso "Copiar los datos, probar la versión nueva y abrirla"
    remoto actualizar "$sha" "$app" "$book"
    bien "la aplicación responde y se puede reservar"

    terminado=1
    printf '\nHECHO. OpenCovers está actualizado y se puede reservar.\n'
    avisar
  fi
  if [ -n "$(valor_de reinicio)" ]; then printf 'El servidor se reiniciará solo de madrugada para acabar de ponerse al día. La aplicación vuelve sola.\n'; fi
}

# pedir URL ACCEPT: asks GitHub without an account. The body goes to $tmp/respuesta, and it prints the code: 000 when
# nothing answers, and `cortada` when a 200 did not arrive whole. With curl or with wget: a new Ubuntu may have only the
# second. Both fail on an answer that is cut, or that stops half way for 30 seconds, after they have read its code.
pedir() {
  local codigo r=0
  if command -v curl > /dev/null; then
    codigo=$(curl -s --max-time 30 -o "$tmp/respuesta" -w '%{http_code}' -H "Accept: $2" "$1" 2> /dev/null) || r=$?
  else
    codigo=$(wget -S -O "$tmp/respuesta" --timeout=30 --tries=1 --header="Accept: $2" "$1" 2>&1 \
      | awk '$1 ~ /^HTTP\// { c = $2 } END { print c ? c : "000" }') || r=$?
  fi
  [ "$r" = 0 ] || [ "$codigo" != 200 ] || codigo=cortada
  printf '%s' "$codigo"
}
# entera OPEN: the body of the last answer is a whole JSON list (`[`) or object (`{`): it starts with OPEN and closes,
# outside its strings, every bracket it opens. An answer with no length that ends early looks whole to curl and wget.
entera() {
  awk -v abre="$1" 'NR == 1 && index($0, abre) != 1 { exit 1 }
    { gsub(/\\./, ""); gsub(/"[^"]*"/, ""); a += gsub(/[[{]/, ""); c += gsub(/[]}]/, "") }
    END { exit !(a && a == c) }' "$tmp/respuesta"
}
# sin_github CODE WHAT: stops, saying why GitHub did not give it.
sin_github() {
  case "$1" in
    000) parar "$2: GitHub no contesta" "Comprueba que tienes internet. Si lo tienes, espera unos minutos y vuelve a lanzar la misma orden." ;;
    cortada) parar "$2: la respuesta de GitHub no ha llegado bien" "Vuelve a lanzar la misma orden. Si se repite, pide ayuda." ;;
    403 | 429) parar "$2: GitHub no admite más consultas desde tu conexión a internet por ahora" "Espera una hora y vuelve a lanzar la misma orden. Sin una cuenta de GitHub hay un tope por hora, que compartes con quien use tu misma conexión." ;;
    *) parar "$2: GitHub ha contestado con un error ($1)" "Espera unos minutos y vuelve a lanzar la misma orden. Si se repite, pide ayuda." ;;
  esac
}
# stdin: the releases as GitHub lists them. The highest number of one that is published: not a draft, and tagged vX.Y.Z,
# which leaves out trials (v1.0.0-rc.1) and the MCP server (mcp-v1.0.0). Every release of this project is marked as
# "pre-release" while it is pre-alpha, so that mark says nothing here.
ultima_publicada() {
  { grep -oE '"(tag_name|draft)": *("[^"]*"|true|false)' || true; } \
    | awk '/^"tag_name"/ { split($0, p, "\""); t = p[4]; next } t ~ /^v[0-9]+\.[0-9]+\.[0-9]+$/ && /false$/ { print substr(t, 2) } { t = "" }' \
    | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1
}

trap limpiar EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
main "$@"
