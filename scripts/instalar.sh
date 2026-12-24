#!/usr/bin/env bash
# Installs an instance on a new Ubuntu 24.04 server, or updates it, with one command (docs/instalar.md, ADR-0059).
#
#   bash instalar.sh SERVIDOR     the server's address, or user@address
#   bash instalar.sh ensayo       every check and question, changing nothing on the server
#
# It runs on Ubuntu or macOS (bash 3.2) with ssh and curl or wget, and installs nothing there. The steps on the server
# are the project's own scripts, from the version being installed. Keys are read without echo and travel on standard
# input only, never as an argument. The messages are in Spanish, like the other scripts of whoever installs.
#
# For a fork or a rehearsal of a branch: OPENCOVERS_REPO, OPENCOVERS_RAMA, OPENCOVERS_API.
set -Eeuo pipefail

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
estado=$etc/instalar.estado
instalando=$etc/instalando
instalado=$etc/instalado
copias=$R/var/backups/opencovers
llaves=$etc/backup-recipients.txt
previa=opencovers_previous

say() { printf '%s\n' "$*" 2>/dev/null || true; }
# A failure that points at the log also shows the errors in it: whoever helps needs them, and they are on the server.
# Notices and container progress are left out, so that nothing harmless reads as the cause.
DETALLE="" desde=0
detalle() {
  local util
  # Only this run's lines: the log keeps the earlier ones, and their errors are not the cause.
  util=$(tail -n "+$((desde + 1))" "$log" 2> /dev/null | grep -vE '^(NOTICE:| *(Container|Image|Volume|Network) |#[0-9]+ (DONE|CACHED)|$)' || true)
  { grep -iE 'error|unhealthy|fatal' <<< "$util" || printf '%s\n' "$util"; } | tail -n 4 | cut -c 1-160 | sed 's/^/    | /'
}
motivo() {
  case "$2" in
    *opencovers-instalar.log*)
      say "  Del registro del servidor, para quien te ayude:"
      say "${DETALLE:-$(detalle)}" ;;
  esac
  say "@MOTIVO|$1|$2"
  exit 1
}
hecho() { say "@HECHO|$1"; }
quiet() { "$@" >> "$log" 2>&1 < /dev/null; }
# How an update that failed ended. The connection may be gone when it does, so the next run says it.
ultimo=$etc/ultimo-intento
recordar() { printf '%s\n' "$1" > "$ultimo"; motivo "$1" "$2"; }
ver_log="El detalle está en el servidor, en /var/log/opencovers-instalar.log. Vuelve a lanzar la misma orden; si se repite, pide ayuda."
oc() { docker compose -f "$app_dir/compose.prod.yaml" --env-file "$app_dir/.env.prod" "$@"; }
valor() { sed -n "s/^$1=//p" "$2" 2> /dev/null | head -n 1; }
git_app() { git -C "$app_dir" "$@"; }
borrar() {
  rm -rf -- "$1" || true
  [ ! -e "$1" ] || motivo "No he podido borrar $1" "Pide ayuda: borrarlo a mano y volver a lanzar la orden."
}
solo_uno() {
  mkdir -p "$etc" "$R/var/log" "$R/run"
  touch "$log" && chmod 600 "$log"
  exec 9> "$R/run/opencovers-instalar.lock"
  flock -n 9 || motivo "Ya hay otra instalación en marcha en el servidor" "Espera 15 minutos y vuelve a lanzar la orden."
  desde=$(($(wc -l < "$log")))
}

sql() { oc exec -T db psql -U opencovers -d "$1" -v ON_ERROR_STOP=1 -qAt -c "$2" < /dev/null; }
existe_base() { [ "$(sql postgres "SELECT 1 FROM pg_database WHERE datname = '$1'")" = 1 ]; }
borrar_base() {
  sql postgres "DROP DATABASE IF EXISTS \"$1\" WITH (FORCE)" >> "$log" 2>&1 || true
  if existe_base "$1"; then motivo "No he podido borrar la copia de trabajo de la base de datos ($1)" "$ver_log"; fi
}
# A database with a session open cannot be renamed, and the hourly backup may hold one.
renombrar_base() {
  sql postgres "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$1'" >> "$log" 2>&1 || true
  sql postgres "ALTER DATABASE \"$1\" RENAME TO \"$2\"" >> "$log" 2>&1
}
migraciones() { sql "$1" "SELECT count(*) FROM drizzle.__drizzle_migrations" 2>> "$log"; }
ultimo_evento() { sql "$1" "SELECT coalesce(max(id), 0) FROM events" 2>> "$log"; }

# 0 when everything answers. Otherwise FALLO says what did not.
FALLO=""
salud() {
  local app=$1 book=$2 n=$3 i code
  local probe="fetch('http://localhost:3000/health/ready').then(r => r.json()).then(j => process.exit(j.ok === true ? 0 : 1)).catch(() => process.exit(1))"
  for ((i = 1; i <= n; i++)); do
    FALLO=""
    if ! oc exec -T api node -e "$probe" < /dev/null > /dev/null 2>&1; then
      FALLO="la aplicación no está lista dentro del servidor"
    elif ! curl -fsS --max-time 10 "https://$app/health" 2> /dev/null | grep -q '"ok":true'; then
      FALLO="https://$app no responde desde fuera (certificado o dominio)"
    elif ! curl -fsS --max-time 10 -o /dev/null "https://$app/" 2> /dev/null; then
      FALLO="la pantalla del personal en https://$app no responde"
    elif [ -n "$book" ]; then
      code=$(curl -s --max-time 10 -o /dev/null -w '%{http_code}' "https://$book/favicon.ico" 2> /dev/null || true)
      [ "$code" = 204 ] || FALLO="la página de reservas en https://$book no responde"
    fi
    [ -n "$FALLO" ] || return 0
    [ "$i" = "$n" ] || sleep "${OC_ESPERA:-5}"
  done
  return 1
}

