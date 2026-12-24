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
# While an update is unproven, the web serves only the three checks, so nothing from outside can be written.
guardia=$etc/guardia.Caddyfile
guardia_yaml=$etc/guardia.yaml
# Set when an update could not go back: the version there may not answer, and only a newer one helps.
adelante=$etc/adelante
trabajo="" dicho=0 tocado=0 limpia=0

say() { printf '%s\n' "$*" 2>/dev/null || true; }
# A failure that points at the log also shows the errors in it: whoever helps needs them, and they are on the server.
# Notices and container progress are left out, so that nothing harmless reads as the cause.
DETALLE="" desde=0
detalle() {
  local util
  # Only this run's lines: the log keeps the earlier ones, and their errors are not the cause.
  util=$(tail -n "+$((desde + 1))" "$log" 2> /dev/null | grep -vE '^(NOTICE:| *(Container|Image|Volume|Network) |#[0-9]+ (DONE|CACHED)|$)' || true)
  [ -n "$util" ] || return 0
  # Nothing rather than the last lines: a normal line under an error reads as the cause.
  { grep -iE 'error|unhealthy|fatal|failed|^E:|no space' <<< "$util" || true; } | tail -n 4 | cut -c 1-160 | sed 's/^/    | /'
}
motivo() {
  dicho=1
  case "$2" in
    *opencovers-instalar.log*)
      local d=${DETALLE:-$(detalle)}
      [ -z "$d" ] || { say "  Del registro del servidor, para quien te ayude:"; say "$d"; } ;;
  esac
  [ "$tocado" = 1 ] || say "@NADA"
  say "@MOTIVO|$1|$2$(lleno)"
  exit 1
}
# Docker's folder can be on a disk of its own, and it is the one the database and the images fill.
lleno() {
  df -Pk "$R/" "$R/var/lib/docker" 2> /dev/null |
    awk 'NR > 1 && $4 < 500000 { casi = 1 } END { if (casi) printf " El disco del servidor está casi lleno: libera espacio antes de repetir." }' || true
}
# What is true of the server when a step stops: the other side shows it as it is.
queda() { say "@ESTADO|$1"; }
al_salir() {
  local status=$?
  [ -z "$trabajo" ] || rm -rf "$trabajo"
  if [ "$limpia" = 1 ]; then
    rm -rf "$nueva"
    docker image rm opencovers-nueva-api opencovers-nueva-web > /dev/null 2>&1 || true
  fi
  if [ "$status" != 0 ] && [ "$dicho" = 0 ]; then
    say "@MOTIVO|El paso ha fallado a medias en el servidor|Vuelve a lanzar la misma orden: sigue desde donde quedó. $ver_log$(lleno)"
  fi
}
hecho() { say "@HECHO|$1"; }
quiet() { "$@" >> "$log" 2>&1 < /dev/null; }
# How an update that failed ended. The connection may be gone when it does, so the next run says it.
ultimo=$etc/ultimo-intento
recordar() { printf '%s\n' "$1" > "$ultimo" || true; motivo "$1" "$2"; }
ver_log="El detalle está en el servidor, en /var/log/opencovers-instalar.log."
otra_vez="Vuelve a lanzar la misma orden; si se repite, pide ayuda. $ver_log"
oc() { docker compose -f "$app_dir/compose.prod.yaml" --env-file "$app_dir/.env.prod" "$@"; }
oc_cerrada() { docker compose -f "$app_dir/compose.prod.yaml" -f "$guardia_yaml" --env-file "$app_dir/.env.prod" "$@"; }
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
  tocado=1
  # The step ends on the server even if the connection drops, so the next run finds a known state.
  trap '' HUP PIPE INT
  trap al_salir EXIT
  desde=$(($(wc -l < "$log")))
}

sql() { oc exec -T db psql -U opencovers -d "$1" -v ON_ERROR_STOP=1 -qAt -c "$2" < /dev/null; }
existe_base() { [ "$(sql postgres "SELECT 1 FROM pg_database WHERE datname = '$1'")" = 1 ]; }
borrar_base() {
  sql postgres "DROP DATABASE IF EXISTS \"$1\" WITH (FORCE)" >> "$log" 2>&1 || true
  if existe_base "$1"; then motivo "No he podido borrar la copia temporal de la base de datos ($1)" "$otra_vez"; fi
}
# A database with a session open cannot be renamed, and the hourly backup may hold one.
renombrar_base() {
  sql postgres "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$1'" >> "$log" 2>&1 || true
  sql postgres "ALTER DATABASE \"$1\" RENAME TO \"$2\"" >> "$log" 2>&1
}
migraciones() { sql "$1" "SELECT count(*) FROM drizzle.__drizzle_migrations" 2>> "$log"; }
# 0: the database holds an account or a venue. 1: it holds none. 2: it cannot be read.
tiene_datos() {
  local t hay
  for t in '"user"' venues; do
    hay=$(sql opencovers "SELECT to_regclass('public.$t') IS NOT NULL" 2> /dev/null) || return 2
    [ "$hay" = t ] || continue
    hay=$(sql opencovers "SELECT EXISTS (SELECT 1 FROM public.$t)" 2> /dev/null) || return 2
    [ "$hay" != t ] || return 0
  done
  return 1
}
hay_volumen() {
  local v
  command -v docker > /dev/null 2>&1 || return 1
  v=$(docker volume ls -q 2> /dev/null) || motivo "Docker está instalado pero no responde" "Reinicia el servidor desde su panel y vuelve a lanzar la orden."
  grep -qx 'opencovers_pgdata' <<< "$v"
}