# Read only.
mirar() {
  local v p
  ID="" VERSION_ID=""
  [ ! -f "$R/etc/os-release" ] || . "$R/etc/os-release"
  say "so=$ID $VERSION_ID"
  say "ram=$(awk '/^MemTotal/ { print $2 }' "$R/proc/meminfo")"
  say "disco=$(df -Pk "$R/" | awk 'NR == 2 { print $4 }')"
  if [ -e "$R/run/opencovers-instalar.lock" ] && ! flock -n "$R/run/opencovers-instalar.lock" true; then
    motivo "Ya hay otra instalación en marcha en el servidor" "Espera 15 minutos y vuelve a lanzar la orden."
  fi
  [ ! -f "$ultimo" ] || say "ultimo=$(head -n 1 "$ultimo")"
  [ ! -f "$instalando" ] || say "instalando=1"
  if [ -f "$app_dir/.env.prod" ]; then
    say "env=1"
    say "app=$(valor SITE_ADDRESS "$app_dir/.env.prod")"
    say "book=$(valor WIDGET_ADDRESS "$app_dir/.env.prod")"
  fi
  if command -v docker > /dev/null 2>&1; then
    v=$(docker volume ls -q 2> /dev/null) || motivo "Docker está instalado pero no responde" "Reinicia el servidor desde su panel y vuelve a lanzar la orden."
    if grep -qx 'opencovers_pgdata' <<< "$v"; then say "datos=1"; fi
  fi
  [ ! -d "$app_dir/.git" ] || say "version=$(git_app rev-parse HEAD 2> /dev/null || true)"
  [ ! -f "$llaves" ] || say "copias=1"
  [ ! -f "$etc/backup.env" ] || say "fuera=1"
  if [ -f "$estado" ]; then say "pendiente=1"; fi
  [ ! -f "$R/var/run/reboot-required" ] || say "reinicio=1"
  p=$(ss -tlnpH 2> /dev/null | awk '$4 ~ /:(80|443)$/ && !/docker-proxy/ { print $4 }' | head -n 1 || true)
  [ -z "$p" ] || say "puerto_ocupado=1"
}

# The server must hold the address each name points to, and no IPv6 one (docs/instalar.md).
dns() {
  local ip=$1 d v4 v6 a mias
  shift
  mias=" $(hostname -I) $ip "
  for d in "$@"; do
    v4=$(getent ahostsv4 "$d" | awk '{ print $1 }' | sort -u || true)
    [ -n "$v4" ] || motivo "El nombre $d no existe todavía" "Crea en tu DNS un registro A para $d con la dirección del servidor, espera unos minutos y repite."
    for a in $v4; do
      case "$mias" in
        *" $a "*) ;;
        *) motivo "El nombre $d apunta a otro sitio, no a este servidor" "Pon en su registro A la dirección del servidor (en Cloudflare, «Solo DNS»), espera unos minutos y repite." ;;
      esac
    done
    v6=$(getent ahostsv6 "$d" | awk '$1 !~ /^::ffff:/ { print $1 }' || true)
    [ -z "$v6" ] || motivo "El nombre $d tiene un registro AAAA" "Borra el registro AAAA de $d en tu DNS, espera unos minutos y repite."
  done
}

traer() {
  local sha=$1 rama=$2
  [ -z "$(git_app status --porcelain)" ] || motivo "Hay ficheros cambiados a mano en /srv/opencovers" "No los borro. Pide ayuda."
  quiet git_app fetch --tags origin "+refs/heads/$rama:refs/remotes/origin/$rama" \
    || motivo "El servidor no puede descargar OpenCovers" "Comprueba que el servidor tiene internet y repite. $ver_log"
  git_app merge-base --is-ancestor "$sha" "origin/$rama" 2> /dev/null \
    || motivo "La versión elegida no está en $rama" "Vuelve a lanzar la orden."
}

# stdin: the password of operador.
preparar() {
  local sha=$1 rama=$2 repo=$3 clave=""
  local apt="apt-get -yq -o DPkg::Lock::Timeout=600 -o Dpkg::Options::=--force-confold"
  solo_uno
  IFS= read -r clave || true
  [ -n "$clave" ] || motivo "No ha llegado la contraseña de operador" "Vuelve a lanzar la orden."
  touch "$instalando"
  export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a
  say "  Instalando lo básico..."
  quiet dpkg --force-confold --configure -a || true
  quiet $apt update && quiet $apt install git curl ca-certificates \
    || motivo "Ubuntu no ha podido instalar git y curl" "Comprueba que el servidor tiene internet y repite. $ver_log"
  if [ ! -d "$app_dir/.git" ]; then
    mkdir -p "$R/srv"
    quiet git clone "$repo" "$app_dir" || motivo "El servidor no puede descargar OpenCovers" "Comprueba que el servidor tiene internet y repite. $ver_log"
  fi
  traer "$sha" "$rama"
  quiet git_app checkout --detach "$sha" || motivo "No he podido poner la versión elegida" "$ver_log"
  hecho "OpenCovers descargado en /srv/opencovers"
  say "  Preparando Ubuntu (varios minutos)..."
  printf '%s\n' "$clave" | bash "$app_dir/scripts/server-setup.sh" >> "$log" 2>&1 \
    || motivo "La preparación de Ubuntu ha fallado: $(grep -E '^(ERROR| +MAL)' "$log" | tail -n 1 | tr '|' ' ')" "$ver_log"
  command -v age-keygen > /dev/null && docker compose version > /dev/null 2>&1 \
    || motivo "Faltan herramientas en el servidor (Docker o age)" "$ver_log"
  hecho "Ubuntu actualizado, usuario operador, cortafuegos, Docker"
}

cerrar_root() {
  solo_uno
  say "  Cerrando la entrada como root y repasando..."
  bash "$app_dir/scripts/server-setup.sh" >> "$log" 2>&1 < /dev/null \
    || motivo "El repaso del servidor ha encontrado algo mal: $(grep -E '^(ERROR| +MAL)' "$log" | tail -n 1 | tr '|' ' ')" "$ver_log"
  hecho "Entrada como root cerrada; solo se entra como operador y con llave"
}