# 0 when every row of database $1 is also in database $2, told apart by its primary key (all its columns if it has
# none). The web was closed while the other one ran, so nothing from outside can differ inside a row. Any doubt is a 1.
contenida() {
  local de=$1 en=$2 tablas t cols a="$trabajo/de" b="$trabajo/en" nuevas
  tablas=$(sql "$de" "SELECT format('%I.%I', schemaname, tablename) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema', 'drizzle') ORDER BY 1" 2>> "$log") || return 1
  [ -n "$tablas" ] || return 1
  while IFS= read -r t; do
    if [ "$(sql "$en" "SELECT to_regclass('$t') IS NOT NULL" 2>> "$log")" != t ]; then
      [ "$(sql "$de" "SELECT EXISTS (SELECT 1 FROM $t)" 2>> "$log")" = f ] || return 1
      continue
    fi
    cols=$(sql "$en" "SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid = '$t'::regclass AND a.attnum > 0 AND NOT a.attisdropped AND (NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = a.attrelid AND i.indisprimary) OR EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = a.attrelid AND i.indisprimary AND a.attnum = ANY (i.indkey)))" 2>> "$log") || return 1
    [ -n "$cols" ] || return 1
    sql "$de" "SELECT md5(ROW($cols)::text) FROM $t" > "$a" 2>> "$log" || return 1
    sql "$en" "SELECT md5(ROW($cols)::text) FROM $t" > "$b" 2>> "$log" || return 1
    sort -o "$a" "$a" && sort -o "$b" "$b" || return 1
    nuevas=$(comm -23 "$a" "$b") || return 1
    [ -z "$nuevas" ] || return 1
  done <<< "$tablas"
}

# Inside the server only: the database is reached and the migrations are applied.
lista() {
  local probe="fetch('http://localhost:3000/health/ready').then(r => r.json()).then(j => process.exit(j.ok === true ? 0 : 1)).catch(() => process.exit(1))"
  oc exec -T api node -e "$probe" < /dev/null > /dev/null 2>&1
}
# 0 when everything answers. Otherwise FALLO says what did not.
FALLO=""
salud() {
  local app=$1 book=$2 n=$3 i code
  for ((i = 1; i <= n; i++)); do
    FALLO=""
    if ! lista; then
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
  local r p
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
  if hay_volumen; then
    say "datos=1"
    [ -f "$app_dir/.env.prod" ] || motivo "El servidor tiene datos de una instalación anterior pero le falta su configuración" "No toques nada y pide ayuda."
    r=0
    tiene_datos || r=$?
    [ "$r" != 0 ] || say "cliente=1"
    say "fallidas=$(sql postgres "SELECT string_agg(datname, ', ' ORDER BY datname) FROM pg_database WHERE datname LIKE 'opencovers\_fallida\_%'" 2> /dev/null || true)"
  fi
  [ ! -f "$adelante" ] || say "adelante=1"
  [ ! -d "$app_dir/.git" ] || say "version=$(git_app rev-parse HEAD 2> /dev/null || true)"
  [ ! -f "$llaves" ] || say "copias=1"
  [ ! -f "$etc/backup.env" ] || say "fuera=1"
  if [ -f "$estado" ]; then
    say "pendiente=1"
    [ "$(valor fase "$estado")" != volviendo ] || say "volviendo=1"
  fi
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
  if [ -n "$(git_app status --porcelain)" ]; then
    # A checkout this script did not finish, on a full disk for one, leaves files half written: they are its own.
    [ -f "$estado" ] && quiet git_app reset --hard -q \
      || motivo "Hay ficheros cambiados a mano en /srv/opencovers" "No los borro. Pide ayuda."
  fi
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
  borrar "$ultimo"
  IFS= read -r clave || true
  [ -n "$clave" ] || motivo "No ha llegado la contraseña de operador" "Vuelve a lanzar la orden."
  # What is on the server decides, not a mark: with an account or a venue there, nothing may migrate without a copy.
  if [ -f "$app_dir/.env.prod" ] && hay_volumen; then
    local r=0
    queda "No he cambiado la aplicación ni sus datos."
    quiet oc up -d --no-build --wait db || motivo "La base de datos no arranca" "$otra_vez"
    tiene_datos || r=$?
    [ "$r" != 0 ] || motivo "El servidor ya tiene cuentas o locales: no es una instalación, es una actualización" "Vuelve a lanzar la orden: la actualizaré, con una copia antes."
    [ "$r" != 2 ] || motivo "No puedo leer la base de datos, así que no sé si tiene datos de clientes" "Reinicia el servidor desde su panel, espera 5 minutos y repite."
    # Nobody may create an account while an unfinished install is redone.
    quiet oc stop web api || true
    queda "La aplicación a medio instalar, que no tenía cuentas ni locales, queda parada."
  fi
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
  quiet git_app checkout --detach "$sha" || motivo "No he podido poner la versión elegida" "$otra_vez"
  hecho "OpenCovers descargado en /srv/opencovers"
  say "  Preparando Ubuntu (varios minutos)..."
  printf '%s\n' "$clave" | bash "$app_dir/scripts/server-setup.sh" >> "$log" 2>&1 \
    || motivo "La preparación de Ubuntu ha fallado: $(grep -E '^(ERROR| +MAL)' "$log" | tail -n 1 | tr '|' ' ')" "$otra_vez"
  command -v age-keygen > /dev/null && docker compose version > /dev/null 2>&1 \
    || motivo "Faltan herramientas en el servidor (Docker o age)" "$otra_vez"
  hecho "Ubuntu actualizado, usuario operador, cortafuegos, Docker"
}

cerrar_root() {
  solo_uno
  say "  Cerrando la entrada como root y repasando..."
  bash "$app_dir/scripts/server-setup.sh" >> "$log" 2>&1 < /dev/null \
    || motivo "El repaso del servidor ha encontrado algo mal: $(grep -E '^(ERROR| +MAL)' "$log" | tail -n 1 | tr '|' ' ')" "$otra_vez"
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
  construir_imagenes oc || motivo "La aplicación no se ha podido construir" "$otra_vez"
  say "  Arrancando..."
  quiet oc up -d --no-build --wait api || motivo "La aplicación no arranca" "$otra_vez"
  quiet oc up -d --no-build --wait || motivo "La parte web no arranca" "$otra_vez"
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
  queda "La aplicación sigue como estaba: no he cambiado nada de lo que funciona."
  traer "$sha" "$rama"
  actual=$(git_app rev-parse HEAD)
  git_app merge-base --is-ancestor "$actual" "$sha" 2> /dev/null \
    || motivo "El servidor tiene una versión más nueva o distinta que la de $rama" "No actualizo hacia atrás. Pide ayuda."
  borrar "$nueva"
  mkdir -p "$nueva"
  git_app archive "$sha" | tar -x -C "$nueva" || motivo "No he podido preparar la versión nueva" "$otra_vez"
  say "  Construyendo la versión nueva; la de ahora no se toca todavía..."
  if ! construir_imagenes docker compose -p opencovers-nueva -f "$nueva/compose.prod.yaml" --env-file "$app_dir/.env.prod"; then
    limpiar_nueva
    motivo "La versión nueva no se ha podido construir" "Vuelve a lanzar la orden más tarde. $ver_log"
  fi
}

# What an update in progress has done so far, so that a later run can finish it.
e_anterior="" e_destino="" e_antes="" e_vuelta=si e_fallida=""
leer() {
  e_anterior=$(valor anterior "$estado") e_destino=$(valor destino "$estado") e_antes=$(valor migraciones "$estado")
  e_vuelta=$(valor vuelta "$estado") e_fallida=$(valor fallida "$estado")
}
apuntar() {
  printf 'anterior=%s\ndestino=%s\nmigraciones=%s\nfase=%s\nvuelta=%s\nfallida=%s\n' \
    "$e_anterior" "$e_destino" "$e_antes" "$1" "$e_vuelta" "$e_fallida" > "$estado.nuevo"
  mv "$estado.nuevo" "$estado"
}

# The staff app and the booking page answer the checks and turn everything else away, from outside too.
escribir_guardia() {
  cat > "$guardia" <<'CADDY'
{
	log default {
		format filter {
			wrap json
			fields {
				request>uri regexp \?.* ?REDACTED
				request>headers delete
			}
		}
	}
}

{$SITE_ADDRESS:http://localhost} {
	@salud {
		method GET HEAD
		path /health
	}
	handle @salud {
		reverse_proxy api:3000
	}
	@portada {
		method GET HEAD
		path /
	}
	handle @portada {
		root * /srv
		file_server
	}
	handle {
		header Retry-After 120
		header Content-Type "text/plain; charset=utf-8"
		respond "Actualizando. Vuelve en unos minutos." 503
	}
}

{$WIDGET_ADDRESS:http://widget.invalid} {
	@icono {
		method GET HEAD
		path /favicon.ico
	}
	handle @icono {
		reverse_proxy api:3000
	}
	handle {
		header Retry-After 120
		header Content-Type "text/plain; charset=utf-8"
		respond "Actualizando. Vuelve en unos minutos." 503
	}
}
CADDY
  printf 'services:\n  web:\n    volumes:\n      - %s:/etc/caddy/Caddyfile:ro\n' "$guardia" > "$guardia_yaml"
}
# 0 when every web container there is, running or not, is the closed one.
cerrada() {
  local ids id
  ids=$(oc ps -a -q web 2> /dev/null) && [ -n "$ids" ] || return 1
  for id in $ids; do
    docker inspect -f '{{range .Mounts}}{{println .Source}}{{end}}' "$id" 2> /dev/null | grep -qx "$guardia" || return 1
  done
}
cerrar() {
  escribir_guardia
  quiet oc_cerrada up -d --no-build --no-deps web && cerrada
}
# Lets everybody in again. Written down first: from here on nothing goes back over the database.
abrir() {
  [ ! -f "$estado" ] || apuntar abierta
  quiet oc up -d --no-build --wait api && quiet oc up -d --no-build && return 0
  queda "La aplicación está parada o cerrada al público."
  motivo "No he podido volver a abrir la aplicación" "Vuelve a lanzar la orden: seguirá desde aquí. $ver_log"
}