# stdin: staff host, booking host, blocking key, Resend key, sender, backup key. Empty lines when .env.prod exists.
config() {
  local app="" book="" bloqueo="" resend="" remitente="" copia=""
  solo_uno
  IFS= read -r app || true; IFS= read -r book || true; IFS= read -r bloqueo || true
  IFS= read -r resend || true; IFS= read -r remitente || true; IFS= read -r copia || true
  if [ ! -f "$llaves" ]; then
    [ -n "$copia" ] || motivo "Falta la clave pública de copias" "Vuelve a lanzar la orden."
    printf '%s\n' "$copia" > "$llaves"
    hecho "Clave pública de copias guardada"
  fi
  if [ -f "$app_dir/.env.prod" ]; then
    say "  La configuración ya estaba y no se toca."
    return 0
  fi
  { printf '%s\n' "$app" "$book" "$bloqueo" "$resend"; [ -z "$resend" ] || printf '%s\n' "$remitente"; } \
    | bash "$app_dir/scripts/env-prod-init.sh" -o "$app_dir/.env.prod" >> "$log" 2>&1 \
    || motivo "No se ha podido escribir la configuración: $(grep '^ERROR' "$log" | tail -n 1 | tr '|' ' ')" "Vuelve a lanzar la orden y revisa lo que escribes."
  hecho "Configuración escrita en /srv/opencovers/.env.prod (solo la lee root)"
}

limpiar_nueva() {
  borrar "$nueva"
  quiet docker image rm opencovers-nueva-api opencovers-nueva-web || true
  if docker image ls -q opencovers-nueva-api 2> /dev/null | grep -q .; then
    say "  AVISO: ha quedado en el servidor una imagen de trabajo (opencovers-nueva). No molesta."
  fi
}

# One image at a time: together they need more memory than a small server has.
construir_imagenes() {
  local servicio
  for servicio in api web; do
    quiet "$@" build "$servicio" || return 1
  done
}

arrancar() {
  solo_uno
  say "  Construyendo la aplicación (la primera vez, unos 10 minutos)..."
  construir_imagenes oc || motivo "La aplicación no se ha podido construir" "$ver_log"
  say "  Arrancando..."
  quiet oc up -d --no-build --wait api || motivo "La aplicación no arranca" "$ver_log"
  quiet oc up -d --no-build --wait || motivo "La parte web no arranca" "$ver_log"
  hecho "Aplicación construida y en marcha"
}

comprobar() {
  local app=$1 book=$2 intentos=$3
  salud "$app" "$book" "$intentos" || motivo "No responde: $FALLO" "Espera cinco minutos y vuelve a lanzar la orden. $ver_log"
}

terminar_instalacion() {
  solo_uno
  touch "$instalado"
  borrar "$instalando"
}

# Builds the new version beside the running one. Nothing that runs changes.
construir() {
  local sha=$1 rama=$2 actual
  solo_uno
  traer "$sha" "$rama"
  actual=$(git_app rev-parse HEAD)
  git_app merge-base --is-ancestor "$actual" "$sha" 2> /dev/null \
    || motivo "El servidor tiene una versión más nueva o distinta que la de $rama" "No actualizo hacia atrás. Pide ayuda."
  borrar "$nueva"
  mkdir -p "$nueva"
  git_app archive "$sha" | tar -x -C "$nueva" || motivo "No he podido preparar la versión nueva" "$ver_log"
  say "  Construyendo la versión nueva; la actual sigue funcionando..."
  if ! construir_imagenes docker compose -p opencovers-nueva -f "$nueva/compose.prod.yaml" --env-file "$app_dir/.env.prod"; then
    limpiar_nueva
    motivo "La versión nueva no se ha podido construir" "La actual sigue igual. $ver_log"
  fi
}

apuntar() { printf 'anterior=%s\ndestino=%s\nmigraciones=%s\nfase=%s\n' "$1" "$2" "$3" "$4" > "$estado"; }

# Back to the version and, if it changed the database, to the copy taken before. Safe to run again.
volver() {
  local app=$1 book=$2 anterior destino antes ahora fallida
  anterior=$(valor anterior "$estado") destino=$(valor destino "$estado") antes=$(valor migraciones "$estado")
  apuntar "$anterior" "$destino" "$antes" volviendo
  say "  Volviendo a la versión de antes..."
  quiet oc stop api || motivo "No he podido parar la aplicación para volver atrás" "Pide ayuda ya. $ver_log"
  if ! existe_base opencovers; then
    existe_base "$previa" || motivo "No encuentro la base de datos ni su copia" "No toques nada y pide ayuda. La copia cifrada está en /var/backups/opencovers."
    renombrar_base "$previa" opencovers || motivo "No he podido devolver la base de datos a su sitio" "Vuelve a lanzar la orden: seguirá desde aquí. $ver_log"
  else
    ahora=$(migraciones opencovers) || motivo "No puedo leer la base de datos para volver atrás" "Pide ayuda. $ver_log"
    if [ "$ahora" != "$antes" ]; then
      existe_base "$previa" || motivo "La versión nueva cambió la base de datos y no está la copia de trabajo" "No toques nada y pide ayuda. La copia cifrada está en /var/backups/opencovers."
      if [ "$(ultimo_evento opencovers)" -gt "$(ultimo_evento "$previa")" ]; then
        quiet oc start api || true
        motivo "No vuelvo atrás solo: hay reservas hechas con la versión nueva y se perderían de vista" "No borro nada. Pide ayuda."
      fi
      fallida=opencovers_fallida_$(date -u +%Y%m%d%H%M%S)
      renombrar_base opencovers "$fallida" && renombrar_base "$previa" opencovers \
        || motivo "No he podido devolver la base de datos a su sitio" "Vuelve a lanzar la orden: seguirá desde aquí. $ver_log"
      hecho "La base de datos del intento fallido se guarda aparte, con el nombre $fallida (tiene datos de clientes: pide que la borren cuando no haga falta)"
    fi
  fi
  quiet git_app checkout --detach "$anterior" && construir_imagenes oc \
    && quiet oc up -d --no-build --wait api && quiet oc up -d --no-build \
    || motivo "No he podido arrancar la versión de antes" "Vuelve a lanzar la orden: seguirá desde aquí. $ver_log"
  salud "$app" "$book" "${OC_INTENTOS:-60}" || motivo "He vuelto a la versión de antes pero $FALLO" "Vuelve a lanzar la orden. Si se repite, pide ayuda."
  borrar_base "$previa"
  borrar "$estado"
}