# The failed attempt's database holds guest data. It goes as soon as all of it is known to be in the good one too.
descartar() {
  trabajo=${trabajo:-$(mktemp -d)}
  if contenida "$1" opencovers; then
    sql postgres "DROP DATABASE IF EXISTS \"$1\" WITH (FORCE)" >> "$log" 2>&1 || true
    if ! existe_base "$1"; then
      hecho "La base de datos del intento fallido no tenía nada nuevo y está borrada"
      return 0
    fi
  fi
  hecho "Queda apartada la base de datos del intento fallido ($1): no he podido borrarla con seguridad. Tiene datos de clientes: pide ayuda para revisarla y borrarla"
}

# Going back would lose sight of what came in since the copy, so the new version stays.
sin_vuelta() {
  git_app rev-parse HEAD > "$adelante"
  quiet oc up -d --no-build || true
  borrar_base "$previa"
  borrar "$estado"
  queda "El servidor se queda con la versión nueva (${e_destino:0:7})."
  recordar "No puedo volver atrás sin arriesgar reservas o clientes apuntados desde la copia" "Vuelve a lanzar la orden cuando haya una versión arreglada, o pide ayuda. La copia cifrada de antes está en /var/backups/opencovers."
}

# Back to the version and, if it changed the database, to the copy taken before. Safe to run again.
volver() {
  local app=$1 book=$2 ahora
  leer
  apuntar volviendo
  escribir_guardia
  say "  Volviendo a la versión de antes..."
  queda "La web puede estar cerrada al público hasta que termine la vuelta atrás."
  quiet oc stop api || motivo "No he podido parar la aplicación para volver atrás" "Pide ayuda ya. $ver_log"
  if ! existe_base opencovers; then
    existe_base "$previa" || motivo "No encuentro la base de datos ni su copia" "No toques nada y pide ayuda. La copia cifrada está en /var/backups/opencovers."
    renombrar_base "$previa" opencovers || motivo "No he podido devolver la base de datos a su sitio" "Vuelve a lanzar la orden: seguirá desde aquí. $ver_log"
  else
    ahora=$(migraciones opencovers) || motivo "No puedo leer la base de datos para volver atrás" "Vuelve a lanzar la misma orden: seguirá desde aquí. Si se repite, pide ayuda. $ver_log"
    if [ "$ahora" != "$e_antes" ]; then
      if [ "$e_vuelta" = no ] || ! existe_base "$previa" || ! cerrada; then sin_vuelta; fi
      e_fallida=opencovers_fallida_$(date -u +%Y%m%d%H%M%S)
      apuntar volviendo
      renombrar_base opencovers "$e_fallida" && renombrar_base "$previa" opencovers \
        || motivo "No he podido devolver la base de datos a su sitio" "Vuelve a lanzar la orden: seguirá desde aquí. $ver_log"
    fi
  fi
  quiet git_app checkout -f --detach "$e_anterior" && construir_imagenes oc \
    && quiet oc_cerrada up -d --no-build --wait api && quiet oc_cerrada up -d --no-build && lista \
    || [ -f "$adelante" ] \
    || motivo "No he podido arrancar la versión de antes" "Vuelve a lanzar la orden: seguirá desde aquí. $ver_log"
  if [ -n "$e_fallida" ] && existe_base "$e_fallida"; then descartar "$e_fallida"; fi
  borrar_base "$previa"
  abrir
  borrar "$estado"
  queda "Sigue la versión de antes (${e_anterior:0:7}) con sus datos."
  salud "$app" "$book" "${OC_INTENTOS:-60}" \
    || recordar "He vuelto a la versión de antes, pero $FALLO" "Reinicia el servidor desde su panel, espera 5 minutos y vuelve a lanzar la orden. Si sigue, pide ayuda."
}