# stdin: the backup key, when the server has none yet.
actualizar() {
  local sha=$1 rama=$2 app=$3 book=$4 copia="" actual anterior antes recipientes
  local -a extra=()
  solo_uno
  trap '' HUP PIPE INT
  # However this step ends, the next version's folder and the throwaway key do not stay.
  trabajo=""
  trap 'rm -rf "$trabajo" "$nueva"; docker image rm opencovers-nueva-api opencovers-nueva-web > /dev/null 2>&1 || true' EXIT
  IFS= read -r copia || true
  if [ ! -f "$llaves" ]; then
    [ -n "$copia" ] || motivo "Falta la clave pública de copias" "Vuelve a lanzar la orden."
    printf '%s\n' "$copia" > "$llaves"
    hecho "Clave pública de copias guardada"
  fi
  quiet oc up -d --no-build --wait db || motivo "La base de datos no arranca" "$ver_log"

  if [ -f "$estado" ] && [ "$(valor fase "$estado")" = volviendo ]; then
    volver "$app" "$book"
    motivo "Quedaba a medias una vuelta atrás y ya está terminada: sigue la versión de antes" "Vuelve a lanzar la orden para actualizar."
  fi
  actual=$(git_app rev-parse HEAD)
  if [ -f "$estado" ]; then
    anterior=$(valor anterior "$estado") antes=$(valor migraciones "$estado")
  else
    anterior=$actual
    antes=$(migraciones opencovers) || motivo "No puedo leer la base de datos" "La versión actual sigue igual. $ver_log"
  fi
  apuntar "$anterior" "$sha" "$antes" actualizando

  mkdir -p "$copias" && chmod 700 "$copias"
  if [ -f "$etc/backup.env" ]; then set -a; . "$etc/backup.env"; set +a; fi
  trabajo=$(mktemp -d)
  recipientes=$llaves
  if [ "$actual" = "$anterior" ]; then
    # Not checked out yet, so a copy left by a run cut short was never proven: make it again. The dump is also
    # encrypted to a key that lives only for this step, to restore that very file before anything changes.
    borrar_base "$previa"
    age-keygen -o "$trabajo/llave" >> "$log" 2>&1 || motivo "No he podido preparar la prueba de la copia" "$ver_log"
    { cat "$llaves"; age-keygen -y "$trabajo/llave"; } > "$trabajo/destinatarios"
    recipientes=$trabajo/destinatarios extra=(-k "$trabajo/llave")
    say "  Parando la aplicación, haciendo la copia y probando a recuperarla..."
  fi

  if ! UPDATE_ROOT=$app_dir UPDATE_BRANCH=$rama UPDATE_COPY_DB=$previa bash "$nueva/scripts/update.sh" \
    -f "$app_dir/compose.prod.yaml" -e "$app_dir/.env.prod" -r "$recipientes" -d "$copias" ${extra[@]+"${extra[@]}"} "$sha" >> "$log" 2>&1; then
    if [ "$(git_app rev-parse HEAD)" = "$anterior" ]; then
      quiet oc start api || motivo "Falló la copia y la aplicación no vuelve a arrancar" "Pide ayuda ya. $ver_log"
      borrar_base "$previa"
      borrar "$estado"
      recordar "La copia de seguridad o su prueba han fallado" "No se ha cambiado nada: sigue la versión de antes. $ver_log"
    fi
    FALLO="la versión nueva no arranca"
    DETALLE=$(detalle)
  else
    say "  Copia probada y versión nueva en marcha. Comprobando que responde..."
    FALLO=""
    salud "$app" "$book" "${OC_INTENTOS:-60}" || true
  fi
  if [ -n "$FALLO" ]; then
    local fallo=$FALLO
    volver "$app" "$book"
    recordar "La actualización ha fallado ($fallo). He vuelto a la versión de antes y responde" "No tienes que arreglar nada: todo sigue como antes. Antes de repetir, pide que miren /var/log/opencovers-instalar.log."
  fi

  borrar_base "$previa"
  borrar "$estado"
  borrar "$ultimo"
  touch "$instalado"
  limpiar_nueva
  hecho "Actualizado, con copia cifrada de antes en /var/backups/opencovers"
  if [ -n "$(sql postgres "SELECT datname FROM pg_database WHERE datname LIKE 'opencovers_fallida_%' LIMIT 1" 2>> "$log" || true)" ]; then
    say "  AVISO: sigue guardada la base de datos de un intento fallido (opencovers_fallida_...). Tiene datos de clientes: pide que la borren."
  fi
}

accion=$1
shift
"$accion" "$@"
REMOTO
}

# ---- From here on, this computer. ----