# stdin: the backup key, when the server has none yet.
actualizar() {
  local sha=$1 rama=$2 app=$3 book=$4 copia="" actual recipientes
  local -a extra=()
  solo_uno
  borrar "$ultimo"
  # However this step ends, the next version's folder and the throwaway key do not stay.
  limpia=1
  IFS= read -r copia || true
  if [ ! -f "$llaves" ]; then
    [ -n "$copia" ] || motivo "Falta la clave pública de copias" "Vuelve a lanzar la orden."
    printf '%s\n' "$copia" > "$llaves"
    hecho "Clave pública de copias guardada"
  fi
  queda "No he cambiado la aplicación ni sus datos."
  quiet oc up -d --no-build --wait db || motivo "La base de datos no arranca" "$otra_vez"

  if [ -f "$estado" ] && [ "$(valor fase "$estado")" = volviendo ]; then
    volver "$app" "$book"
    motivo "Quedaba a medias una vuelta atrás y ya está terminada" "Vuelve a lanzar la orden para actualizar."
  fi
  # An update that had already let people in is over, however far its tidying got: start from what runs now.
  if [ -f "$estado" ] && [ "$(valor fase "$estado")" = abierta ]; then borrar "$estado"; fi
  actual=$(git_app rev-parse HEAD)
  if [ -f "$estado" ]; then
    leer
    # The copy is from the earlier run. Anything let in since then would be lost by going back to it.
    [ "$actual" = "$e_anterior" ] || cerrada || e_vuelta=no
  else
    e_anterior=$actual
    e_antes=$(migraciones opencovers) || motivo "No puedo leer la base de datos" "$otra_vez"
  fi
  [ "$actual" != "$e_anterior" ] || e_vuelta=si
  e_destino=$sha
  apuntar actualizando

  mkdir -p "$copias" && chmod 700 "$copias"
  if [ -f "$etc/backup.env" ]; then set -a; . "$etc/backup.env"; set +a; fi
  trabajo=$(mktemp -d)
  say "  Cerrando la web al público: hasta acabar las comprobaciones nadie puede reservar..."
  if ! cerrar; then
    quiet oc up -d --no-build || true
    [ "$actual" != "$e_anterior" ] || borrar "$estado"
    motivo "No he podido cerrar la web al público, y sin eso no actualizo" "Vuelve a lanzar la orden. $ver_log"
  fi
  queda "La web está cerrada al público. Volver a lanzar la orden la termina o la deshace."
  recipientes=$llaves
  if [ "$actual" = "$e_anterior" ]; then
    # Not checked out yet, so a copy left by a run cut short was never proven: make it again. The dump is also
    # encrypted to a key that lives only for this step, to restore that very file before anything changes.
    borrar_base "$previa"
    age-keygen -o "$trabajo/llave" >> "$log" 2>&1 || { abrir; borrar "$estado"; queda "Sigue la versión de antes, abierta."; motivo "No he podido preparar la prueba de la copia" "$otra_vez"; }
    { cat "$llaves"; age-keygen -y "$trabajo/llave"; } > "$trabajo/destinatarios"
    recipientes=$trabajo/destinatarios extra=(-k "$trabajo/llave")
    say "  Haciendo la copia y probando a recuperarla..."
  fi

  if ! UPDATE_ROOT=$app_dir UPDATE_BRANCH=$rama UPDATE_COPY_DB=$previa UPDATE_OVERRIDE=$guardia_yaml bash "$nueva/scripts/update.sh" \
    -f "$app_dir/compose.prod.yaml" -e "$app_dir/.env.prod" -r "$recipientes" -d "$copias" ${extra[@]+"${extra[@]}"} "$sha" >> "$log" 2>&1; then
    if [ "$(git_app rev-parse HEAD)" = "$e_anterior" ]; then
      DETALLE=$(detalle)
      local que="La copia de seguridad o su prueba han fallado"
      if tail -n "+$((desde + 1))" "$log" | grep -q 'the backup restores'; then que="No he podido poner la versión nueva (la copia sí salió bien)"; fi
      quiet git_app reset --hard -q "$e_anterior" || true
      abrir
      borrar_base "$previa"
      borrar "$estado"
      queda "Sigue la versión de antes (${e_anterior:0:7}) con sus datos, abierta."
      recordar "$que" "Vuelve a lanzar la orden. $ver_log"
    fi
    FALLO="el cambio no se ha podido terminar"
    DETALLE=$(detalle)
  else
    say "  Copia hecha y versión nueva en marcha. Comprobando que responde, todavía cerrada..."
    FALLO=""
    salud "$app" "$book" "${OC_INTENTOS:-60}" || true
  fi
  if [ -n "$FALLO" ]; then
    local fallo=$FALLO
    volver "$app" "$book"
    recordar "La actualización ha fallado ($fallo). He vuelto a la versión de antes y responde" "No tienes que arreglar nada. Antes de repetir, pide que miren /var/log/opencovers-instalar.log."
  fi

  abrir
  queda "La versión nueva (${sha:0:7}) está puesta y abierta."
  borrar_base "$previa"
  borrar "$estado"
  borrar "$ultimo"
  borrar "$adelante"
  touch "$instalado"
  borrar "$instalando"
  limpiar_nueva
  hecho "Actualizado, con copia cifrada de antes en /var/backups/opencovers"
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
terminado=0 ensayo=0 en_marcha=0 cambios=0 nada=0 queda="" agente=0

paso() { paso_n=$((paso_n + 1)); paso_titulo=$1; printf '\nPaso %s. %s\n' "$paso_n" "$1"; }
bien() { printf '  BIEN  %s\n' "$*"; }
anota() { hechos="$hechos  - $1"$'\n'; }

parar() {
  terminado=1
  printf '\nPARADO en el paso %s: %s\n' "$paso_n" "$paso_titulo"
  printf 'Qué ha pasado: %s.\nQué hacer: %s\n' "${1%.}" "$2"
  [ -z "$hechos" ] || printf 'Ya hecho en el servidor:\n%s' "$hechos"
  if [ "$en_marcha" = 1 ]; then
    printf 'Todavía no sé cómo ha quedado el paso %s. Si el servidor no se ha reiniciado, lo está terminando solo.\n' "$paso_n"
    printf 'Al volver a lanzar la orden sigue desde donde haya quedado.\n'
    [ "${modo:-}" != actualizar ] || printf 'Si el servidor se ha reiniciado, puede que nadie pueda reservar hasta que la repitas.\n'
  elif [ -n "$queda" ]; then
    printf 'Cómo queda: %s\n' "$queda"
  elif [ -n "$hechos" ]; then
    printf 'Lo demás está sin hacer. Volver a lanzar la misma orden no hace daño.\n'
  elif [ "$cambios" = 1 ] && [ "$nada" = 0 ]; then
    printf 'Puede haber quedado algo a medias en el servidor. Volver a lanzar la misma orden lo completa.\n'
  else
    printf 'Esta orden no ha cambiado nada en el servidor.\n'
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
    if [ -n "$hechos" ]; then printf 'Ya hecho en el servidor:\n%s' "$hechos"; fi
    if [ "$en_marcha" = 1 ]; then
      printf 'El servidor puede estar acabando solo el paso %s. Vuelve a lanzar la orden: si sigue trabajando, te lo dirá.\n' "$paso_n"
    elif [ -z "$hechos" ] && [ "$cambios" = 0 ]; then printf 'Esta orden no ha cambiado nada en el servidor.\n'; fi
  fi
  if [ -n "$rdir" ] && [ -n "$login" ]; then
    conectar "rm -rf '$rdir' && test ! -e '$rdir'" < /dev/null > /dev/null 2>&1 \
      || printf 'AVISO: queda en el servidor la carpeta de trabajo %s; no lleva claves.\n' "$rdir"
  fi
  if [ "$agente" = 1 ]; then ssh-agent -k > /dev/null 2>&1; fi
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

# The server's progress, line by line as it comes. Not awk: Ubuntu's mawk keeps a pipe's lines until it ends.
mostrar() {
  local l
  while IFS= read -r l || [ -n "$l" ]; do
    case "$l" in @*) ;; *) printf '%s\n' "$l" ;; esac
  done
}