repo=${OPENCOVERS_REPO:-https://github.com/David-Cabeza/OpenCovers.git}
rama=${OPENCOVERS_RAMA:-main}
api=${OPENCOVERS_API:-https://api.github.com/repos/David-Cabeza/OpenCovers}

paso_n=0 paso_titulo="" hechos="" tmp="" rdir="" direccion="" usuario="" login="" clave="" clave_op="" sudo_clave=0
terminado=0 ensayo=0 en_marcha=0

paso() { paso_n=$((paso_n + 1)); paso_titulo=$1; printf '\nPaso %s. %s\n' "$paso_n" "$1"; }
bien() { printf '  BIEN  %s\n' "$*"; }
anota() { hechos="$hechos  - $1"$'\n'; }

parar() {
  terminado=1
  printf '\nPARADO en el paso %s: %s\n' "$paso_n" "$paso_titulo"
  printf 'Qué ha pasado: %s.\nQué hacer: %s\n' "${1%.}" "$2"
  if [ "$en_marcha" = 1 ]; then
    [ -z "$hechos" ] || printf 'Ya hecho en el servidor:\n%s' "$hechos"
    printf 'El paso %s sigue en el servidor, que lo termina solo: todavía no sé cómo ha quedado.\nAl volver a lanzar la orden te lo dirá.\n' "$paso_n"
  elif [ -z "$hechos" ]; then
    printf 'En el servidor no se ha cambiado nada.\n'
  else
    printf 'Ya hecho en el servidor:\n%sLo demás está sin hacer. Volver a lanzar la misma orden no hace daño.\n' "$hechos"
  fi
  exit 1
}

limpiar() {
  local status=$?
  trap '' INT TERM HUP
  set +e
  if [ -t 0 ]; then stty echo 2> /dev/null; fi
  if [ "$status" != 0 ] && [ "$terminado" = 0 ]; then
    printf '\nPARADO en el paso %s: %s\n' "$paso_n" "$paso_titulo"
    printf 'Qué ha pasado: se ha interrumpido.\nQué hacer: vuelve a lanzar la misma orden.\n'
    if [ "$en_marcha" = 1 ]; then printf 'El servidor puede estar acabando solo el paso en marcha: espera 10 minutos antes de repetir.\n'; fi
    if [ -n "$hechos" ]; then printf 'Ya hecho en el servidor:\n%s' "$hechos"; fi
    if [ "$en_marcha" = 1 ]; then printf 'El paso %s puede haber quedado a medias; al repetir la orden se termina.\n' "$paso_n"
    elif [ -z "$hechos" ]; then printf 'En el servidor no se ha cambiado nada.\n'; fi
  fi
  if [ -n "$rdir" ] && [ -n "$login" ]; then
    conectar "rm -rf '$rdir' && test ! -e '$rdir'" < /dev/null > /dev/null 2>&1 \
      || printf 'AVISO: queda en el servidor la carpeta de trabajo %s; no lleva claves.\n' "$rdir"
  fi
  if [ -n "$tmp" ]; then
    cerrar_conexion
    rm -rf "$tmp"
    [ ! -e "$tmp" ] || printf 'AVISO: no he podido borrar la carpeta de trabajo %s de este ordenador.\n' "$tmp"
  fi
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

# Runs one action on the server. Its standard input is $entrada. Stops with the server's own reason.
entrada=""
remoto() {
  local status linea que="" hacer="" sudo="" args="" a
  for a in "$@"; do args="$args '$a'"; done
  if [ "$login" != root ]; then
    if [ "$sudo_clave" = 1 ]; then sudo="sudo -k -S -p ''"; else sudo="sudo"; fi
  fi
  # Every action but the health check changes the server.
  if [ "$1" != comprobar ]; then en_marcha=1; fi
  set +e
  { if [ "$sudo_clave" = 1 ] && [ "$login" != root ]; then printf '%s\n' "$clave"; fi; printf '%s' "$entrada"; } \
    | conectar "$sudo bash '$rdir/remoto.sh' $args" 2> "$tmp/ssh.err" \
    | tee "$tmp/salida" | awk '!/^@/ { print; fflush() }'
  status=${PIPESTATUS[1]}
  set -e
  entrada=""
  while IFS= read -r linea; do
    case "$linea" in
      @HECHO\|*) anota "${linea#@HECHO|}" ;;
      @MOTIVO\|*) linea=${linea#@MOTIVO|}; que=${linea%%|*}; hacer=${linea#*|} ;;
    esac
  done < "$tmp/salida"
  if [ "$status" = 0 ]; then en_marcha=0; return 0; fi
  # A reason from the server means the step ended there, so what it did is known.
  if [ -n "$que" ]; then en_marcha=0; parar "$que" "$hacer"; fi
  [ "$status" != 255 ] || parar "se ha cortado la conexión con el servidor" \
    "Espera 10 minutos (el servidor acaba solo lo que estaba haciendo) y vuelve a lanzar la misma orden."
  parar "un paso del servidor ha fallado: $(tail -n 1 "$tmp/ssh.err")" "Vuelve a lanzar la misma orden. Si se repite, pide ayuda con estas líneas."
}

subir() {
  rdir=$(conectar 'd=$(mktemp -d /tmp/opencovers.XXXXXX) && echo "$d"' < /dev/null 2> "$tmp/ssh.err") \
    && guion_remoto | conectar "cat > '$rdir/remoto.sh'" 2>> "$tmp/ssh.err" \
    || parar "no puedo dejar el guion en el servidor" "Comprueba la conexión y vuelve a lanzar la orden."
}

# Read only, without leaving a file there: the script goes in on standard input.
mirar_servidor() {
  local sudo=""
  if [ "$login" != root ]; then
    if [ "$sudo_clave" = 1 ]; then sudo="sudo -k -S -p ''"; else sudo="sudo"; fi
  fi
  { if [ "$sudo_clave" = 1 ] && [ "$login" != root ]; then printf '%s\n' "$clave"; fi; guion_remoto; } \
    | conectar "$sudo bash -s -- $*" 2> "$tmp/ssh.err"
}

# read -s shows nothing and leaves nothing in the shell history.
preguntar() {
  local var=$1 texto=$2 oculto=$3 valida=$4 pista=$5 x intentos=0
  while :; do
    printf '  %s: ' "$texto"
    if [ "$oculto" = 1 ]; then
      IFS= read -r -s x || parar "no has contestado" "Vuelve a lanzar la orden y responde a las preguntas."
      printf '\n'
    else
      IFS= read -r x || parar "no has contestado" "Vuelve a lanzar la orden y responde a las preguntas."
    fi
    x=${x%$'\r'}
    x=${x#"${x%%[![:space:]]*}"}
    x=${x%"${x##*[![:space:]]}"}
    if "$valida" "$x"; then break; fi
    intentos=$((intentos + 1))
    [ "$intentos" -lt 3 ] || parar "la respuesta no es válida" "$pista"
    printf '  No vale. %s\n' "$pista"
  done
  printf -v "$var" '%s' "$x"
}
v_dominio() { [[ "$1" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]]; }
v_direccion() { [[ "$1" =~ ^([a-z_][a-z0-9_-]*@)?[A-Za-z0-9._:-]+$ ]] && [[ "$1" != -* ]]; }
v_bloqueo() { [[ "$1" =~ ^MCowBQYDK2VuAyEA[A-Za-z0-9+/]{43}=$ ]]; }
v_copia() { [[ "$1" =~ ^age1[0-9a-z]{58}$ ]]; }
v_resend() { [[ -z "$1" || "$1" =~ ^re_[A-Za-z0-9_-]+$ ]]; }
v_remitente() { [[ "$1" == *?@?* && "$1" != *[\"\$\\\`\']* ]]; }
v_clave_nueva() { [ "${#1}" -ge 12 ]; }
v_clave() { [ -n "$1" ]; }

pedir_clave_operador() {
  local intentos=0
  while :; do
    preguntar clave "Contraseña de operador en el servidor (no se ve)" 1 v_clave "Es la que elegiste al instalar; está en tu gestor de contraseñas."
    if printf '%s\n' "$clave" | conectar "sudo -k -S -p '' true" > /dev/null 2>&1; then return 0; fi
    intentos=$((intentos + 1))
    [ "$intentos" -lt 3 ] || parar "la contraseña de operador no es correcta" "Búscala en tu gestor de contraseñas y vuelve a lanzar la orden."
    printf '  Esa contraseña no entra.\n'
  done
}

# Logs in as USER, or explains why not. 1 when the server refuses the key for that user.
probar_entrada() {
  usuarios_vistos="$usuarios_vistos $1"
  if conectar_como "$1" true < /dev/null > /dev/null 2> "$tmp/ssh.err"; then return 0; fi
  if grep -q 'IDENTIFICATION HAS CHANGED' "$tmp/ssh.err"; then
    parar "el servidor no es el mismo que la última vez" \
      "Si lo has reinstalado, ejecuta:  ssh-keygen -R $direccion  y repite. Si no lo has reinstalado, no sigas y pide ayuda."
  fi
  if grep -q 'Permission denied' "$tmp/ssh.err"; then return 1; fi
  parar "no llego al servidor ($(tail -n 1 "$tmp/ssh.err"))" \
    "Comprueba la dirección, que el servidor está encendido (panel del proveedor) y que tienes internet."
}

valor_de() { sed -n "s/^$1=//p" "$tmp/hechos" | head -n 1; }

main() {
  [ "$#" -le 1 ] || { echo "Uso: bash instalar.sh SERVIDOR   (o: bash instalar.sh ensayo)" >&2; exit 2; }
  local objetivo=${1:-}
  if [ "$objetivo" = ensayo ]; then ensayo=1 objetivo=""; fi
  case "$objetivo" in -*) echo "Uso: bash instalar.sh SERVIDOR   (o: bash instalar.sh ensayo)" >&2; exit 2 ;; esac

  paso "Tu ordenador tiene lo necesario"
  local falta="" h
  for h in ssh mktemp awk sed grep tr tee; do command -v "$h" > /dev/null || falta="$falta $h"; done
  command -v curl > /dev/null || command -v wget > /dev/null || falta="$falta curl"
  [ -z "$falta" ] || parar "en este ordenador falta:$falta" "Usa un Ubuntu o un Mac que lo traiga, o pide ayuda con este mensaje."
  tmp=$(mktemp -d /tmp/oc-instalar.XXXXXX) || { tmp=""; parar "no puedo crear una carpeta de trabajo" "Comprueba que queda sitio en el disco."; }
  [ -d "$tmp" ] && [ -w "$tmp" ] || parar "no puedo escribir en la carpeta de trabajo" "Comprueba que queda sitio en el disco."
  # One connection per user, so a key with a passphrase asks once. A new server's key is recorded; a changed one stops.
  ssh_opciones=(-o ControlMaster=auto -o "ControlPath=$tmp/%C" -o ControlPersist=900 -o StrictHostKeyChecking=accept-new
    -o ConnectTimeout=15 -o ServerAliveInterval=15 -o LogLevel=ERROR -o PreferredAuthentications=publickey)
  bien "ssh y descarga disponibles; no se instala nada aquí"
  if [ "$ensayo" = 1 ]; then printf '  ENSAYO: no se cambiará nada en el servidor.\n'; fi

  paso "La versión está lista"
  local sha runs total resultados
  [ "$rama" = main ] || printf '  AVISO: vas a usar la rama %s, no main.\n' "$rama"
  sha=$(bajar "$api/commits/$rama" application/vnd.github.sha) && [[ "$sha" =~ ^[0-9a-f]{40}$ ]] \
    || parar "no puedo saber cuál es la última versión" "Comprueba tu conexión a internet. Si va bien, espera una hora (GitHub limita las consultas) y repite."
  runs=$(bajar "$api/commits/$sha/check-runs?check_name=test" application/vnd.github+json | tr -d '[:space:]') \
    || parar "no puedo saber si la versión pasó las pruebas" "Comprueba tu conexión y repite dentro de un rato."
  total=$(printf '%s' "$runs" | grep -oE '"total_count":[0-9]+' | head -n 1 | cut -d: -f2 || true)
  resultados=$(printf '%s' "$runs" | grep -oE '"conclusion":("[a-z_]+"|null)' | sort -u | tr '\n' ' ' || true)
  case "$resultados" in
    '"conclusion":"success" ') [ "${total:-0}" -ge 1 ] || parar "la versión no tiene pruebas" "Espera a que terminen y repite." ;;
    '' | *null*) parar "las pruebas de la última versión todavía no han terminado" "Espera 15 minutos y vuelve a lanzar la orden." ;;
    *) parar "la última versión no pasa sus pruebas" "No la instales. Avisa a quien mantiene OpenCovers y repite cuando esté arreglada." ;;
  esac
  # A version from before this script lacks what it needs on the server, and would fail half way through.
  bajar "$api/contents/scripts/instalar.sh?ref=$sha" application/vnd.github+json > /dev/null \
    || parar "la última versión de $rama todavía no trae este instalador" "Espera a que se publique y vuelve a lanzar la orden."
  bien "versión ${sha:0:7}, de $rama y con las pruebas en verde"

  paso "Entrar en el servidor"
  if [ -z "$objetivo" ]; then
    preguntar objetivo "Dirección del servidor" 0 v_direccion "La que te dio el proveedor, sin https://."
  fi
  v_direccion "$objetivo" || parar "«$objetivo» no parece la dirección de un servidor" "Escríbela sin https:// ni barras."
  case "$objetivo" in *@*) usuario=${objetivo%@*}; direccion=${objetivo#*@} ;; *) direccion=$objetivo ;; esac
  if [ -n "$usuario" ] && probar_entrada "$usuario"; then
    login=$usuario
  elif [ -z "$usuario" ] && probar_entrada root; then
    login=root
  elif [ -z "$usuario" ] && probar_entrada operador; then
    login=operador
  else
    parar "el servidor no acepta tu llave SSH" \
      "Entra con el mismo ordenador y usuario con el que creaste la llave. En un servidor nuevo, añádela en el panel del proveedor."
  fi
  bien "entro como $login con tu llave"

  local ip
  ip=$(conectar 'echo "$SSH_CONNECTION"' < /dev/null | awk '{ print $3 }') || ip=""
  if [ "$login" != root ] && ! conectar 'sudo -n true' < /dev/null > /dev/null 2>&1; then
    sudo_clave=1
    pedir_clave_operador
  fi

  paso "El servidor sirve"
  if ! mirar_servidor mirar > "$tmp/hechos"; then
    local m
    m=$(sed -n 's/^@MOTIVO|//p' "$tmp/hechos")
    [ -z "$m" ] || parar "${m%%|*}" "${m#*|}"
    parar "no puedo revisar el servidor: $(tail -n 1 "$tmp/ssh.err")" "Comprueba que el usuario puede usar sudo y repite."
  fi
  local so ram disco modo version app="" book=""
  so=$(valor_de so) ram=$(valor_de ram) disco=$(valor_de disco) version=$(valor_de version)
  [ "$so" = "ubuntu 24.04" ] || parar "el servidor no es Ubuntu 24.04 (es: ${so:-desconocido})" "Reinstálalo con Ubuntu 24.04 desde el panel del proveedor."
  [ "${ram:-0}" -ge 3500000 ] || parar "el servidor tiene poca memoria" "Hacen falta 4 GB o más: cambia de plan."
  [ "${disco:-0}" -ge 8000000 ] || parar "quedan menos de 8 GB libres en el disco del servidor" "Libera espacio o amplía el disco y repite."
  if [ -z "$(valor_de env)" ] || [ -z "$(valor_de datos)" ] || [ -n "$(valor_de instalando)" ]; then modo=instalar; else modo=actualizar; fi
  if [ "$modo" = instalar ] && [ -n "$(valor_de puerto_ocupado)" ]; then
    parar "otro programa usa ya los puertos web (80 o 443)" "Usa un servidor vacío, o quita ese programa."
  fi
  if [ -n "$(valor_de env)" ]; then app=$(valor_de app) book=$(valor_de book); fi
  [ -z "$(valor_de ultimo)" ] || printf '  AVISO del último intento: %s.\n' "$(valor_de ultimo)"
  bien "Ubuntu 24.04, memoria y disco suficientes"
  if [ "$modo" = instalar ]; then
    bien "no hay una instalación terminada: se instala"
  else
    bien "ya está instalado (versión ${version:0:7}): se actualiza"
  fi

  local al_dia=0
  if [ "$modo" = actualizar ] && [ -z "$(valor_de pendiente)" ]; then
    mirar_servidor comprobar "'$app'" "'$book'" 3 > "$tmp/salida" \
      || parar "la aplicación actual no responde: $(sed -n 's/^@MOTIVO|No responde: \([^|]*\).*/\1/p' "$tmp/salida")" \
        "No actualizo encima de un fallo. Reinicia el servidor desde su panel, espera 5 minutos y repite."
    bien "la versión actual responde"
    [ "$version" != "$sha" ] || al_dia=1
  fi
  if [ "$al_dia" = 1 ]; then
    terminado=1
    printf '\nNada que hacer: el servidor ya tiene la última versión (%s) y responde.\n' "${sha:0:7}"
    return 0
  fi

  paso "Los nombres de dominio apuntan al servidor"
  if [ -z "$app" ]; then
    preguntar app "Dominio de la aplicación del personal (como app.example.com)" 0 v_dominio "Minúsculas, sin https:// ni barras."
    preguntar book "Dominio de las reservas de clientes (como book.example.com)" 0 v_dominio "Minúsculas, sin https:// ni barras."
  fi
  [ "$app" != "$book" ] || parar "los dos dominios son el mismo" "Usa dos nombres distintos."
  mirar_servidor dns "'$ip'" "'$app'" ${book:+"'$book'"} > "$tmp/salida" || {
    local m
    m=$(sed -n 's/^@MOTIVO|//p' "$tmp/salida")
    parar "${m%%|*}" "${m#*|}"
  }
  bien "los dominios apuntan aquí"

  paso "Las claves"
  local bloqueo="" resend="" remitente="" copia="" otra=""
  if [ "$modo" = instalar ] && { [ "$sudo_clave" = 0 ] || [ "$login" != operador ]; }; then
    printf '  Elige la contraseña del usuario operador (12 letras o más). Genérala en tu gestor y guárdala.\n'
    local intentos=0
    while :; do
      preguntar clave_op "Contraseña nueva de operador (no se ve)" 1 v_clave_nueva "Al menos 12 caracteres."
      preguntar otra "Repítela" 1 v_clave "Escribe la misma."
      [ "$clave_op" != "$otra" ] || break
      intentos=$((intentos + 1))
      [ "$intentos" -lt 3 ] || parar "las dos contraseñas no coinciden" "Cópiala de tu gestor de contraseñas y repite."
      printf '  No coinciden.\n'
    done
  fi
  if [ -z "$(valor_de env)" ]; then
    preguntar bloqueo "Mitad PÚBLICA de la clave de bloqueo (empieza por MCow)" 1 v_bloqueo \
      "Son 60 caracteres que empiezan por MCowBQYDK2VuAyEA (guía, paso 6)."
    preguntar resend "Clave de Resend para el correo (Intro para no enviar correo)" 1 v_resend "Empieza por re_ (guía, paso 7)."
    if [ -n "$resend" ]; then
      preguntar remitente "Remitente de los correos (como Reservas <reservas@example.com>)" 0 v_remitente "Tiene que llevar una dirección con @."
    fi
  fi
  if [ -z "$(valor_de copias)" ]; then
    preguntar copia "Mitad PÚBLICA de la clave de copias (empieza por age1)" 1 v_copia "Empieza por age1 (guía, paso 5)."
  fi
  bien "claves recibidas"

  paso "Tu sí"
  printf '\n  En el servidor %s:\n' "$direccion"
  if [ "$modo" = instalar ]; then
    printf '  - Se actualiza Ubuntu, se crea el usuario operador y el cortafuegos deja solo SSH, 80 y 443.\n'
    printf '  - La entrada como root se cierra: después se entra como operador, con tu llave.\n'
    printf '  - Se instala OpenCovers %s en /srv/opencovers, en %s y %s.\n' "${sha:0:7}" "$app" "$book"
    printf '  Volver atrás: reinstalar el servidor desde el panel del proveedor (es nuevo, no se pierde nada).\n'
  else
    printf '  - La aplicación pasa de la versión %s a la %s, en /srv/opencovers.\n' "${version:0:7}" "${sha:0:7}"
    printf '  - Estará parada unos minutos. Antes se hace una copia cifrada y se prueba a recuperarla.\n'
    printf '  Volver atrás: si algo falla, vuelve sola a la versión y a los datos de ahora.\n'
  fi
  local si=""
  printf '\n  Escribe  sí  (entero) para empezar; otra cosa para salir: '
  IFS= read -r si || si=""
  si=${si%$'\r'}
  case "$si" in
    si | Si | SI | sí | Sí | SÍ) ;;
    *) terminado=1; printf '\nNo has escrito sí. No se ha cambiado nada.\n'; return 1 ;;
  esac

  if [ "$ensayo" = 1 ]; then
    if [ "$modo" = instalar ]; then
      for h in "Preparar Ubuntu y crear el usuario operador" "Cerrar la entrada como root" "Escribir la configuración" \
        "Construir y arrancar la aplicación" "Comprobar que todo responde"; do
        paso "$h"; printf '  ENSAYO: aquí se haría; no se ha tocado nada.\n'
      done
    else
      for h in "Construir la versión nueva" "Copia probada y cambio de versión" "Comprobar que todo responde"; do
        paso "$h"; printf '  ENSAYO: aquí se haría; no se ha tocado nada.\n'
      done
    fi
    terminado=1
    printf '\nEnsayo completo: las comprobaciones están bien y el servidor sigue como estaba.\n'
    return 0
  fi

  if [ "$modo" = instalar ]; then
    paso "Preparar Ubuntu y crear el usuario operador"
    subir
    entrada="${clave_op:-$clave}"$'\n'
    remoto preparar "$sha" "$rama" "$repo"

    paso "Cerrar la entrada como root"
    if [ "$login" != operador ]; then
      probar_entrada operador || parar "el usuario operador no puede entrar con tu llave; root sigue abierto" "No cierres nada. Pide ayuda."
      conectar "rm -rf '$rdir'" < /dev/null > /dev/null 2>&1 || true
      rdir="" login=operador sudo_clave=0 clave=$clave_op
      if ! conectar 'sudo -n true' < /dev/null > /dev/null 2>&1; then sudo_clave=1; fi
      subir
    fi
    remoto cerrar_root

    paso "Escribir la configuración"
    if [ -z "$(valor_de env)" ]; then
      entrada=$(printf '%s\n' "$app" "$book" "$bloqueo" "$resend" "$remitente" "$copia")$'\n'
    else
      entrada=$'\n\n\n\n\n'"$copia"$'\n'
    fi
    remoto config

    paso "Construir y arrancar la aplicación"
    remoto arrancar

    paso "Comprobar que todo responde"
    printf '  El certificado HTTPS puede tardar unos minutos...\n'
    remoto comprobar "$app" "$book" "${OC_INTENTOS:-60}"
    remoto terminar_instalacion
    bien "la aplicación responde en sus dos dominios"
  else
    paso "Construir la versión nueva"
    subir
    remoto construir "$sha" "$rama"

    paso "Copia probada y cambio de versión"
    entrada="$copia"$'\n'
    remoto actualizar "$sha" "$rama" "$app" "$book"

    paso "Comprobar que todo responde"
    remoto comprobar "$app" "$book" 6
    bien "la aplicación responde"
  fi

  terminado=1
  printf '\nHECHO. '
  if [ "$modo" = instalar ]; then
    printf 'OpenCovers %s instalado y respondiendo.\n' "${sha:0:7}"
    printf 'Ahora: abre tu aplicación y crea tu cuenta YA: la primera cuenta es la del dueño.\n'
    printf 'El servidor se entra con el usuario operador, tu llave y la contraseña que has elegido.\n'
  else
    printf 'OpenCovers actualizado de %s a %s y respondiendo.\n' "${version:0:7}" "${sha:0:7}"
  fi
  if [ -z "$(valor_de fuera)" ]; then
    printf 'Falta: la copia automática fuera del servidor (docs/instalar.md, partes 4 a 6).\n'
  fi
  if [ -n "$(valor_de reinicio)" ]; then printf 'El servidor se reiniciará solo de madrugada para acabar una actualización.\n'; fi
}

bajar() {
  if command -v curl > /dev/null; then
    curl -fsS --max-time 30 -H "Accept: $2" "$1" 2> /dev/null
  else
    wget -qO- --timeout=30 --header="Accept: $2" "$1" 2> /dev/null
  fi
}

trap limpiar EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
main "$@"