# Runs one action on the server. Its standard input is $entrada. Stops with the server's own reason.
entrada=""
remoto() {
  local status linea que="" hacer="" sudo="" args="" a
  for a in "$@"; do args="$args '$a'"; done
  if [ "$login" != root ]; then
    if [ "$sudo_clave" = 1 ]; then sudo="sudo -k -S -p ''"; else sudo="sudo"; fi
  fi
  # Every action but the health check changes the server.
  if [ "$1" != comprobar ]; then en_marcha=1 cambios=1; fi
  queda="" nada=0
  set +e
  { if [ "$sudo_clave" = 1 ] && [ "$login" != root ]; then printf '%s\n' "$clave"; fi; printf '%s' "$entrada"; } \
    | conectar "$sudo bash '$rdir/remoto.sh' $args" 2> "$tmp/ssh.err" \
    | tee "$tmp/salida" | mostrar
  status=${PIPESTATUS[1]}
  set -e
  entrada=""
  while IFS= read -r linea; do
    case "$linea" in
      @HECHO\|*) anota "${linea#@HECHO|}" ;;
      @ESTADO\|*) queda=${linea#@ESTADO|} ;;
      @NADA) nada=1 ;;
      @MOTIVO\|*) linea=${linea#@MOTIVO|}; que=${linea%%|*}; hacer=${linea#*|} ;;
    esac
  done < "$tmp/salida"
  if [ "$status" = 0 ]; then en_marcha=0; return 0; fi
  # A reason from the server means the step ended there, so what it did is known.
  if [ -n "$que" ]; then en_marcha=0; parar "$que" "$hacer"; fi
  queda=""
  # 255 is ssh losing the server; 128 and up is ssh itself being killed here.
  [ "$status" != 255 ] && [ "$status" -lt 128 ] || parar "se ha cortado la conexión con el servidor" \
    "Vuelve a lanzar la misma orden en cuanto tengas conexión. Si el servidor sigue trabajando, te lo dirá."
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

# A dropped connection must never read as a wrong password or as an application that is down.
# 255 is ssh losing the server; 128 and up is ssh itself being killed here.
corte_si() {
  if [ "$1" = 255 ] || [ "$1" -ge 128 ]; then
    parar "se ha cortado la conexión con el servidor" "Comprueba tu conexión y vuelve a lanzar la misma orden."
  fi
}

pedir_clave_operador() {
  local intentos=0 r
  while :; do
    preguntar clave "Contraseña de operador en el servidor (no se ve)" 1 v_clave "Es la que elegiste al instalar; está en tu gestor de contraseñas."
    r=0
    printf '%s\n' "$clave" | conectar "sudo -k -S -p '' true" > /dev/null 2>&1 || r=$?
    [ "$r" != 0 ] || return 0
    corte_si "$r"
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
  local err
  err=$(tail -n 1 "$tmp/ssh.err")
  parar "no llego al servidor como $1 (${err:-no ha habido respuesta})" \
    "Comprueba la dirección, que el servidor está encendido (panel del proveedor) y que tienes internet. Si te ha pedido la frase de tu llave, contesta antes de 2 minutos."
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
  bien "tu ordenador puede hacerlo; no se instala nada en él"
  if [ "$ensayo" = 1 ]; then printf '  ENSAYO: solo se comprueba; no se cambiará nada en el servidor.\n'; fi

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
  bien "hay una versión publicada (${sha:0:7}, de $rama) y ha pasado sus pruebas automáticas"

  paso "Entrar en el servidor"
  if [ -z "$objetivo" ]; then
    preguntar objetivo "Dirección del servidor" 0 v_direccion "La que te dio el proveedor, sin https://."
  fi
  v_direccion "$objetivo" || parar "«$objetivo» no parece la dirección de un servidor" "Escríbela sin https:// ni barras."
  case "$objetivo" in *@*) usuario=${objetivo%@*}; direccion=${objetivo#*@} ;; *) direccion=$objetivo ;; esac
  preparar_agente
  if [ "$agente" = 1 ]; then
    printf '  Si tu llave tiene frase, se pide ahora y una sola vez: contesta antes de 2 minutos.\n'
  else
    printf '  Si te pide la frase de tu llave, contesta antes de 2 minutos; puede pedirla más de una vez.\n'
  fi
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
  bien "entro en el servidor como $login, con tu llave"

  local ip r=0
  ip=$(conectar 'echo "$SSH_CONNECTION"' < /dev/null | awk '{ print $3 }') || { corte_si $?; ip=""; }
  if [ "$login" != root ]; then
    conectar 'sudo -n true' < /dev/null > /dev/null 2>&1 || r=$?
    corte_si "$r"
    if [ "$r" != 0 ]; then
      sudo_clave=1
      pedir_clave_operador
    fi
  fi

  paso "El servidor sirve"
  r=0
  mirar_servidor mirar > "$tmp/hechos" || r=$?
  if [ "$r" != 0 ]; then
    corte_si "$r"
    local m
    m=$(sed -n 's/^@MOTIVO|//p' "$tmp/hechos")
    [ -z "$m" ] || parar "${m%%|*}" "${m#*|}"
    parar "no puedo revisar el servidor: $(tail -n 1 "$tmp/ssh.err")" "Comprueba que ese usuario es administrador del servidor y repite."
  fi
  local so ram disco modo version app="" book=""
  so=$(valor_de so) ram=$(valor_de ram) disco=$(valor_de disco) version=$(valor_de version)
  if [ "$so" != "ubuntu 24.04" ]; then
    local arreglo="Reinstálalo con Ubuntu 24.04 desde el panel del proveedor."
    [ -z "$(valor_de datos)" ] || arreglo="NO lo reinstales: tiene datos. Pide ayuda."
    parar "el servidor no es Ubuntu 24.04 (es: ${so:-desconocido})" "$arreglo"
  fi
  [ "${ram:-0}" -ge 3500000 ] || parar "el servidor tiene poca memoria" "Hacen falta 4 GB o más: cambia de plan."
  [ "${disco:-0}" -ge 8000000 ] || parar "quedan menos de 8 GB libres en el disco del servidor" "Libera espacio o amplía el disco y repite."
  # What is on the server decides: with an account or a venue there, it is an update, with its copy.
  if [ -n "$(valor_de cliente)$(valor_de pendiente)" ] ||
    { [ -n "$(valor_de env)" ] && [ -n "$(valor_de datos)" ] && [ -z "$(valor_de instalando)" ]; }; then
    modo=actualizar
  else
    modo=instalar
  fi
  if [ "$modo" = instalar ] && [ -n "$(valor_de puerto_ocupado)" ]; then
    parar "otro programa usa ya los puertos web (80 o 443)" "Usa un servidor vacío, o quita ese programa."
  fi
  if [ -n "$(valor_de env)" ]; then app=$(valor_de app) book=$(valor_de book); fi
  [ -z "$(valor_de ultimo)" ] || printf '  AVISO del último intento: %s.\n' "$(valor_de ultimo)"
  fallidas=$(valor_de fallidas)
  local volviendo
  volviendo=$(valor_de volviendo)
  if [ -z "$volviendo" ]; then avisar_fallidas
  elif [ -n "$fallidas" ]; then
    printf '  AVISO: hay una base de datos apartada de un intento fallido (%s), con datos de clientes. Termino primero la vuelta atrás; si después sigue ahí, pide ayuda para revisarla y borrarla.\n' "$fallidas"
  fi
  bien "Ubuntu 24.04, memoria y disco suficientes"
  if [ "$modo" = instalar ]; then
    bien "no hay cuentas ni locales en el servidor: se instala"
  else
    bien "ya hay una instalación (versión ${version:0:7})"
  fi

  local al_dia=0
  if [ "$modo" = actualizar ] && [ -z "$(valor_de pendiente)" ]; then
    r=0
    mirar_servidor comprobar "'$app'" "'$book'" 3 > "$tmp/salida" || r=$?
    corte_si "$r"
    if [ "$r" = 0 ]; then
      bien "la versión actual responde"
      [ "$version" != "$sha" ] || al_dia=1
    elif [ -n "$(valor_de adelante)" ] && [ "$version" != "$sha" ]; then
      printf '  AVISO: la versión actual no responde (se quedó así en el último intento). Le pongo la nueva, con copia antes.\n'
    elif [ -n "$(valor_de adelante)" ]; then
      parar "la versión del servidor no responde y todavía no hay una más nueva" "Vuelve a lanzar la orden cuando la haya; mientras, pide ayuda."
    else
      parar "la aplicación actual no responde: $(sed -n 's/^@MOTIVO|No responde: \([^|]*\).*/\1/p' "$tmp/salida")" \
        "No actualizo encima de un fallo. Reinicia el servidor desde su panel, espera 5 minutos y repite."
    fi
  elif [ -n "$volviendo" ]; then
    printf '  AVISO: quedó a medias una vuelta a la versión de antes; ahora se termina.\n'
  elif [ "$modo" = actualizar ]; then
    printf '  AVISO: quedó una actualización a medias; ahora se termina.\n'
  fi
  if [ "$al_dia" = 1 ]; then
    terminado=1
    printf '\nNada que hacer: el servidor ya tiene la última versión (%s) y responde.\n' "${sha:0:7}"
    avisar_fallidas
    return 0
  fi

  paso "Los nombres de dominio apuntan al servidor"
  if [ -z "$app" ]; then
    preguntar app "Dominio de la aplicación del personal (como app.example.com)" 0 v_dominio "Minúsculas, sin https:// ni barras."
    preguntar book "Dominio de las reservas de clientes (como book.example.com)" 0 v_dominio "Minúsculas, sin https:// ni barras."
  fi
  [ "$app" != "$book" ] || parar "los dos dominios son el mismo" "Usa dos nombres distintos."
  mirar_servidor dns "'$ip'" "'$app'" ${book:+"'$book'"} > "$tmp/salida" || {
    corte_si $?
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
    printf '  - Se pone al día Ubuntu y se crea el usuario operador (el que administrará el servidor).\n'
    printf '  - Se cierran todas las puertas del servidor menos tres: la de administrarlo (SSH) y las dos de la web.\n'
    printf '  - Ya no se podrá entrar como root (el usuario inicial): solo como operador y con tu llave.\n'
    printf '  - Se instala OpenCovers %s en %s y %s.\n' "${sha:0:7}" "$app" "$book"
    printf '  Si algo falla: no hay vuelta atrás automática en una instalación nueva; se arregla y se repite la orden.\n'
  elif [ -n "$volviendo" ]; then
    printf '  - Se termina de volver a la versión de antes, con sus datos. Para actualizar habrá que repetir la orden después.\n'
    printf '  - Hasta que acabe, puede que nadie pueda reservar.\n'
    printf '  Si algo falla: te lo dice, y al repetir la orden sigue desde donde se quede.\n'
  else
    if [ "$version" != "$sha" ]; then printf '  - La aplicación pasa de la versión %s a la %s.\n' "${version:0:7}" "${sha:0:7}"
    else printf '  - Se termina la actualización a la versión %s, que quedó a medias.\n' "${sha:0:7}"; fi
    printf '  - Durante unos minutos nadie puede reservar. Se hace una copia cifrada y se prueba a recuperarla.\n'
    printf '  Si algo falla: vuelve sola a la versión y a los datos de antes. Si no pudiera, te lo dice.\n'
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
    printf 'Guarda en tu gestor de contraseñas:\n'
    printf '  - La contraseña de operador que has elegido, y la de la cuenta que vas a crear.\n'
    printf '  - La configuración del servidor, que lleva claves creadas allí y sin ellas una copia no sirve del todo:\n'
    printf '    entra con  ssh operador@TU-SERVIDOR , ejecuta  sudo cat /srv/opencovers/.env.prod , copia todo\n'
    printf '    en una nota segura «OpenCovers configuración» y después escribe  clear.\n'
  elif [ "$version" = "$sha" ]; then
    printf 'La actualización a %s está terminada y responde.\n' "${sha:0:7}"
  else
    printf 'OpenCovers actualizado de %s a %s y respondiendo.\n' "${version:0:7}" "${sha:0:7}"
  fi
  if [ -z "$(valor_de fuera)" ]; then
    printf 'Falta: la copia automática fuera del servidor (docs/instalar.md, partes 4 a 6).\n'
  fi
  if [ -n "$(valor_de reinicio)" ]; then printf 'El servidor se reiniciará solo de madrugada para acabar una actualización.\n'; fi
  avisar_fallidas
}

# Said on every run while one is there: it holds guest data that erasure and retention do not reach.
fallidas=""
avisar_fallidas() {
  [ -z "$fallidas" ] || printf '  AVISO: en el servidor hay una base de datos apartada de un intento fallido (%s). Tiene datos de clientes: pide ayuda para revisarla y borrarla.\n' "$fallidas"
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
