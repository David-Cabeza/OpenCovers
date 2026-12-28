// Tests for scripts/instalar.sh. Run with `pnpm test:scripts`.
// The fake server is a directory (OC_RAIZ) and a stub `ssh` that runs each command here. docker, apt-get, sudo, curl,
// getent and friends are stubs that keep their state in files, so a step is broken by naming it in FAIL. The script and
// the real env-prod-init.sh run unchanged.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const script = join(root, "scripts/instalar.sh");
const work = mkdtempSync(join(tmpdir(), "instalar-test-"));
test.after(() => rmSync(work, { recursive: true, force: true }));

const BLOQUEO = generateKeyPairSync("x25519").publicKey.export({ type: "spki", format: "der" }).toString("base64");
const COPIA = `age1${"q".repeat(58)}`;
// The right shape, and `age` refuses it: a letter was changed.
const COPIA_MAL = `age1${"x".repeat(58)}`;
const RESEND = "re_secreto_de_prueba_123";
const CLAVE = "una clave larga de operador";
const APP = "app.ejemplo.test";
const BOOK = "book.ejemplo.test";

// Every stub starts with this: `falla x` is true when FAIL names x.
const head = `#!/usr/bin/env bash
falla() { case ",$FAIL," in *",$1,"*) return 0 ;; esac; return 1; }
`;
// A program that ends well and does nothing, as an empty one does. Its names in FAIL are `mudo-STEP`.
const real = (name) => spawnSync("bash", ["-c", `type -P ${name}`], { encoding: "utf8" }).stdout.trim();

const stubs = {
  ssh: `${head}
quien=""
while [ $# -gt 0 ]; do
  case "$1" in
    -O) exit 0 ;;
    -o) [ "$2" != LogLevel=DEBUG1 ] || di_donde=1; shift 2 ;;
    *) quien=$1; shift; break ;;
  esac
done
echo "ssh $quien $*" >> "$EST/argv.log"
user=\${quien%@*}
if [ -n "$di_donde" ]; then
  vista=203.0.113.2; ! falla nat-ciego || vista=10.0.0.2
  echo "debug1: Connecting to \${quien#*@} [$vista] port 22." >&2
fi
[ -n "\${CORTE:-}" ] && case "$*" in *"$CORTE"*) exit 255 ;; esac
falla red && { echo "ssh: connect to host x port 22: Connection timed out" >&2; exit 255; }
falla huella && { echo "REMOTE HOST IDENTIFICATION HAS CHANGED" >&2; exit 255; }
falla sin-ana && [ "$user" = ana ] && { echo "Permission denied (publickey)." >&2; exit 255; }
falla llave-ajena && [ "$user" = operador ] && { echo "Permission denied (publickey)." >&2; exit 255; }
falla llave && { echo "Permission denied (publickey)." >&2; exit 255; }
[ "$user" = root ] && [ -f "$EST/root_cerrado" ] && { echo "Permission denied (publickey)." >&2; exit 255; }
[ "$user" = operador ] && { [ ! -f "$EST/usuario" ] || falla operador; } && { echo "Permission denied (publickey)." >&2; exit 255; }
# Somebody puts another version by hand between the build and the update.
if falla otra-a-mano && [[ "$*" == *"'actualizar'"* ]]; then
  git -C "$OC_RAIZ/srv/opencovers" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -q --allow-empty -m otra
fi
if falla "corte" && [[ "$*" == *"'actualizar'"* ]]; then
  SSH_USER=$user SSH_CONNECTION="198.51.100.9 1 203.0.113.2 22" bash -c "$*" > "$EST/perdido" 2>&1
  exit 255
fi
falla tmp-lleno && [[ "$*" == "mktemp -d "* ]] && { echo "mktemp: failed to create directory: No space left on device" >&2; exit 1; }
if falla sin-age; then
  command() { case "$*" in "-v age"*) [ -f "$EST/age" ] || return 1 ;; esac; builtin command "$@"; }
  export -f command
fi
SSH_USER=$user SSH_CONNECTION="198.51.100.9 1 203.0.113.2 22" exec bash -c "$*"
`,
  sudo: `${head}
[ "$1" = -n ] && exit 1
pide=0
while :; do
  case "$1" in -k) shift ;; -S) pide=1; shift ;; -p) shift 2 ;; *) break ;; esac
done
if [ "$pide" = 1 ]; then
  IFS= read -r pw
  [ "$pw" = "$(cat "$EST/usuario" 2>/dev/null)" ] || { echo "Sorry, try again." >&2; exit 1; }
fi
SUDO_USER=$SSH_USER exec "$@"
`,
  curl: `${head}
url=""
for a in "$@"; do case "$a" in http*) url=$a ;; esac; done
echo "curl $*" >> "$EST/argv.log"
salida="" con_codigo=0 antes=""
for a in "$@"; do [ "$antes" != -o ] || salida=$a; [ "$a" != -w ] || con_codigo=1; antes=$a; done
# What api.github.com answers: CODE, then the body in the file of -o. The releases are the tags of the repository.
github() {
  if [ -n "$salida" ]; then printf '%s' "\${2:-}" > "$salida"; fi
  [ "$con_codigo" = 0 ] || printf '%s' "$1"
  [ "$1" != 000 ] || exit 7
  [ "$1" = 200 ] || [ "$con_codigo" = 1 ] || exit 22
  exit "\${3:-0}"
}
publicaciones() {
  local t coma="" borrador
  printf '['
  falla sin-versiones || for t in $(git -C "$REPO" for-each-ref --sort=-creatordate --format='%(refname:short)' refs/tags); do
    borrador=false; ! grep -qsx "$t" "$EST/borradores" || borrador=true
    printf '%s\\n  {\\n    "tag_name": "%s",\\n    "name": "%s",\\n    "draft": %s,\\n    "prerelease": true,\\n    "body": "mentions \\\\"tag_name\\\\": \\\\"v99.0.0\\\\""\\n  }' "$coma" "$t" "$t" "$borrador"
    coma=,
  done
  printf '\\n]\\n'
}
case "$url" in
  https://api.github.com/*)
    falla github-mudo && github 000
    falla version && github 000
    falla limite && github 403 '{"message":"API rate limit exceeded"}'
    falla github-roto && github 503
    case "$url" in
      */check-runs\?*)
        falla ci-red && github 000
        falla pruebas-cortadas && github 200 '{ "total_count": 2, "check_runs": [ { "name": "test", "conclusion": "success" }' 18
        falla pruebas-vacias && github 200 ''
        falla pruebas-a-medias && github 200 '{ "total_count": 2, "check_runs": [ { "name": "test", "conclusion": "success" }'
        c='"success"'
        falla ci-rojo && c='"failure"'
        falla ci-pendiente && c=null
        falla ci-sin && github 200 '{ "total_count": 0, "check_runs": [] }'
        github 200 "$(printf '{ "total_count": 1, "check_runs": [ { "name": "test", "conclusion": %s } ] }' "$c")" ;;
      */releases\?*)
        # Cut: the transfer fails. Half: an answer with no length that ends early, right after a closing bracket, which
        # no program can tell from a whole one. Neither holds a higher number.
        falla lista-cortada && github 200 '[ { "tag_name": "v0.4.0", "draft": false,' 18
        falla lista-a-medias && github 200 '[ { "tag_name": "v0.4.0", "draft": false, "assets": []'
        falla lista-vacia && github 200 ''
        github 200 "$(publicaciones)" ;;
      */commits/tags/* | */commits/heads/*)
        ref=\${url##*/commits/}; sha=$(git -C "$REPO" rev-parse "refs/$ref^{commit}")
        falla etiqueta-cortada && github 200 "\${sha:0:20}" 18
        github 200 "$sha" ;;
      */contents/*) falla sin-instalador && github 404; github 200 '{}' ;;
      *) github 404 ;;
    esac ;;
esac
nueva() { grep -qs nueva "$EST/corre-$1"; }
# What the web server answers: CODE TYPE BODY. The script asks for the first two with -w.
di() { case "$*" in *"$1"*) ;; esac; codigo=$1 tipo=$2 cuerpo=\${3:-}; }
if [ ! -f "$EST/corre-web" ] || falla https || { falla https-nueva && nueva web; }; then exit 7; fi
case "$url" in
  */health) di 200 application/json ;;
  */favicon.ico) di 204 ""; falla reservas && codigo=502 ;;
  */assets/*) di 200 text/javascript ;;
  */api/auth/get-session) di 200 application/json ;;
  */v1/venues) di 401 application/json; falla ruta-nueva && nueva web && di 200 text/html ;;
  */r) di 200 text/html ;;
  */w/embed.js) di 200 application/javascript ;;
  */v1/public/*) di 404 application/json ;;
  *) di 200 text/html '<script src="/assets/app.js">'; falla pantalla && codigo=502 ;;
esac
bytes=100
case "$codigo $url" in 204*) bytes=0 ;; *assets*) falla pantalla-vacia && nueva web && bytes=0 ;; esac
case " $* " in *" -w "*) printf '%s %s %s' "$codigo" "$bytes" "$tipo" ;; *) printf '%s' "$cuerpo" ;; esac
`,
  wget: `${head}
url="" salida=""
antes=""
for a in "$@"; do case "$a" in http*) url=$a ;; esac; [ "$antes" != -O ] || salida=$a; antes=$a; done
r=0
codigo=$(curl -o "$salida" -w '%{http_code}' "$url") || r=$?
[ "$codigo" != 000 ] || { echo "wget: unable to resolve host address" >&2; exit 4; }
echo "  HTTP/1.1 $codigo X" >&2
[ "$codigo" = 200 ] || exit 8
[ "$r" = 0 ] || exit 4
`,
  // The database server is $EST/db, one folder per database: `filas` (one line per row; the last \`ajuste=\` is the
  // setting), `migraciones`, `comentario`, and `solo_lectura` when it refuses writes. An image is a file that says which
  // version built it, and `corre-api` and `corre-web` say which one runs.
  docker: `${head}
echo "docker $*" >> "$EST/argv.log"
base="$EST/db"
nd=$(($(cat "$EST/nd" 2>/dev/null || echo 0) + 1)); echo "$nd" > "$EST/nd"
# Somebody outside books and changes a setting at every single step, whatever the script believes is closed. The
# database decides: it takes the write or it refuses it.
if [ -n "$FUERA" ] && [ -d "$base/opencovers" ] && [ ! -f "$base/opencovers/solo_lectura" ]; then
  printf 'reserva-%s\\najuste=%s\\n' "$FUERA$nd" "$FUERA$nd" >> "$base/opencovers/filas"
  printf 'reserva-%s\\n' "$FUERA$nd" >> "$EST/aceptadas"; echo "ajuste=$FUERA$nd" > "$EST/ajuste"
fi
# The power goes: everything of the script's on the server dies at once.
apagon() {
  p=$PPID mata=""
  while [ "$p" -gt 1 ]; do
    case "$(ps -o command= -p "$p")" in *remoto.sh*) mata="$mata $p" ;; esac
    p=$(ps -o ppid= -p "$p" | tr -d ' ')
  done
  if [ -n "$mata" ]; then touch "$EST/sin_luz"; kill "-\${SENAL:-9}" $mata; exit 1; fi
}
[ "$nd" != "\${LUZ:-}" ] || apagon
version_de() { cat "$EST/img/$1" 2>/dev/null; }
falla mudo-docker && exit 0
case "$1 $2" in
  "volume ls") falla docker-mudo && exit 1; echo "DRIVER    VOLUME NAME"; [ -d "$base/opencovers" ] || [ -d "$base/opencovers_antes" ] && echo "local     opencovers_pgdata"; exit 0 ;;
  "image rm") if falla luz-al-final && [[ "$*" == *opencovers-antes* ]]; then apagon; fi; shift 2; for i in "$@"; do rm -f "$EST/img/$i"; done; exit 0 ;;
  "image inspect") [ "$5" != postgres:16 ] || { falla sin-postgres || echo postgres; }; version_de "$5"; exit 0 ;;
  "compose version") exit 0 ;;
esac
case "$1" in
  inspect) cat "$EST/corre-\${4#id-}"; exit 0 ;;
  builder) exit 0 ;;
  manifest) falla sin-registro || echo '"schemaVersion": 2'; exit 0 ;;
  ps)
    if [[ "$*" == *Label* ]]; then
      echo "|cache|127.0.0.1:6379->6379/tcp"; echo "|suelto|80/tcp"
      [ ! -f "$EST/corre-web" ] || echo "opencovers|opencovers-web-1|0.0.0.0:80->80/tcp, [::]:80->80/tcp"
      falla web-docker && echo "|mi-web|0.0.0.0:80->80/tcp, [::]:80->80/tcp"
      falla web-local && echo "|proxy|127.0.0.1:443->443/tcp"
      falla otro-puerto && echo "panel|panel-1|0.0.0.0:9000->9000/tcp"
      exit 0
    fi
    falla mudo-ps || { echo NAMES; for i in api web; do [ ! -f "$EST/creado-$i" ] || echo "opencovers-$i-1"; done; }; exit 0 ;;
  tag) falla etiquetar && exit 1; falla mudo-etiquetar && exit 0; [ -f "$EST/img/$2" ] || exit 1; cp "$EST/img/$2" "$EST/img/$3"; exit 0 ;;
esac
shift
proyecto=opencovers
while :; do
  case "$1" in
    -p) proyecto=$2; shift 2 ;;
    -f) case "$2" in *compose.prod.yaml) compose=$2 ;; *) extra=$2 ;; esac; shift 2 ;;
    --env-file) shift 2 ;;
    *) break ;;
  esac
done
app=\${compose%/compose.prod.yaml}
renombra() { [ -d "$base/$1" ] && [ ! -d "$base/$2" ] || exit 1; mv "$base/$1" "$base/$2"; }
case "$1" in
  build)
    if [ "$2" = --no-cache ]; then shift; touch "$EST/desde-cero"; fi
    if [ "$proyecto" = opencovers ]; then falla construir && exit 1; else falla construir-nueva && exit 1; fi
    falla mudo-construir && [ "$proyecto" != opencovers ] && exit 0
    mkdir -p "$EST/img"; paste -d' ' "$app/version.txt" "$app/migraciones.txt" > "$EST/img/$proyecto-$2"
    # What a power cut leaves in the cache: an image whose programs are empty, under the right name.
    if { falla cache-rota && [ ! -f "$EST/desde-cero" ]; } || { falla imagen-rota && [ "$proyecto" != opencovers ]; }; then echo "vacia vacia" > "$EST/img/$proyecto-$2"; fi ;;
  run)
    # The version says which database it is on, and that is the one it touches. One migration drops the waiting list.
    b=$(sed -n 's|.*5432/||p' "$extra")
    [ -d "$base/$b" ] || exit 1
    [ "$(version_de opencovers-api)" != "vacia vacia" ] || exit 0
    case "$*" in
      *db:migrate)
        falla migrar && exit 1; falla mudo-migrar && exit 0
        version_de opencovers-api | cut -d' ' -f2 > "$base/$b/migraciones"
        ! grep -q sin-espera "$base/$b/migraciones" || { grep -v '^espera-' "$base/$b/filas" > "$EST/f"; mv "$EST/f" "$base/$b/filas"; }
        echo "migrations applied"; echo "migrate: done, the database is at $(sed 's/[^0-9].*//' "$base/$b/migraciones")" ;;
      *"db:try-booking $b") falla mudo-reserva && exit 0; echo reserva-de-prueba >> "$base/$b/filas"; falla reserva-nueva && exit 1; echo "try-booking: 1 booking saved" ;;
      *) exit 1 ;;
    esac ;;
  up)
    case " $* " in
      *" db ") falla base && exit 1; falla sin-postgres && exit 1; falla base-bucle && [ ! -f "$EST/reiniciada" ] && exit 1; [ -d "$base" ] && ls "$base" | grep -q . || { mkdir -p "$base/opencovers"; echo primera > "$base/opencovers/filas"; echo 0 > "$base/opencovers/migraciones"; } ;;
      *" api ")
        falla arrancar && exit 1
        falla mudo-arrancar && exit 0; falla mudo-api && grep -q nueva "$EST/img/opencovers-api" && exit 0
        rm -f "$EST/corre-api"; touch "$EST/creado-api"
        [ -f "$EST/img/opencovers-api" ] && [ "$(version_de opencovers-api)" != "vacia vacia" ] || exit 1
        ls "$base" | grep -q . || { mkdir -p "$base/opencovers"; echo primera > "$base/opencovers/filas"; echo 0 > "$base/opencovers/migraciones"; }
        [ -d "$base/opencovers" ] || exit 1
        read -r v esquema < "$EST/img/opencovers-api"
        if [ "$(cat "$base/opencovers/migraciones")" != "$esquema" ]; then
          [ ! -f "$base/opencovers/solo_lectura" ] || exit 1
          echo "$esquema" > "$base/opencovers/migraciones"
        fi
        if falla api-nueva && [ "$v" = nueva ]; then exit 1; fi
        cp "$EST/img/opencovers-api" "$EST/corre-api" ;;
      *) falla web && exit 1
        rm -f "$EST/corre-web"; touch "$EST/creado-web"
        if falla web-nueva && grep -q nueva "$EST/img/opencovers-web"; then exit 1; fi
        cp "$EST/img/opencovers-web" "$EST/corre-web" ;;
    esac ;;
  stop) falla parar && exit 1; falla mudo-parar && exit 0; shift; for i in "$@"; do rm -f "$EST/corre-$i"; done ;;
  restart) touch "$EST/reiniciada" ;;
  config) echo postgres:16 ;;
  ps) [ ! -f "$EST/corre-$3" ] || echo "id-$3" ;;
  exec)
    case "$3" in
      api)
        falla salud && exit 1
        [ -f "$EST/corre-api" ] || exit 1
        # /health/ready of a database that refuses writes is an error, and an old version has no such address.
        [ ! -f "$base/opencovers/solo_lectura" ] || exit 1
        if falla sin-ready; then
          node -e "globalThis.fetch = async (u) => (u.endsWith('/health') ? { status: 200, json: async () => ({ ok: true }) } : { status: 404, json: async () => ({ error: 'x' }) }); $6"
          exit
        fi
        falla mudo-lista || echo lista ;;
      db)
        d="" q=""
        shift 3
        while [ $# -gt 0 ]; do case "$1" in -d) d=$2; shift 2 ;; -c) q=$2; shift 2 ;; *) shift ;; esac; done
        falla sin-leer && exit 2
        falla mudo-psql && exit 0
        falla sin-leer-abierta && [ -f "$EST/corre-web" ] && exit 2
        if falla sin-leer-una && [ ! -f "$EST/leida" ]; then touch "$EST/leida"; exit 2; fi
        [ "$d" = postgres ] || [ -d "$base/$d" ] || { echo "FATAL: database $d does not exist" >&2; exit 2; }
        case "$q" in
          PGPASSWORD*) falla sin-entrada && exit 2; echo 1 ;;
          "WITH b AS"*)
            nuestra=0 cerrada=0
            [ "$(cat "$base/opencovers/comentario" 2>/dev/null)" != "OpenCovers update copy" ] || nuestra=1
            [ ! -f "$base/opencovers/solo_lectura" ] || cerrada=1
            if [ ! -d "$base/opencovers_antes" ]; then [ -d "$base/opencovers" ] && echo normal || echo dudosa
            elif [ ! -d "$base/opencovers" ] || [ $nuestra$cerrada = 11 ]; then echo a-medias
            elif [ $nuestra = 1 ]; then echo abierta
            else echo dudosa; fi ;;
          *pg_terminate_backend*) ;;
          *opencovers_prueba_de_escritura*) falla sin-escribir && exit 1; falla mudo-guarda && exit 0; [ ! -f "$base/$d/solo_lectura" ] || exit 1; echo 2000 ;;
          "SHOW default_transaction_read_only") [ -f "$base/$d/solo_lectura" ] && echo on || echo off ;;
          *string_agg*) (cd "$base" && ls -d opencovers opencovers_antes opencovers_nueva 2> /dev/null) | tr '\\n' ' ' | sed 's/ $//' ;;
          "SELECT oid FROM"*) n=\${q##*datname = \\'}; ls -di "$base/\${n%\\'}" | awk '{ print $1 }' ;;
          "CREATE DATABASE"*) falla plantilla && exit 1; falla mudo-plantilla && exit 0; set -- $q; [ ! -e "$base/$3" ] && cp -R "$base/$5" "$base/$3" ;;
          *shobj_description*) cat "$base/opencovers_antes/comentario" ;;
          *"FROM pg_database"*) n=\${q##*datname = \\'}; [ -d "$base/\${n%\\'}" ] && echo 1 || echo 0 ;;
          *pg_database_size*) echo 1000 ;;
          *"DROP DATABASE"*) set -- $q; falla borrar || rm -rf "\${base:?}/\${5:?}" ;;
          ALTER*)
            falla abrir && [[ "$q" == *RESET* ]] && exit 1
            falla mudo-abrir && [[ "$q" == *RESET* ]] && exit 0
            falla mudo-cerrar && [[ "$q" == *"read_only = on"* ]] && exit 0
            falla mudo-apartar && [[ "$q" == "ALTER DATABASE opencovers RENAME TO opencovers_antes"* ]] && exit 0
            falla mudo-poner && [[ "$q" == "ALTER DATABASE opencovers_nueva RENAME TO opencovers"* ]] && exit 0
            falla mudo-volver && [[ "$q" == *"opencovers_antes RENAME TO opencovers"* ]] && exit 0
            while IFS= read -r orden; do
              set -- $orden
              case "$orden" in
                *"RENAME TO"*) falla renombrar && [ "$3" = opencovers ] && [ "$6" = opencovers_antes ] && exit 1; renombra "$3" "$6" ;;
                *"SET default_transaction_read_only = on"*) touch "$base/$3/solo_lectura" ;;
                *"RESET default_transaction_read_only"*) rm -f "$base/$3/solo_lectura" ;;
                *"COMMENT ON DATABASE"*) n=$4; shift 5; t="$*"; t=\${t#\\'}; echo "\${t%\\'}" > "$base/$n/comentario" ;;
              esac
            done <<< "\${q//; /$'\\n'}"
            if falla luz-al-abrir && [[ "$q" == *RESET* ]]; then apagon; fi ;;
          *to_regclass*) echo t ;;
          *'EXISTS (SELECT 1 FROM public.'*) touch "$EST/base-leida"; [ -f "$EST/cuentas" ] && echo t || echo f ;;
          *query_to_xml*) cat "$base/$d/filas"; if falla filas && [ "$d" = opencovers_nueva ]; then echo otra; fi ;;
        esac ;;
    esac ;;
esac
exit 0
`,
  "apt-get": `${head}falla apt && exit 100; case "$*" in *" install age") touch "$EST/age" ;; esac; exit 0\n`,
  // Like the real one, it refuses a file that is missing, holds no key, or holds one line that is not a key.
  age: `${head}
[ "$1" = -R ] && [ -f "$2" ] || { echo "age: error: failed to open recipient file" >&2; exit 1; }
claves=$(grep -vE '^(#|$)' "$2") || { echo "age: error: no recipients found" >&2; exit 1; }
! grep -qvE '^age1[0-9a-z]+$' <<< "$claves" && ! grep -q '^age1x*$' <<< "$claves" || { echo "age: error: malformed recipient" >&2; exit 1; }
falla mudo-age || echo age-encryption.org/v1
`,
  git: `${head}
falla mudo-colocar && [[ " $* " == *" checkout "* ]] && exit 0
exec ${real("git")} "$@"
`,
  tar: `${head}
falla mudo-tar && { cat > /dev/null; exit 0; }
exec ${real("tar")} "$@"
`,
  sync: `${head}exit 0\n`,
  dpkg: `${head}exit 0\n`,
  getent: `${head}
if [ "$1" = ahostsv4 ]; then
  falla dns-falta && exit 2
  if falla dns; then echo "192.0.2.7 STREAM $2"; elif falla dns-privada; then echo "10.0.0.2 STREAM $2"; else echo "203.0.113.2 STREAM $2"; fi
elif [ "$1" = passwd ]; then
  echo "$2:x:0:0::$OC_RAIZ/home-$2:/bin/bash"
else
  if falla aaaa; then echo "2001:db8::1 STREAM $2"; else echo "::ffff:203.0.113.2 STREAM $2"; fi
fi
`,
  // Behind a provider's NAT the server only knows its private address.
  hostname: `${head}if falla nat || falla nat-ciego; then echo "10.0.0.2 172.17.0.1 "; else echo "203.0.113.2 172.17.0.1 "; fi\n`,
  // What a new Ubuntu 24.04 of a provider listens on, and then what each case adds.
  ss: `${head}
echo 'udp UNCONN 0 0 127.0.0.54:53 0.0.0.0:* users:(("systemd-resolve",pid=2,fd=16))'
echo 'udp UNCONN 0 0 203.0.113.2%eth0:68 0.0.0.0:* users:(("systemd-network",pid=3,fd=17))'
echo 'udp UNCONN 0 0 [fe80::1]%eth0:546 [::]:* users:(("systemd-network",pid=3,fd=18))'
echo 'udp UNCONN 0 0 0.0.0.0:111 0.0.0.0:* users:(("rpcbind",pid=4,fd=5),("systemd",pid=1,fd=60))'
echo 'tcp LISTEN 0 4096 127.0.0.53%lo:53 0.0.0.0:* users:(("systemd-resolve",pid=2,fd=15))'
echo 'tcp LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=5,fd=3),("systemd",pid=1,fd=61))'
echo 'tcp LISTEN 0 4096 [::]:2222 [::]:* users:(("sshd",pid=5,fd=4),("systemd",pid=1,fd=62))'
echo 'tcp LISTEN 0 4096 127.0.0.1:5432 0.0.0.0:* users:(("postgres",pid=6,fd=6))'
echo 'tcp LISTEN 0 100 [::ffff:127.0.0.1]:8005 *:* users:(("java",pid=6,fd=6))'
echo 'tcp LISTEN 0 4096 [::1]:631 [::]:* users:(("cupsd",pid=6,fd=6))'
falla puertos && echo 'tcp LISTEN 0 1 0.0.0.0:80 0.0.0.0:* users:(("apache2",pid=7,fd=4))'
falla puerto-dentro && echo 'tcp LISTEN 0 1 127.0.0.1:443 0.0.0.0:* users:(("haproxy",pid=7,fd=4))'
falla puerto-dentro-80 && echo 'tcp LISTEN 0 1 [::1]:80 [::]:* users:(("nginx",pid=7,fd=4))'
falla ssh-443 && echo 'tcp LISTEN 0 128 0.0.0.0:443 0.0.0.0:* users:(("sshd",pid=5,fd=5),("systemd",pid=1,fd=63))'
falla ssh-443-systemd && echo 'tcp LISTEN 0 128 [::]:443 [::]:* users:(("systemd",pid=1,fd=63),("sshd",pid=5,fd=5))'
falla tunel-80 && echo 'tcp LISTEN 0 128 127.0.0.1:80 0.0.0.0:* users:(("sshd",pid=12,fd=9))'
falla puerto-8080 && echo 'tcp LISTEN 0 1 *:8080 *:* users:(("python3",pid=7,fd=4))'
falla puerto-panel && echo 'tcp LISTEN 0 1 [::]:9090 [::]:* users:(("systemd",pid=1,fd=70))'
falla avahi && echo 'udp UNCONN 0 0 0.0.0.0:5353 0.0.0.0:* users:(("avahi-daemon",pid=9,fd=12))' && echo 'udp UNCONN 0 0 0.0.0.0:46754 0.0.0.0:* users:(("avahi-daemon",pid=9,fd=14))'
falla puerto-udp && echo 'udp UNCONN 0 0 0.0.0.0:51820 0.0.0.0:*'
if falla web-docker || [ -f "$EST/corre-web" ]; then echo 'tcp LISTEN 0 1 0.0.0.0:80 0.0.0.0:* users:(("docker-proxy",pid=8,fd=7))'; fi
exit 0
`,
  // The packages of the server. Ubuntu's Docker owns the program unless something else put it.
  "dpkg-query": `${head}
if [ "$1" = -S ]; then falla docker-suelto && { echo "dpkg-query: no path found" >&2; exit 1; }; echo "docker.io: /usr/bin/docker"; exit 0; fi
echo "un  docker-ce"; echo "rc  docker-ce-cli"
falla docker-ce && echo "ii  containerd.io"
exit 0
`,
  "ssh-keygen": `${head}[ "$1 $2" = "-l -f" ] && grep -qs '^\\(command=.* \\)*ssh-' "$3"\n`,
  systemctl: `${head}
echo "systemctl $*" >> "$EST/argv.log"
falla mudo-systemctl && exit 0
case "$1" in enable) shift 2; touch "$EST/unidad-$1" ;; is-enabled) if [ -f "$EST/unidad-$2" ]; then echo enabled; else echo disabled; exit 1; fi ;; esac
`,
  flock: `${head}falla ocupado && exit 1; exit 0\n`,
  "ssh-add": `${head}exit 2\n`,
  "ssh-agent": `${head}[ "$1" = -k ] && exit 0; echo 'SSH_AGENT_PID=1; export SSH_AGENT_PID;'\n`,
  df: `${head}
if falla disco; then printf 'h\\nx 1 1 1000 1%% /\\n'; else printf 'h\\nx 1 1 50000000 1%% /\\n'; fi
`,
  "age-keygen": `${head}
falla mudo-llave && exit 0
if [ "$1" = -y ]; then echo age1efimera; else falla llave-efimera && exit 1; echo "$2" >> "$EST/llaves-hechas"; echo AGE-SECRET-KEY-PRUEBA > "$2"; fi
`,
};

// The scripts of the version being installed, as far as the fake server needs them.
const serverSetup = `${head}
falla preparar && { echo "ERROR: no hay sitio" >&2; exit 1; }
falla mudo-preparar && exit 0
pw=""
if [ ! -t 0 ]; then IFS= read -r pw || true; fi
[ -z "$pw" ] || printf '%s\\n' "$pw" > "$EST/usuario"
if [ "\${SUDO_USER:-}" = operador ]; then
  falla mudo-repaso && exit 0
  falla repaso && { echo "  MAL   cortafuegos: falta el puerto 443"; exit 1; }
  touch "$EST/root_cerrado"
  echo "Todo bien."
else
  mkdir -p "$OC_RAIZ/home-operador/.ssh"; cp "$OC_RAIZ/home-\${SUDO_USER:-root}/.ssh/authorized_keys" "$OC_RAIZ/home-operador/.ssh/"
  echo "Preparado, menos ese paso."
fi
`;
// Says that the images are the version of FOLDER only when they are.
const checkImagesSh = `${head}
falla mudo-huellas && exit 0
for i in "$2" "$3"; do
  [ "$(cat "$EST/img/$i" 2> /dev/null)" = "$(paste -d' ' "$1/version.txt" "$1/migraciones.txt")" ] || { echo "check-images: ERROR: $i" >&2; exit 1; }
done
echo "check-images: 7 files are the ones of this version"
`;
const backupSh = `${head}
echo "$BACKUP_MARK" >> "$EST/marca"
falla copia && exit 1
falla mudo-copia && exit 0
while getopts "f:e:r:d:" o; do case "$o" in d) dir=$OPTARG ;; r) cp "$OPTARG" "$EST/destinatarios" ;; esac; done
f="$dir/opencovers-$RANDOM$RANDOM.dump.age"
{ echo age-encryption.org/v1; grep '^age1' "$EST/destinatarios" | sed 's/.*/-> X25519/' | if falla sin-dueno; then tail -n 1; else cat; fi; echo "--- mac"; cat "$EST/db/$DB_NAME/filas"; } > "$f"
echo "2026 backup: wrote $f (400 bytes)"
`;
const restoreSh = `${head}
falla restaurar && exit 1
falla mudo-restaurar && exit 0
while getopts "f:e:k:i:n:" o; do case "$o" in n) n=$OPTARG ;; i) i=$OPTARG ;; esac; done
mkdir "$EST/db/$n" && sed '1,/^---/d' "$i" > "$EST/db/$n/filas" && cp "$EST/db/opencovers_antes/migraciones" "$EST/db/$n/migraciones"
`;

// Every sentence of the script that says that there is no data, or that speaks of reinstalling or starting over. The
// script never says that there is no data without having read the database in that same run, and an order to reinstall
// always comes after who must not do it: a restored copy can be in a database that the script does not look at.
//   read       only after reading the database in that run
//   condition  only after the condition, in the same line
//   safe       says not to do it, or is about something else
const frases = {
  "la aplicación todavía no tiene cuentas ni restaurantes": "read",
  "que no tenía cuentas ni locales": "read",
  "empieza de cero: reinstala Ubuntu 24.04": "condition",
  "reinstálalo con Ubuntu 24.04": "condition",
  "No reinstales ni borres nada. Pide ayuda": "safe",
  "No borres ni reinstales nada": "safe",
  "NO lo reinstales: tiene tus datos": "safe",
  "Si lo has reinstalado tú, es normal": "safe",
  "usa uno vacío, o pide ayuda": "safe",
  "Lo construyo otra vez desde cero": "safe",
};

const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const executable = (file, body) => {
  writeFileSync(file, body);
  chmodSync(file, 0o755);
};

const bin = join(work, "bin");
mkdirSync(bin);
for (const [name, body] of Object.entries(stubs)) executable(join(bin, name), body);

const migrationsOf = (repo, name) => {
  writeFileSync(join(repo, "migraciones.txt"), `${name}\n`);
  const entries = [{ idx: 0, when: 9, tag: "first" }, { idx: 1, when: Number.parseInt(name, 10), tag: "last" }];
  writeFileSync(join(repo, "apps/api/migrations/meta/_journal.json"), JSON.stringify({ entries }, null, 2));
};

let n = 0;
/** A new server, or a copy of the one given. */
function server(like) {
  const dir = join(work, `s${++n}`);
  const repo = join(dir, "repo");
  const raiz = join(dir, "raiz");
  const est = join(dir, "estado");
  if (like) {
    cpSync(like.dir, dir, { recursive: true });
    git(join(raiz, "srv/opencovers"), "remote", "set-url", "origin", repo);
  } else {
    for (const d of [join(repo, "scripts"), join(raiz, "etc"), join(raiz, "home-root/.ssh"), join(raiz, "home-ana/.ssh"), join(raiz, "proc"), join(raiz, "var"), join(est, "db"), join(dir, "aqui")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(raiz, "etc/os-release"), 'ID=ubuntu\nVERSION_ID="24.04"\n');
    writeFileSync(join(raiz, "proc/meminfo"), "MemTotal:        8000000 kB\n");
    writeFileSync(join(est, "argv.log"), "");
    for (const who of ["root", "ana"]) writeFileSync(join(raiz, `home-${who}/.ssh/authorized_keys`), "ssh-ed25519 AAAA llave\n");
    git(repo, "init", "-q", "-b", "main");
    copyFileSync(join(root, ".env.prod.example"), join(repo, ".env.prod.example"));
    const init = readFileSync(join(root, "scripts/env-prod-init.sh"), "utf8");
    writeFileSync(join(repo, "scripts/env-prod-init.sh"), init.replace("\n", '\n[[ ",$FAIL," != *,mudo-config,* ]] || exit 0\n'));
    writeFileSync(join(repo, "scripts/server-setup.sh"), serverSetup);
    writeFileSync(join(repo, "scripts/backup.sh"), backupSh);
    writeFileSync(join(repo, "scripts/restore.sh"), restoreSh);
    writeFileSync(join(repo, "scripts/check-images.sh"), checkImagesSh);
    writeFileSync(join(repo, "compose.prod.yaml"), "services: {}\n");
    mkdirSync(join(repo, "apps/api/migrations/meta"), { recursive: true });
    writeFileSync(join(repo, "version.txt"), "1\n");
    migrationsOf(repo, "70");
    writeFileSync(join(repo, ".gitignore"), ".env.prod\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "one");
    git(repo, "tag", "v0.4.0");
  }

  /** A commit of `main` that nobody has published. */
  const commit = (migraciones = "71", name = "nueva") => {
    writeFileSync(join(repo, "version.txt"), `${name}\n`);
    migrationsOf(repo, migraciones);
    git(repo, "commit", "-q", "--allow-empty", "-am", "two");
    return git(repo, "rev-parse", "HEAD");
  };
  const release = (migraciones, name, tag) => {
    const sha = commit(migraciones, name);
    const patches = git(repo, "tag", "-l", "v0.4.*").split("\n").map((t) => Number(t.split(".")[2]));
    git(repo, "tag", tag ?? `v0.4.${Math.max(...patches) + 1}`);
    return sha;
  };
  const options = ({ fail = "", env = {} }) => ({
    cwd: join(dir, "aqui"),
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      OPENCOVERS_REPO: repo,
      OC_RAIZ: raiz,
      OC_SEGUNDOS: "0",
      OC_ESPERA: "0",
      FUERA: "",
      EST: est,
      REPO: repo,
      FAIL: fail,
      ...env,
    },
  });
  // Whatever a test is about, no screen of it may break the rule of `frases`.
  const judged = (r) => {
    const read = existsSync(join(est, "base-leida"));
    for (const [text, kind] of Object.entries(frases)) {
      for (const line of r.out.split("\n").filter((l) => l.includes(text))) {
        if (kind === "read") assert.ok(read, `says it without having read the database: ${line}`);
        if (kind === "condition") assert.match(line.slice(0, line.indexOf(text)), /recuperado aquí una copia de seguridad, o no lo sabes, no (lo )?reinstales[^.]*: pide ayuda\. Si seguro que no/, `orders it without the condition first: ${line}`);
      }
    }
    return r;
  };
  const typed = (answers) => answers.map((a) => `${a}\n`).join("");
  const run = (answers, { args = ["servidor.test"], ...how } = {}) => {
    rmSync(join(est, "base-leida"), { force: true });
    const r = spawnSync("bash", [script, ...args], { ...options(how), input: typed(answers) });
    return judged({ ...r, out: `${r.stdout}${r.stderr}` });
  };
  const runAsync = (answers, how = {}) =>
    new Promise((done, fail) => {
      rmSync(join(est, "base-leida"), { force: true });
      const child = spawn("bash", [script, "servidor.test"], options(how));
      let stdout = "";
      let out = "";
      child.stdout.on("data", (chunk) => void ((stdout += chunk), (out += chunk)));
      child.stderr.on("data", (chunk) => void (out += chunk));
      child.on("close", (status) => {
        try { done(judged({ status, stdout, out })); } catch (error) { fail(error); }
      });
      child.stdin.end(typed(answers));
    });
  const at = (...p) => join(raiz, ...p);
  const read = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim() : null);
  const version = () => git(at("srv/opencovers"), "rev-parse", "HEAD");
  const databases = () => readdirSync(join(est, "db")).sort();
  const migrations = () => read(join(est, "db/opencovers/migraciones"));
  const running = () => read(join(est, "corre-api"))?.split(" ")[0] ?? null;
  return { dir, repo, raiz, est, at, read, run, runAsync, commit, release, version, databases, migrations, running };
}

const INSTALL = ["app.ejemplo.test", "book.ejemplo.test", BLOQUEO, RESEND, "Reservas <reservas@ejemplo.test>", COPIA];
const install = (s, opts) => s.run([...INSTALL.slice(0, 2), CLAVE, CLAVE, ...INSTALL.slice(2), "sí"], opts);
// Once operador exists, its password is asked once; once .env.prod and the backup key exist, they are not asked.
const resume = (s) => {
  const env = existsSync(s.at("srv/opencovers/.env.prod"));
  const operator = existsSync(join(s.est, "root_cerrado"));
  const answers = [];
  if (operator) answers.push(CLAVE);
  if (!env) answers.push(APP, BOOK);
  if (!operator) answers.push(CLAVE, CLAVE);
  if (!env) answers.push(BLOQUEO, RESEND, "Reservas <reservas@ejemplo.test>");
  if (!existsSync(s.at("etc/opencovers/backup-recipients.txt"))) answers.push(COPIA);
  return s.run([...answers, "sí"]);
};
let first;
/** A copy of one installed server. The install itself has its own tests, and here it would be the same every time. */
const installed = () => {
  if (!first) {
    const s = server();
    const r = install(s);
    assert.equal(r.status, 0, r.out);
    first = s;
  }
  return server(first);
};
const update = (s, opts) => s.run([CLAVE, "sí"], opts);
const leftovers = () => readdirSync("/tmp").filter((f) => /^(oc-instalar|opencovers)\./.test(f)).sort();

test("installs a new server asking only for names, keys and the yes, and prints no secret", () => {
  const before = leftovers();
  const s = server();
  const r = install(s);
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /HECHO\. OpenCovers está instalado y funciona/);
  const env = readFileSync(s.at("srv/opencovers/.env.prod"), "utf8");
  assert.match(env, new RegExp(`^SITE_ADDRESS=${APP}$`, "m"));
  assert.match(env, new RegExp(`^RESEND_API_KEY=${RESEND}$`, "m"));
  assert.equal(s.read(s.at("etc/opencovers/backup-recipients.txt")), COPIA);
  assert.equal(s.read(join(s.est, "usuario")), CLAVE);
  assert.ok(!existsSync(s.at("etc/opencovers/instalando")));
  const secrets = [CLAVE, RESEND, BLOQUEO, COPIA, /^POSTGRES_PASSWORD=(.+)$/m.exec(env)[1]];
  const places = { pantalla: r.out, argumentos: s.read(join(s.est, "argv.log")), registro: s.read(s.at("var/log/opencovers-instalar.log")) };
  for (const [where, text] of Object.entries(places)) for (const secret of secrets) assert.ok(!text.includes(secret), `a secret is in ${where}`);
  // The summary carries no address.
  const summary = r.stdout.slice(r.stdout.indexOf("HECHO."));
  assert.doesNotMatch(summary, /ejemplo\.test|servidor\.test|10\.0\.0/);
  assert.deepEqual(leftovers(), before, "a working folder was left behind");
  assert.deepEqual(readdirSync(join(s.dir, "aqui")), [], "something was written where it was run from");
});

const nothingChanged = /esta orden no ha cambiado nada en el servidor/;
// [what is broken, step it must stop in, what it must say]
const beforeTheYes = [
  ["version", 4, /no puedo saber cuál es la última versión/],
  ["ci-red", 4, /no puedo saber si la versión 0\.4\.0 ha pasado sus pruebas: GitHub no contesta\./],
  ["ci-rojo", 4, /la versión 0\.4\.0 no pasa sus pruebas/],
  ["ci-pendiente", 4, /las pruebas de la versión 0\.4\.0 todavía no han terminado\.\nQué hacer: Espera 15 minutos/],
  ["ci-sin", 4, /la versión 0\.4\.0 no tiene ninguna ejecución de sus pruebas en GitHub/],
  ["github-mudo", 4, /GitHub no contesta\.\nQué hacer: Comprueba que tienes internet/],
  ["limite", 4, /GitHub no admite más consultas desde tu conexión[^\n]*\nQué hacer: Espera una hora/],
  ["github-roto", 4, /GitHub ha contestado con un error \(503\)/],
  ...["lista-cortada", "lista-a-medias", "lista-vacia", "etiqueta-cortada"].map((fail) => [fail, 4, /no puedo saber cuál es la última versión publicada de OpenCovers: la respuesta de GitHub no ha llegado bien\.\nQué hacer: Vuelve a lanzar la misma orden/]),
  ...["pruebas-cortadas", "pruebas-vacias", "pruebas-a-medias"].map((fail) => [fail, 4, /no puedo saber si la versión 0\.4\.0 ha pasado sus pruebas: la respuesta de GitHub no ha llegado bien\.\nQué hacer: Vuelve a lanzar la misma orden/]),
  ["sin-versiones", 4, /todavía no hay ninguna versión publicada de OpenCovers/],
  ["sin-instalador", 4, /la última versión publicada, la 0\.4\.0, es anterior a esta orden y no trae lo que necesita/],
  ["red", 2, /no consigo llegar a tu servidor/],
  ["llave", 2, /no reconoce la llave de este ordenador/],
  ["huella", 2, /no es el mismo que la última vez/],
  ["puertos", 3, /otra página web u otro programa abierto a internet \(apache2, puerto 80\)[^\n]*\nQué hacer: OpenCovers necesita un servidor para él solo/],
  ["puerto-dentro", 3, /el puerto 443 del servidor está ocupado por un programa \(haproxy\) que solo escucha dentro del servidor, no está abierto a internet/],
  ["puerto-dentro-80", 3, /el puerto 80 del servidor está ocupado por un programa \(nginx\) que solo escucha dentro del servidor/],
  ["tunel-80", 3, /el puerto 80 del servidor está ocupado por un programa \(sshd\) que solo escucha dentro del servidor/],
  ["ssh-443", 3, /el acceso por SSH del servidor usa el puerto 443, que necesita la página web[^\n]*\nQué hacer: [^\n]*comprueba primero que entras por el puerto 22/],
  ["ssh-443-systemd", 3, /el acceso por SSH del servidor usa el puerto 443/],
  ["puerto-8080", 3, /abierto a internet \(python3, puerto 8080\)/],
  ["puerto-panel", 3, /abierto a internet \(systemd, puerto 9090\)/],
  ["puerto-udp", 3, /abierto a internet \(otro programa, puerto 51820\)/],
  ["web-docker", 3, /otra página web u otro programa abierto a internet \(mi-web\)/],
  ["web-local", 3, /el puerto 443 del servidor está ocupado por un programa \(proxy\) que solo escucha dentro del servidor/],
  ["otro-puerto", 3, /otra página web u otro programa abierto a internet \(panel-1\)/],
  ["docker-ce", 3, /otro Docker instalado \(containerd\.io\)[^\n]*\nQué hacer: OpenCovers necesita un servidor para él solo/],
  ["docker-suelto", 3, /otro Docker instalado \(\S*docker\)/],
  ["dns-privada", 5, /lleva a 10\.0\.0\.2, una dirección privada[^\n]*\nQué hacer: [^\n]*pon el valor 203\.0\.113\.2 en el registro A/],
  ["disco", 3, /menos de 8 GB/],
  ["dns", 5, /lleva a otro servidor/],
  ["dns-falta", 5, /todavía no existe en internet/],
  ["aaaa", 5, /de tipo AAAA/],
];
for (const [fail, step, says] of beforeTheYes) {
  test(`stops at step ${step} and changes nothing when "${fail}" fails`, () => {
    const s = server();
    const r = install(s, { fail });
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, new RegExp(`PARADO en el paso ${step}:`));
    assert.match(r.stdout, says);
    assert.match(r.stdout, /Qué hacer: \S/);
    assert.match(r.stdout, nothingChanged);
    assert.ok(!existsSync(s.at("srv")) && !existsSync(s.at("etc/opencovers")));
  });
}

test("stops at step 3 on a server that is not Ubuntu 24.04 or is too small", () => {
  for (const [file, body, says] of [
    ["etc/os-release", "ID=debian\nVERSION_ID=12\n", /no es Ubuntu 24\.04/],
    ["proc/meminfo", "MemTotal: 1000000 kB\n", /poca memoria/],
  ]) {
    const s = server();
    writeFileSync(s.at(file), body);
    const r = install(s);
    assert.match(r.stdout, /PARADO en el paso 3:/);
    assert.match(r.stdout, says);
    assert.match(r.stdout, nothingChanged);
  }
});

test("goes on with avahi, which opens a port at random besides the one of mDNS, and still sees another program", () => {
  const r = install(server(), { fail: "avahi" });
  assert.equal(r.status, 0, r.out);
  const other = install(server(), { fail: "avahi,puerto-8080" });
  assert.match(other.stdout, /PARADO en el paso 3:[\s\S]*abierto a internet \(python3, puerto 8080\)/, other.out);
  assert.match(other.stdout, nothingChanged);
});

test("stops at step 3 when the server holds no key that the new user could take", () => {
  for (const keys of ["", 'command="echo no" ssh-ed25519 AAAA llave\n']) {
    const s = server();
    writeFileSync(s.at("home-root/.ssh/authorized_keys"), keys);
    const r = install(s);
    assert.match(r.stdout, /PARADO en el paso 3:[\s\S]*no encuentro una llave tuya que sirva para el usuario nuevo/, r.out);
    assert.match(r.stdout, nothingChanged);
  }
});

test("stops at step 3 when operador exists with the key of another computer", () => {
  const s = server();
  mkdirSync(s.at("home-operador/.ssh"), { recursive: true });
  writeFileSync(s.at("home-operador/.ssh/authorized_keys"), "ssh-ed25519 AAAA la-de-otro-ordenador\n");
  writeFileSync(join(s.est, "usuario"), CLAVE);
  const answers = [CLAVE, APP, BOOK, CLAVE, CLAVE, BLOQUEO, "", COPIA, "sí"];
  const r = s.run(answers, { fail: "llave-ajena", args: ["ana@servidor.test"] });
  assert.match(r.stdout, /PARADO en el paso 3:[\s\S]*ya hay un usuario «operador», y no entra con la llave de este ordenador[^\n]*\nQué hacer: Lanza la orden desde el ordenador con el que empezaste/, r.out);
  assert.match(r.stdout, nothingChanged);
  const mine = s.run(answers, { args: ["ana@servidor.test"] });
  assert.equal(mine.status, 0, mine.out);
});

test("the same command with root@ still gets in after the script itself closed root", () => {
  const s = server();
  const args = ["root@servidor.test"];
  const cut = install(s, { fail: "construir", args });
  assert.match(cut.stdout, /PARADO en el paso 11:/, cut.out);
  assert.ok(existsSync(join(s.est, "root_cerrado")));
  const again = s.run([CLAVE, "sí"], { args });
  assert.match(again.stdout, /Con «root» ya no se entra: esta orden lo cierra al instalar\. Entro con «operador»\./, again.out);
  assert.equal(again.status, 0, again.out);
  s.release();
  const updated = s.run([CLAVE, "sí"], { args });
  assert.match(updated.stdout, /HECHO\. OpenCovers está actualizado/, updated.out);
});

test("installs from another user, asks for the password of that one, and does not say that it is closed", () => {
  const s = server();
  writeFileSync(join(s.est, "usuario"), "la de ana");
  const args = ["ana@servidor.test"];
  const r = s.run(["la de ana", APP, BOOK, CLAVE, CLAVE, BLOQUEO, "", COPIA, "sí"], { args });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /Contraseña de «ana» en el servidor/);
  assert.match(r.stdout, /El usuario «ana» no cambia: con su llave se seguirá entrando/);
  assert.doesNotMatch(r.stdout, /solo se entra|solo con operador/);
  const refused = s.run([CLAVE], { args, fail: "sin-ana" });
  assert.match(refused.stdout, /Con «ana» no se entra\. Entro con «operador»[\s\S]*Nada que hacer/, refused.out);
});

test("behind a provider's NAT compares the names with the address that this computer reached the server at", () => {
  const good = server();
  const r = install(good, { fail: "nat" });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /BIEN {2}las direcciones llevan a tu servidor/);
  for (const [fail, says] of [["nat,dns", /lleva a otro servidor, no a este/], ["nat,dns-privada", /una dirección privada/]]) {
    const s = install(server(), { fail });
    assert.match(s.stdout, /PARADO en el paso 5:/, s.out);
    assert.match(s.stdout, says);
    assert.match(s.stdout, /pon el valor 203\.0\.113\.2 en el registro A/);
    assert.match(s.stdout, nothingChanged);
  }
});

test("says that it cannot check the names when nobody knows the server's public address, and never that they are right", () => {
  const r = install(server(), { fail: "nat-ciego" });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /AVISO {2}no puedo comprobar que las direcciones lleven a tu servidor desde internet\. Ahora llevan a: 203\.0\.113\.2\n/);
  assert.doesNotMatch(r.stdout, /BIEN {2}las direcciones/);
  const s = install(server(), { fail: "nat-ciego,dns-privada" });
  assert.match(s.stdout, /PARADO en el paso 5:[\s\S]*pon la dirección pública de tu servidor, que sale en el panel de tu proveedor/, s.out);
});

test("updates an installed server of a private network, and says that it cannot check the names", () => {
  const s = installed();
  s.release();
  const r = update(s, { fail: "nat-ciego,dns-privada" });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /AVISO {2}no puedo comprobar[^\n]*Ahora llevan a: 10\.0\.0\.2\n/);
  assert.doesNotMatch(r.stdout, /BIEN {2}las direcciones/);
});

test("takes a sender with an apostrophe, and names the signs that it does not take", () => {
  const s = server();
  const r = s.run([APP, BOOK, CLAVE, CLAVE, BLOQUEO, RESEND, "L'Olivo <reservas@ejemplo.test>", COPIA, "sí"]);
  assert.equal(r.status, 0, r.out);
  assert.match(readFileSync(s.at("srv/opencovers/.env.prod"), "utf8"), /^RESEND_FROM_EMAIL="L'Olivo <reservas@ejemplo\.test>"$/m);
  const bad = server().run([APP, BOOK, CLAVE, CLAVE, BLOQUEO, RESEND, ...Array(3).fill('"L\'Olivo" <reservas@ejemplo.test>')]);
  assert.match(bad.stdout, /PARADO en el paso 6:[\s\S]*no puede llevar ninguno de estos signos: " \$ \\ `/, bad.out);
});

test("the backup of an update goes away after 30 days, and no other backup does, whatever else is scheduled", () => {
  const s = installed();
  const theirs = s.at("var/backups/opencovers");
  const ours = s.at("var/backups/opencovers-actualizaciones");
  const month = new Date(Date.now() - 31 * 86_400_000);
  const age = (dir, name) => {
    writeFileSync(join(dir, name), "x");
    utimesSync(join(dir, name), month, month);
  };
  mkdirSync(theirs, { recursive: true });
  age(theirs, "opencovers-2026-01-01T0000.dump.age");
  mkdirSync(s.at("etc/systemd/system"), { recursive: true });
  writeFileSync(s.at("etc/systemd/system/opencovers-backup.timer"), "");
  s.release();
  const muted = update(s, { fail: "mudo-systemctl" });
  assert.match(muted.stdout, /PARADO en el paso 8:[\s\S]*No he podido dejar puesto el borrado de las copias/, muted.out);
  assert.match(muted.stdout, /La aplicación está abierta/);
  assert.equal(update(s).status, 0);
  assert.ok(existsSync(join(s.est, "unidad-opencovers-copias.timer")));
  const [recent, ...others] = readdirSync(ours);
  assert.ok(recent && others.length === 0);
  const service = readFileSync(s.at("etc/systemd/system/opencovers-copias.service"), "utf8");
  assert.doesNotMatch(service, /Condition/, "nothing keeps it from running");
  const [program, ...args] = /^ExecStart=(.*)$/m.exec(service)[1].split(" ");
  const pass = () => assert.equal(spawnSync(program, args).status, 0);
  for (const name of ["opencovers-2026-01-01T0000.dump.age", ".opencovers-2026-01-01T0000.dump.age.7.partial"]) age(ours, name);
  pass();
  assert.deepEqual(readdirSync(ours), [recent]);
  assert.deepEqual(readdirSync(theirs), ["opencovers-2026-01-01T0000.dump.age"]);
  // The folder moved to another disk, with a link in its place.
  renameSync(ours, `${ours}-2`);
  symlinkSync(`${ours}-2`, ours);
  age(ours, recent);
  pass();
  assert.deepEqual(readdirSync(ours), [], "also when it is the only one");
});

test("stops at step 1 when this computer lacks a tool", () => {
  const s = server();
  const only = join(s.dir, "only");
  mkdirSync(only);
  for (const t of ["bash", "awk", "sed", "grep", "tr", "tee", "mktemp", "rm", "cat"]) {
    symlinkSync(spawnSync("bash", ["-c", `command -v ${t}`], { encoding: "utf8" }).stdout.trim(), join(only, t));
  }
  const r = s.run([], { env: { PATH: only } });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, /PARADO en el paso 1:/);
  assert.match(r.stdout, /falta: ssh curl/);
  assert.match(r.stdout, nothingChanged);
});

test("stops at step 6 after three answers that are not a key", () => {
  const s = server();
  const r = s.run([APP, BOOK, "corta", "corta", "corta"]);
  assert.match(r.stdout, /PARADO en el paso 6:/);
  assert.match(r.stdout, nothingChanged);
});

test("stops at step 7 on anything but the whole word", () => {
  for (const answer of ["s", "y", "yes", ""]) {
    const s = server();
    const r = s.run([APP, BOOK, CLAVE, CLAVE, BLOQUEO, "", COPIA, answer]);
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /No has escrito sí/);
    assert.ok(!existsSync(s.at("srv")));
  }
});

// The install after the yes. Each one, run again without the fault, finishes.
const afterTheYes = [
  ["apt", 8, /no ha podido instalar los programas/],
  ["preparar", 8, /La preparación del servidor ha fallado: ERROR: no hay sitio/],
  ["ocupado", 8, /todavía está trabajando en una orden anterior/],
  ["operador", 9, /todavía no puede entrar con tu llave[^\n]*\nQué hacer: La entrada con contraseña ya está cerrada\. La de «root» con tu llave, no\./],
  ["repaso", 9, /ha encontrado algo mal:.*puerto 443/],
  ["construir", 11, /no se ha podido construir/],
  ["arrancar", 11, /La aplicación no arranca/],
  ["web", 11, /La aplicación no arranca/],
  ["salud", 12, /no está lista dentro del servidor/],
  ["https", 12, /no responde desde internet/],
  ["pantalla", 12, /pantalla del personal/],
  ["reservas", 12, /página de reservas/],
  ["mudo-preparar", 8, /La preparación del servidor ha fallado/],
  ["mudo-repaso", 9, /El repaso del servidor ha encontrado algo mal/],
  ["mudo-age", 10, /La clave pública de copias que has pegado no es correcta/],
  ["mudo-config", 10, /No se ha podido escribir la configuración/],
  ["mudo-huellas", 11, /lo construido no es esa versión/],
  ["mudo-arrancar", 11, /La aplicación no arranca/],
  ["mudo-lista", 12, /no está lista dentro del servidor/],
  ["mudo-guarda", 12, /no puede guardar reservas/],
];
for (const [fail, step, says] of afterTheYes) {
  test(`stops at step ${step} when "${fail}" fails, says what was done, and a second run finishes`, () => {
    const s = server();
    const first = install(s, { fail });
    assert.equal(first.status, 1, first.out);
    assert.match(first.stdout, new RegExp(`PARADO en el paso ${step}:`));
    assert.match(first.stdout, says);
    assert.match(first.stdout, /Qué hacer: \S/);
    assert.match(first.stdout, /Cómo queda: \S/);
    const secondRun = resume(s);
    assert.equal(secondRun.status, 0, secondRun.out);
    assert.match(secondRun.stdout, /está instalado y funciona/);
  });
}

test("stops at the clone when the server cannot download, and at the configuration when a key file cannot be written", () => {
  const s = server();
  const clone = install(s, { env: { OPENCOVERS_REPO: join(s.dir, "no-existe") } });
  assert.match(clone.stdout, /PARADO en el paso 8:[\s\S]*no llega a la página de donde se descarga OpenCovers/);
  const t = server();
  mkdirSync(t.at("etc/opencovers/backup-recipients.txt.nueva"), { recursive: true });
  const config = install(t);
  assert.equal(config.status, 1, config.out);
  assert.match(config.stdout, /PARADO en el paso 10:/);
});

test("a rehearsal asks everything and leaves the server as it was", () => {
  const s = server();
  const r = s.run(["servidor.test", APP, BOOK, CLAVE, CLAVE, BLOQUEO, "", COPIA, "sí"], { args: ["ensayo"] });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /Ensayo completo/);
  assert.match(r.stdout, /Paso 12\. Comprobar que todo responde/);
  for (const made of ["srv", "etc/opencovers", "var/log", "run"]) assert.ok(!existsSync(s.at(made)), `${made} was made`);
  const u = installed();
  const version = u.version();
  u.release();
  const log = u.read(u.at("var/log/opencovers-instalar.log"));
  const r2 = u.run(["servidor.test", CLAVE, "sí"], { args: ["ensayo"] });
  assert.equal(r2.status, 0, r2.out);
  assert.equal(u.version(), version);
  assert.equal(u.read(u.at("var/log/opencovers-instalar.log")), log);
});

/** What the guests and the owner were told was saved, looked up in the live database. */
const nothingLost = (s, why = "") => {
  const live = s.read(join(s.est, "db/opencovers/filas"))?.split("\n") ?? [];
  const accepted = s.read(join(s.est, "aceptadas"))?.split("\n") ?? [];
  assert.deepEqual(accepted.filter((row) => !live.includes(row)), [], `accepted bookings are missing ${why}`);
  const setting = s.read(join(s.est, "ajuste"));
  if (setting) assert.equal(live.findLast((row) => row.startsWith("ajuste=")), setting, `an accepted setting is missing ${why}`);
  assert.ok(live.includes("primera"), `the data from before is missing ${why}`);
};
const closedFirst = /\nATENCIÓN: AHORA MISMO NADIE PUEDE RESERVAR[^\n]*\nPARADO en el paso/;
/** One database that takes writes, the application running, and no copy with guest data left anywhere. */
const healthy = (s, version, why = "") => {
  assert.deepEqual(s.databases(), ["opencovers"], why);
  assert.ok(!existsSync(join(s.est, "db/opencovers/solo_lectura")), `the database still refuses writes ${why}`);
  assert.equal(s.running(), version, why);
  assert.ok(existsSync(join(s.est, "corre-web")), `the web is down ${why}`);
  assert.deepEqual(readdirSync(join(s.est, "img")).sort(), ["opencovers-api", "opencovers-web"], why);
  assert.ok(!existsSync(s.at("srv/opencovers-nueva")), `the new version's folder was left behind ${why}`);
  nothingLost(s, why);
  assert.doesNotMatch(s.read(join(s.est, "db/opencovers/filas")), /reserva-de-prueba/, `the test booking is in the real data ${why}`);
};

test("updates an installed server, asking only the password and the yes", () => {
  const s = installed();
  const next = s.release();
  const r = update(s);
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /HECHO\. OpenCovers está actualizado/);
  assert.equal(s.version(), next);
  assert.equal(s.migrations(), "71");
  assert.equal(readdirSync(s.at("var/backups/opencovers-actualizaciones")).length, 1);
  healthy(s, "nueva");
});

const tagged = (s, tag) => git(s.repo, "rev-parse", `${tag}^{commit}`);

test("installs the latest published version, not the latest of main, and says which before the yes", () => {
  const s = server();
  s.commit("72", "sin-publicar");
  const r = install(s);
  assert.equal(r.status, 0, r.out);
  assert.equal(s.version(), tagged(s, "v0.4.0"));
  assert.equal(s.running(), "1");
  const [before] = r.stdout.split("Escribe  sí");
  assert.match(before, /La última versión publicada de OpenCovers es la 0\.4\.0\./);
  assert.match(before, /Se instala OpenCovers 0\.4\.0 en /);
});

test("the latest published version is the highest number, never a draft, a trial or one of the MCP server", () => {
  const s = server();
  for (const [name, tag] of [["nueve", "v0.4.9"], ["diez", "v0.4.10"], ["borrador", "v0.5.0"], ["prueba", "v0.6.0-rc.1"], ["mcp", "mcp-v9.0.0"]]) s.release("70", name, tag);
  // Published later than 0.4.10, and older.
  git(s.repo, "tag", "v0.3.9", "v0.4.0");
  writeFileSync(join(s.est, "borradores"), "v0.5.0\n");
  const r = install(s);
  assert.equal(r.status, 0, r.out);
  assert.equal(s.running(), "diez");
  assert.match(r.stdout, /es la 0\.4\.10\./);
});

test("asks GitHub for the tests of the commit that the release is, and installs it when they passed", () => {
  const s = server();
  const r = install(s);
  assert.equal(r.status, 0, r.out);
  assert.match(s.read(join(s.est, "argv.log")), new RegExp(`/commits/${tagged(s, "v0.4.0")}/check-runs\\?check_name=test`));
  assert.match(r.stdout.split("Escribe  sí")[0], /la versión 0\.4\.0 ha pasado sus pruebas/);
});

for (const fail of ["ci-red", "ci-rojo", "ci-pendiente", "ci-sin", "lista-cortada", "pruebas-cortadas"]) {
  test(`does not update when "${fail}": the version in place stays and nothing changes`, () => {
    const s = installed();
    const old = s.version();
    s.release();
    const r = s.run([CLAVE, "sí"], { fail });
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /PARADO en el paso 4:/);
    assert.match(r.stdout, nothingChanged);
    assert.equal(s.version(), old);
    healthy(s, "1");
  });
}

test("asks for the tests of the branch in a rehearsal too", () => {
  const r = server().run([], { fail: "ci-rojo", env: { OPENCOVERS_RAMA: "main" } });
  assert.match(r.stdout, /Qué ha pasado: la rama main no pasa sus pruebas/, r.out);
});

test("asks GitHub with wget when there is no curl, and says the same when it refuses", () => {
  const s = server();
  const hide = join(s.dir, "sin-curl.sh");
  writeFileSync(hide, 'command() { [ "$*" != "-v curl" ] && builtin command "$@"; }\n');
  const env = { BASH_ENV: hide };
  for (const [fail, says] of [["limite", /no admite más consultas/], ["github-mudo", /GitHub no contesta/], ["sin-instalador", /es anterior a esta orden/], ["ci-rojo", /no pasa sus pruebas/], ["ci-sin", /ninguna ejecución/], ...["lista-cortada", "etiqueta-cortada", "pruebas-cortadas"].map((f) => [f, /la respuesta de GitHub no ha llegado bien/])]) {
    const r = s.run([], { fail, env });
    assert.match(r.stdout, says, `${fail}\n${r.out}`);
    assert.match(r.stdout, nothingChanged);
  }
  const r = install(s, { env });
  assert.equal(r.status, 0, r.out);
  assert.equal(s.version(), tagged(s, "v0.4.0"));
});

test("an update says from which version to which", () => {
  const s = installed();
  const next = s.release();
  const r = update(s);
  assert.equal(r.status, 0, r.out);
  assert.equal(s.version(), next);
  assert.match(r.stdout.split("Escribe  sí")[0], /Se pasa de la versión 0\.4\.0 a la 0\.4\.1\./);
});

test("updates to the latest of the branch when a tag has the same short name", () => {
  const s = installed();
  git(s.repo, "tag", "origin/main");
  const next = s.release();
  const r = update(s, { env: { OPENCOVERS_RAMA: "main" } });
  assert.equal(r.status, 0, r.out);
  assert.equal(s.version(), next);
});

test("does not move to a higher release that does not contain the version in place", () => {
  const s = server();
  git(s.repo, "checkout", "-q", "-b", "release-0.4");
  const patch = s.release("70", "parche", "v0.4.1");
  git(s.repo, "checkout", "-q", "main");
  assert.equal(install(s).status, 0);
  s.release("71", "nueva", "v0.5.0");
  const r = update(s);
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, /PARADO en el paso 8:[\s\S]*tiene una versión más nueva que la publicada, o distinta/);
  assert.equal(s.version(), patch);
  healthy(s, "parche");
});

test("never goes down to an older version, and says so", () => {
  const s = installed();
  const next = s.release("71", "nueva", "v0.5.0");
  assert.equal(update(s).status, 0);
  // The release is withdrawn: the latest published is again the one from before.
  git(s.repo, "tag", "-d", "v0.5.0");
  const r = s.run([CLAVE, "sí"]);
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, /PARADO en el paso 4:[\s\S]*tiene la versión 0\.5\.0, más nueva que la última publicada \(0\.4\.0\)\. No la cambio por una más antigua/);
  assert.equal(s.version(), next);
  healthy(s, "nueva");
});

test("does not put a release over a later commit of main that the server runs", () => {
  const s = installed();
  const unpublished = s.commit();
  assert.equal(s.run([CLAVE, "sí"], { env: { OPENCOVERS_RAMA: "main" } }).status, 0);
  const r = update(s);
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, /Se pasa de una versión sin publicar a la 0\.4\.0\./);
  assert.match(r.stdout, /PARADO en el paso 8:[\s\S]*tiene una versión más nueva que la publicada, o distinta/);
  assert.equal(s.version(), unpublished);
  healthy(s, "nueva");
});

test("a rehearsal of a branch installs its latest commit, and says that it is not a published version", () => {
  const s = server();
  // A tag with the short name of the branch must not be taken for it.
  git(s.repo, "tag", "heads/main");
  const unpublished = s.commit();
  const r = install(s, { env: { OPENCOVERS_RAMA: "main" } });
  assert.equal(r.status, 0, r.out);
  assert.equal(s.version(), unpublished);
  assert.match(r.stdout, /AVISO: vas a usar la rama main, no la versión publicada/);
  const old = server().run([], { fail: "sin-instalador", env: { OPENCOVERS_RAMA: "main" } });
  assert.match(old.stdout, /Qué ha pasado: la rama main es anterior a esta orden/, old.out);
});

// The key that opens the backup of an update must not outlive the step, however the step ends.
const keys = (s) => (s.read(join(s.est, "llaves-hechas")) ?? "").split("\n").filter(Boolean);
const cutWithKey = (signal) => {
  const s = installed();
  s.release();
  update(s, { fail: "luz-al-abrir", env: { SENAL: signal } });
  assert.ok(keys(s).length > 0, "no key was made, so this proves nothing");
  return s;
};
for (const [how, signal] of [["Ctrl+C", "INT"], ["a closed window", "HUP"], ["a stop of the server", "TERM"]]) {
  test(`leaves no temporary key after ${how}`, () => {
    for (const key of keys(cutWithKey(signal))) assert.ok(!existsSync(key), `${key} is still there`);
  });
}
test("leaves no temporary key after a step that fails", () => {
  const s = installed();
  s.release();
  assert.equal(update(s, { fail: "restaurar" }).status, 1);
  assert.ok(keys(s).length > 0);
  for (const key of keys(s)) assert.ok(!existsSync(key), `${key} is still there`);
});
test("keeps the temporary key only where a power cut wipes it, and the next run removes one that a killed run left", () => {
  const s = cutWithKey("9");
  for (const key of keys(s)) assert.ok(key.startsWith(`${s.raiz}/run/`), `${key} is on the disk: a server without power keeps it`);
  const left = keys(s).filter((key) => existsSync(key));
  assert.ok(left.length > 0, "the cut left no key, so this proves nothing");
  assert.equal(s.run([CLAVE]).status, 0);
  for (const key of left) assert.ok(!existsSync(key), `${key} is still there after the next run`);
});

// A run killed once the new version is open and the old data is gone leaves nothing to update, and its key.
const killedAtTheEnd = () => {
  const s = installed();
  s.release();
  update(s, { fail: "luz-al-final" });
  const left = keys(s).filter((key) => existsSync(key));
  assert.ok(left.length > 0, "the cut left no key, so this proves nothing");
  return { s, left };
};
test("repeating the command removes the key that a killed run left, also with nothing to update", () => {
  const { s, left } = killedAtTheEnd();
  const r = s.run([CLAVE]);
  assert.match(r.stdout, /Nada que hacer/, r.out);
  for (const key of left) assert.ok(!existsSync(key), `${key} is still there`);
});
test("repeating the command removes the key that a killed run left, also when it stops at step 4", () => {
  const { s, left } = killedAtTheEnd();
  s.release();
  const r = s.run([CLAVE], { fail: "ci-rojo" });
  assert.match(r.stdout, /PARADO en el paso 4:/, r.out);
  for (const key of left) assert.ok(!existsSync(key), `${key} is still there`);
});
test("does not remove the key while another run is working", () => {
  const { s, left } = killedAtTheEnd();
  const r = s.run([CLAVE], { fail: "ocupado" });
  assert.match(r.stdout, /todavía está trabajando en una orden anterior/, r.out);
  for (const key of left) assert.ok(existsSync(key), `${key} is gone`);
});

test("does nothing when the server already has the latest version", () => {
  const s = installed();
  const r = s.run([CLAVE]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /Nada que hacer/);
});

// [what is broken, step it must stop in, what it must say]. All of them leave the old version running with its data.
const undone = [
  ["construir-nueva", 8, /versión nueva no se ha podido construir/],
  ["imagen-rota", 8, /se construye, pero lo construido no es esa versión/],
  ["etiquetar", 9, /guardar la versión de ahora/],
  ["llave-efimera", 9, /preparar la copia de seguridad/],
  ["base", 9, /La base de datos no arranca/],
  ["parar", 9, /no se han podido apartar los datos/],
  ["renombrar", 9, /no se han podido apartar los datos/],
  ["copia", 9, /no se ha podido hacer la copia de seguridad/],
  ["restaurar", 9, /la copia de seguridad no se ha podido recuperar/],
  ["filas", 9, /no tiene los mismos datos/],
  ["migrar", 9, /al adaptar los datos ha fallado la versión nueva o su descarga/],
  ["api-nueva", 9, /al arrancar ha fallado la versión nueva o su descarga/],
  ["web-nueva", 9, /al arrancar ha fallado la versión nueva o su descarga/],
  ["https-nueva", 9, /no responde desde internet/],
  ["ruta-nueva", 9, /no llega a los datos/],
  ["plantilla", 9, /no se ha podido hacer la copia para la reserva de prueba/],
  ["reserva-nueva", 9, /al guardar una reserva de prueba ha fallado la versión nueva o su descarga/],
  ["abrir", 9, /no se ha podido abrir la versión nueva/],
  ["pantalla-vacia", 9, /sale en blanco/],
  ["sin-dueno", 9, /no se ha podido hacer la copia de seguridad/],
  // One for each step: its program ends well and does nothing.
  ["mudo-tar", 8, /preparar la versión nueva/],
  ["mudo-construir", 8, /lo construido no es esa versión/],
  ["mudo-huellas", 8, /lo construido no es esa versión/],
  ["mudo-llave", 9, /preparar la copia de seguridad/],
  ["mudo-etiquetar", 9, /guardar la versión de ahora/],
  ["mudo-apartar", 9, /no se han podido apartar los datos/],
  ["mudo-copia", 9, /no se ha podido hacer la copia de seguridad/],
  ["mudo-restaurar", 9, /la copia de seguridad no se ha podido recuperar|no tiene los mismos datos/],
  ["mudo-colocar", 9, /no se ha podido colocar la versión nueva/],
  ["mudo-migrar", 9, /al adaptar los datos ha fallado la versión nueva o su descarga/],
  ["mudo-plantilla", 9, /no se ha podido hacer la copia para la reserva de prueba/],
  ["mudo-reserva", 9, /al guardar una reserva de prueba ha fallado la versión nueva o su descarga/],
  ["mudo-cerrar", 9, /no se ha podido preparar la copia para probar la versión nueva/],
  ["mudo-poner", 9, /no se ha podido preparar la copia para probar la versión nueva/],
  ["mudo-api", 9, /al arrancar ha fallado la versión nueva o su descarga/],
  ["mudo-abrir", 9, /no se ha podido abrir la versión nueva/],
];
for (const [fail, step, says] of undone) {
  test(`an update keeps the old version and every write when "${fail}" fails, and a fixed version then goes in`, () => {
    const s = installed();
    const old = s.version();
    s.release();
    const r = update(s, { fail, env: { FUERA: "a" } });
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, new RegExp(`PARADO en el paso ${step}:`));
    assert.match(r.stdout, says);
    assert.doesNotMatch(r.stdout, /NADIE PUEDE RESERVAR/, r.out);
    assert.match(r.stdout, /Cómo queda: La aplicación está abierta con la versión 0\.4\.0 y se puede reservar/);
    assert.equal(s.version(), old);
    assert.equal(s.migrations(), "70");
    healthy(s, "1");
    const fixed = s.release("71", "nueva-arreglada");
    const again = update(s, { env: { FUERA: "b" } });
    assert.equal(again.status, 0, again.out);
    assert.equal(s.version(), fixed);
    healthy(s, "nueva-arreglada");
  });
}

test("does not put an older version over one that somebody put by hand after the build", () => {
  const s = installed();
  s.release();
  const r = update(s, { fail: "otra-a-mano", env: { FUERA: "a" } });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, /PARADO en el paso 9:[\s\S]*tiene una versión más nueva que la publicada, o distinta/);
  assert.equal(s.migrations(), "70");
  healthy(s, "1");
});

test("the way back holds no trace of what was tried, so an erased guest does not come back", () => {
  const s = installed();
  s.release();
  update(s, { fail: "api-nueva" });
  // Erased between the two attempts: neither the live database nor another one may still hold it.
  writeFileSync(join(s.est, "db/opencovers/filas"), "otra\n");
  update(s);
  assert.equal(s.read(join(s.est, "db/opencovers/filas")), "otra");
  assert.deepEqual(s.databases(), ["opencovers"]);
});

// The rule of ADR-0059, at every point: a power cut before each Docker call, while somebody outside keeps booking.
const cutEverywhere = async (fail) => {
  const ready = installed();
  ready.release();
  rmSync(join(ready.est, "nd"));
  const calls = (how) => {
    const s = server(ready);
    writeFileSync(join(s.est, "argv.log"), "");
    update(s, { fail: how });
    return s.read(join(s.est, "argv.log")).split("\n").filter((l) => l.startsWith("docker ")).map((l) => l.replace(/\/\S+/g, "PATH"));
  };
  const whole = calls(fail);
  const count = whole.length;
  // An update that goes back does the same as a good one until it stops, and those points are cut there.
  const good = fail ? calls("") : [];
  const from = fail ? whole.findIndex((call, i) => call !== good[i]) : 0;
  const go = (s, how) => s.runAsync([CLAVE, "sí"], how);
  const cutAt = async (point) => {
    const s = server(ready);
    const why = `(power cut at Docker call ${point} of ${count}, "${fail}")`;
    const first = await go(s, { fail, env: { LUZ: String(point), FUERA: "a" } });
    // The first calls only look at the server, before anything runs on it as a step.
    if (!existsSync(join(s.est, "sin_luz"))) return false;
    assert.notEqual(first.status, 0, `${why}\n${first.out}`);
    nothingLostYet(s, why);
    // The next run finds the tests of the release red. Whatever the cut left, it opens the application before it stops.
    const second = await go(s, { fail: "ci-rojo", env: { FUERA: "b" } });
    assert.match(second.stdout, /PARADO en el paso 4:|Nada que hacer/, `${why}\n${second.out}`);
    assert.doesNotMatch(second.stdout, closedFirst, `${why}\n${second.out}`);
    openWithAll(s, why);
    const third = await go(s);
    assert.equal(third.status, 0, `${why}\n${third.out}`);
    openWithAll(s, why);
    assert.equal(s.running(), "nueva", why);
    return true;
  };
  const points = Array.from({ length: count - from }, (_, i) => from + i + 1);
  let cuts = 0;
  await Promise.all(Array.from({ length: Math.min(8, availableParallelism()) }, async () => {
    while (points.length) if (await cutAt(points.shift())) cuts++;
  }));
  assert.ok(cuts > (fail ? 10 : 30), `only ${cuts} of ${count} points were cut, from ${from}`);
};
/** Between runs the good database may be the one set aside; nothing accepted may be missing from it. */
const nothingLostYet = (s, why) => {
  const good = s.databases().includes("opencovers_antes") && (!s.databases().includes("opencovers") || existsSync(join(s.est, "db/opencovers/solo_lectura")));
  const live = s.read(join(s.est, "db", good ? "opencovers_antes" : "opencovers", "filas")).split("\n");
  const accepted = s.read(join(s.est, "aceptadas"))?.split("\n") ?? [];
  assert.deepEqual(accepted.filter((row) => !live.includes(row)), [], `accepted bookings are missing ${why}`);
};
const openWithAll = (s, why) => {
  assert.deepEqual(s.databases(), ["opencovers"], why);
  assert.ok(!existsSync(join(s.est, "db/opencovers/solo_lectura")), why);
  assert.ok(s.running() && existsSync(join(s.est, "corre-web")), `the application is down ${why}`);
  nothingLost(s, why);
};
for (const fail of ["", "ruta-nueva"]) {
  test(`loses nothing and finds its way out of a power cut at any point of an update${fail ? " that goes back" : ""}`, { timeout: 600_000 }, () => cutEverywhere(fail));
}

test("opens a closed application before it looks at the version, the disk or GitHub, and says so on the first line if it cannot", () => {
  for (const fail of ["version", "ci-rojo", "disco"]) {
    const s = installed();
    s.release();
    rmSync(join(s.est, "corre-api"));
    const r = update(s, { fail });
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /AHORA MISMO NADIE PUEDE RESERVAR\. Intento abrir/);
    assert.match(r.stdout, /está abierta/);
    assert.doesNotMatch(r.stdout, closedFirst);
    assert.equal(s.running(), "1");
    rmSync(join(s.est, "corre-api"));
    const stuck = update(s, { fail: `${fail},arrancar` });
    assert.match(stuck.stdout, closedFirst, stuck.out);
  }
});

test("restarts a database that Docker has given up on, as after a full disk", () => {
  const s = installed();
  const next = s.release();
  rmSync(join(s.est, "corre-api"));
  const r = update(s, { fail: "base-bucle" });
  assert.equal(r.status, 0, r.out);
  assert.equal(s.version(), next);
  healthy(s, "nueva");
});

test("replaces a version that does not start with a fixed one", () => {
  const s = installed();
  const broken = s.release("71", "rota");
  assert.equal(update(s).status, 0);
  assert.equal(s.version(), broken);
  // It worked, and then stopped working: the same version cannot fix it, and the screen says what will.
  rmSync(join(s.est, "corre-api"));
  const stuck = s.run([CLAVE, "sí"], { fail: "arrancar" });
  assert.match(stuck.stdout, closedFirst, stuck.out);
  assert.match(stuck.stdout, /Si es cosa de la versión, esta misma orden pondrá la arreglada cuando salga/);
  rmSync(join(s.est, "img/opencovers-api"));
  s.release("72", "arreglada");
  const r = update(s, { fail: "construir" });
  assert.equal(r.status, 1, r.out);
  const last = update(s);
  assert.equal(last.status, 0, last.out);
  healthy(s, "arreglada");
});

test("touches neither database when somebody made one by hand in the middle of an update", () => {
  const s = installed();
  s.release();
  rmSync(join(s.est, "nd"));
  mkdirSync(join(s.est, "db/opencovers_antes"));
  const r = update(s);
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, /\nATENCIÓN: PUEDE QUE AHORA MISMO NADIE PUEDA RESERVAR\.\nPARADO/, r.out);
  assert.match(r.stdout, /no puedo saber cuáles son los buenos/);
  assert.match(r.stdout, /Repetir la orden no lo arregla[\s\S]*Cómo queda: No sé si la aplicación está usando los datos buenos/);
  assert.deepEqual(s.databases(), ["opencovers", "opencovers_antes"]);
});

/** Twenty people on the waiting list, and an update that drops that list, cut off just after it opened. */
const cutAfterOpening = () => {
  const s = installed();
  const waiting = Array.from({ length: 20 }, (_, i) => `espera-${i}`);
  writeFileSync(join(s.est, "db/opencovers/filas"), `primera\n${waiting.join("\n")}\n`);
  s.release("71-sin-espera");
  assert.equal(update(s, { fail: "luz-al-abrir" }).status, 1);
  assert.deepEqual(s.databases(), ["opencovers", "opencovers_antes"]);
  assert.doesNotMatch(s.read(join(s.est, "db/opencovers/filas")), /espera/);
  const folder = s.at("var/backups/opencovers-actualizaciones");
  const copies = () => readdirSync(folder).map((f) => join(folder, f));
  const whole = () => copies().filter((f) => waiting.every((row) => s.read(f).split("\n").includes(row)));
  assert.equal(whole().length, 1);
  return { s, copies, whole };
};
const damages = {
  deleted: (f) => rmSync(f),
  "cut to 300 bytes": (f) => writeFileSync(f, readFileSync(f).subarray(0, 100)),
  "changed without changing its size": (f) => writeFileSync(f, readFileSync(f, "utf8").replace("espera-7", "espera-x")),
};
for (const [how, damage] of Object.entries(damages)) {
  test(`makes another backup before it deletes the data from before, when the one of that update was ${how}`, () => {
    const { s, copies, whole } = cutAfterOpening();
    damage(copies()[0]);
    const r = s.run([CLAVE]);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /Nada que hacer/);
    assert.equal(whole().length, 1, "the waiting list is in no backup, and its database is gone");
    healthy(s, "nueva");
  });

  test(`deletes nothing and stays open when the backup was ${how} and another cannot be made`, () => {
    for (const fail of how === "deleted" ? ["copia", "restaurar", "filas", "sin-age,apt"] : ["copia"]) {
      const { s, copies, whole } = cutAfterOpening();
      damage(copies()[0]);
      const same = s.run([CLAVE], { fail });
      assert.equal(same.status, 0, same.out);
      assert.match(same.stdout, /AVISO: Los datos de antes de la última actualización siguen guardados/, fail);
      assert.doesNotMatch(same.stdout, /NADIE/);
      s.release("72-sin-espera", "otra");
      const newer = s.run([CLAVE], { fail });
      assert.equal(newer.status, 1, newer.out);
      assert.match(newer.stdout, /siguen guardados en el servidor, porque no he podido[\s\S]*Cómo queda: La aplicación está abierta/, fail);
      assert.equal(s.read(join(s.est, "db/opencovers_antes/filas")).match(/espera-/g).length, 20, fail);
      assert.equal(s.running(), "nueva");
      const r = update(s);
      assert.equal(r.status, 0, r.out);
      assert.ok(whole().length >= 1);
      healthy(s, "otra");
    }
  });
}

const llaves = (s) => s.at("etc/opencovers/backup-recipients.txt");
const withoutKey = {
  missing: (f) => rmSync(f),
  empty: (f) => writeFileSync(f, ""),
  "only a comment": (f) => writeFileSync(f, "# la clave de copias\n"),
};
const howToPutIt = /ssh -t operador@servidor\.test "sudo sh -c 'mkdir -p \/etc\/opencovers; echo age1\.\.\. > \/etc\/opencovers\/backup-recipients\.txt'"/;
for (const [how, breaks] of Object.entries(withoutKey)) {
  test(`asks for the owner's backup key when its file is ${how}, and updates with a good one`, () => {
    const s = installed();
    const next = s.release();
    breaks(llaves(s));
    const r = s.run([CLAVE, COPIA, "sí"]);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /no hay ninguna clave tuya que sirva para cerrar las copias de seguridad/);
    assert.equal(s.read(llaves(s)), COPIA);
    assert.equal(s.version(), next);
    healthy(s, "nueva");
  });

  // [what is answered, what it must say]. Nobody answering is the end of the input: there is no screen.
  for (const [who, answers, says] of [
    ["the key typed is not one", ["hola", "hola", "hola"], /PARADO en el paso 6:[\s\S]*lo que has escrito no es lo que hace falta/],
    ["the key typed has a wrong letter", [COPIA_MAL, "sí"], /PARADO en el paso 8:[\s\S]*no es correcta/],
    ["nobody answers", [], /PARADO en el paso 6:[\s\S]*no hay ninguna clave tuya[^\n]*no has contestado/],
  ]) {
    test(`stops before touching anything when the file of the owner's backup key is ${how} and ${who}`, () => {
      const s = installed();
      s.release();
      breaks(llaves(s));
      const before = [s.version(), s.read(llaves(s)), s.read(join(s.est, "db/opencovers/filas"))];
      const r = s.run([CLAVE, ...answers]);
      assert.equal(r.status, 1, r.out);
      assert.match(r.stdout, says);
      assert.match(r.stdout, howToPutIt);
      assert.match(r.stdout, /Cómo queda: La aplicación (sigue|está) abierta/);
      assert.doesNotMatch(r.stdout, /NADIE|@PONER/);
      assert.deepEqual([s.version(), s.read(llaves(s)), s.read(join(s.est, "db/opencovers/filas"))], before);
      assert.ok(!existsSync(s.at("var/backups/opencovers-actualizaciones")), "a backup was made that the owner cannot open");
      assert.doesNotMatch(s.read(join(s.est, "argv.log")), / build .*opencovers-nueva|opencovers-nueva .* build |RENAME/);
      assert.ok(!existsSync(`${llaves(s)}.nueva`));
      healthy(s, "1");
    });
  }

  test(`deletes nothing without a backup for the owner when the file of their key is ${how}`, () => {
    const { s, copies, whole } = cutAfterOpening();
    rmSync(copies()[0]);
    breaks(llaves(s));
    const same = s.run([CLAVE]);
    assert.equal(same.status, 0, same.out);
    assert.match(same.stdout, /AVISO: Los datos de antes[^\n]*no hay ninguna clave tuya/);
    assert.match(same.stdout, howToPutIt);
    assert.equal(copies().length, 0);
    s.release("72-sin-espera", "otra");
    assert.equal(s.run([CLAVE]).status, 1);
    assert.equal(s.read(join(s.est, "db/opencovers_antes/filas")).match(/espera-/g).length, 20);
    assert.equal(s.running(), "nueva");
    const r = s.run([CLAVE, COPIA, "sí"]);
    assert.equal(r.status, 0, r.out);
    assert.ok(whole().length >= 1);
    healthy(s, "otra");
  });
}

test("keeps aside a key file with a line that is not a key, since another line may be somebody's", () => {
  const s = installed();
  s.release();
  const both = `age1${"p".repeat(58)}\nno es una clave`;
  writeFileSync(llaves(s), `${both}\n`);
  const r = s.run([CLAVE, COPIA, "sí"]);
  assert.equal(r.status, 0, r.out);
  assert.equal(s.read(llaves(s)), COPIA);
  assert.equal(s.read(`${llaves(s)}.no-vale`), both);
});

test("closes the backup for the owner and for the update when the key file has no last line break", () => {
  const s = installed();
  s.release();
  writeFileSync(llaves(s), COPIA);
  const r = update(s);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(s.read(join(s.est, "destinatarios")).split("\n").filter(Boolean), [COPIA, "age1efimera"]);
});

test("builds again from nothing, in the same run, when the cache left empty programs in the image", () => {
  const s = installed();
  s.release();
  const r = update(s, { fail: "cache-rota" });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /Lo construyo otra vez desde cero/);
  assert.equal(s.migrations(), "71");
  healthy(s, "nueva");
});

test("the install does the same with its first images", () => {
  const s = server();
  const r = install(s, { fail: "cache-rota" });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /Lo construyo otra vez desde cero/);
  assert.equal(s.running(), "1");
});

test("does not stop the update for an application that was not stopped, since nobody can write to the renamed database", () => {
  const s = installed();
  s.release();
  const r = update(s, { fail: "mudo-parar", env: { FUERA: "a" } });
  assert.equal(r.status, 0, r.out);
  healthy(s, "nueva");
});

test("a way back that does nothing is not taken for done, and the next run finishes it", () => {
  const s = installed();
  s.release();
  const r = update(s, { fail: "migrar,mudo-volver", env: { FUERA: "a" } });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, closedFirst);
  assert.match(r.stdout, /No he podido devolver los datos a su sitio/);
  const again = update(s);
  assert.equal(again.status, 0, again.out);
  healthy(s, "nueva");
});

for (const mute of ["mudo-psql", "mudo-docker"]) {
  test(`never takes a server for an empty one because ${mute.slice(5)} ends well and says nothing`, () => {
    const s = installed();
    s.release();
    const r = update(s, { fail: mute });
    assert.equal(r.status, 1, r.out);
    assert.doesNotMatch(r.stdout, /todavía no tiene cuentas|se puede reservar\./);
    const again = update(s);
    assert.equal(again.status, 0, again.out);
    healthy(s, "nueva");
  });
}

test("does not guess the version in place when the whole download is gone", () => {
  const s = installed();
  s.release();
  rmSync(s.at("srv/opencovers/.git"), { recursive: true });
  for (const time of ["first", "second"]) {
    const r = update(s);
    assert.equal(r.status, 1, `${time}: ${r.out}`);
    assert.match(r.stdout, /falta la carpeta que dice qué versión/, time);
    assert.match(r.stdout, /Cómo queda: La aplicación está abierta y se puede reservar/, time);
    healthy(s, "1");
  }
});

test("keeps the one backup when it is whole", () => {
  const { s, copies, whole } = cutAfterOpening();
  const r = s.run([CLAVE]);
  assert.equal(r.status, 0, r.out);
  assert.equal(copies().length, 1);
  assert.equal(whole().length, 1);
  healthy(s, "nueva");
});

test("the backup of an update that went back does not pass for the one of the next", () => {
  const s = installed();
  s.release();
  update(s, { fail: "api-nueva" });
  assert.ok(existsSync(s.at("etc/opencovers/copia-de-antes")));
  update(s, { fail: "copia" });
  assert.ok(!existsSync(s.at("etc/opencovers/copia-de-antes")));
});

/** What a power cut leaves in the download. A new file each time: the objects are shared with the origin. */
const put = (file, body) => {
  rmSync(file, { force: true });
  writeFileSync(file, body);
};
const zeros = (size) => Buffer.alloc(size);
const brokenGit = {
  "a reference of zeros": (g) => put(join(g, "refs/remotes/origin/main"), zeros(41)),
  "an empty reference": (g) => put(join(g, "refs/remotes/origin/main"), ""),
  "a HEAD of zeros": (g) => put(join(g, "HEAD"), zeros(41)),
  "packed references of zeros": (g) => put(join(g, "packed-refs"), zeros(200)),
  "an empty index": (g) => put(join(g, "index"), ""),
  "a configuration of zeros": (g) => put(join(g, "config"), zeros(200)),
  "a lock nobody holds": (g) => put(join(g, "index.lock"), ""),
  "empty objects": (g) => {
    for (const f of readdirSync(join(g, "objects"), { recursive: true })) if (/^..\/.{38}$/.test(f)) put(join(g, "objects", f), "");
  },
  "objects of zeros": (g) => {
    for (const f of readdirSync(join(g, "objects"), { recursive: true })) if (/^..\/.{38}$/.test(f)) put(join(g, "objects", f), zeros(80));
  },
};
for (const [what, breaks] of Object.entries(brokenGit)) {
  test(`mends a download that a power cut left with ${what}, and updates`, () => {
    const s = installed();
    const next = s.release();
    breaks(s.at("srv/opencovers/.git"));
    const r = update(s);
    assert.equal(r.status, 0, r.out);
    assert.equal(s.version(), next);
    assert.ok(existsSync(s.at("srv/opencovers/.env.prod")));
    healthy(s, "nueva");
  });
}

test("says that the server does not reach GitHub only when it does not", () => {
  const s = installed();
  s.release();
  git(s.at("srv/opencovers"), "remote", "set-url", "origin", join(s.dir, "no-existe"));
  const r = update(s);
  assert.match(r.stdout, /PARADO en el paso 8:[\s\S]*El servidor no llega a la página de donde se descarga OpenCovers/, r.out);
});

test("installs age when the server lacks it, and names it when it cannot", () => {
  const s = installed();
  const next = s.release();
  const r = update(s, { fail: "sin-age,apt" });
  assert.match(r.stdout, /PARADO en el paso 8:[\s\S]*Falta «age» en el servidor[\s\S]*sudo apt install age/, r.out);
  assert.match(r.stdout, /Cómo queda: La aplicación está abierta/);
  const again = update(s, { fail: "sin-age" });
  assert.equal(again.status, 0, again.out);
  assert.equal(s.version(), next);
});

test("a version from before /health/ready is not taken for closed", () => {
  const s = installed();
  s.release();
  const r = s.run([CLAVE, "no"], { fail: "sin-ready" });
  assert.match(r.stdout, /No has escrito sí/, r.out);
  assert.doesNotMatch(r.stdout, /NADIE|cerrada/);
});

test("never says that people can book while the database cannot save", () => {
  const s = installed();
  s.release();
  const r = update(s, { fail: "sin-escribir,api-nueva" });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, closedFirst);
  assert.match(r.stdout, /el servidor no puede guardar reservas/);
  assert.doesNotMatch(r.stdout, /que funciona|se puede reservar\.|No he cambiado nada/);
});

test("says that perhaps nobody can book when the web answers and the database cannot be asked", () => {
  const s = installed();
  s.release();
  const r = update(s, { fail: "sin-leer" });
  assert.match(r.stdout, /\nATENCIÓN: PUEDE QUE AHORA MISMO NADIE PUEDA RESERVAR\.\nPARADO/, r.out);
  assert.doesNotMatch(r.stdout, /AHORA MISMO NADIE PUEDE RESERVAR/);
});

test("says one thing only when it opened the application and then cannot ask the database", () => {
  const s = installed();
  s.release();
  for (const what of ["api", "web"]) rmSync(join(s.est, `corre-${what}`));
  const r = update(s, { fail: "sin-leer-abierta,disco" });
  assert.match(r.stdout, /\nATENCIÓN: PUEDE QUE AHORA MISMO NADIE PUEDA RESERVAR\.\nPARADO/, r.out);
  assert.match(r.stdout, /Cómo queda: No sé si se puede reservar: no se puede leer la base de datos\./);
  assert.doesNotMatch(r.stdout, /No se puede reservar|Sigue cerrada/);
});

test("names the full disk when the server has no room for the script itself", () => {
  const s = installed();
  s.release();
  const r = update(s, { fail: "tmp-lleno" });
  assert.match(r.stdout, /Qué ha pasado: el disco del servidor está lleno/, r.out);
  assert.doesNotMatch(r.stdout, /conexión a internet/);
});

test("a rehearsal over an update left half way says to run the command without the word", () => {
  const s = installed();
  s.release();
  const half = join(s.est, "db");
  cpSync(join(half, "opencovers"), join(half, "opencovers_antes"), { recursive: true });
  writeFileSync(join(half, "opencovers/comentario"), "OpenCovers update copy\n");
  writeFileSync(join(half, "opencovers/solo_lectura"), "");
  git(s.at("srv/opencovers"), "fetch", "-q", "origin");
  git(s.at("srv/opencovers"), "checkout", "-q", "--detach", "origin/main");
  const r = s.run(["servidor.test", CLAVE], { args: ["ensayo"] });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, /Qué ha pasado: ahora mismo nadie puede reservar: la aplicación está cerrada a mitad de una actualización\.\nQué hacer: Lanza la misma orden sin la palabra «ensayo»/);
  assert.deepEqual(s.databases(), ["opencovers", "opencovers_antes"]);
});

test("a Docker that does not answer stops the run, unless the install had not got as far as its configuration", () => {
  const s = installed();
  const r = s.run([CLAVE], { fail: "docker-mudo" });
  assert.match(r.stdout, /\(Docker\) no responde[\s\S]*reiniciar no lo arregla: pide ayuda\.\n/, r.out);
  const t = server();
  assert.match(install(t, { fail: "base" }).stdout, /PARADO en el paso 11:/);
  assert.match(t.run([CLAVE], { fail: "docker-mudo" }).stdout, /pide ayuda\. Si alguien ha llegado a abrir OpenCovers en este servidor[^\n]* empieza de cero/);
  const u = server();
  assert.equal(install(u, { fail: "preparar" }).status, 1);
  const again = install(u, { fail: "docker-mudo" });
  assert.equal(again.status, 0, again.out);
});

test("does not talk about bookings when the busy server is on its first install", () => {
  const s = server();
  assert.doesNotMatch(install(s, { fail: "ocupado" }).stdout, /nadie pueda reservar/i);
});

const HOUR = 3600;
/** The hourly backup as `backup-setup.sh` and `backup.sh` leave it: a dump, and the mark of the last run that ended well. */
const hourly = (s, { good, dump = true, configured = true } = {}) => {
  const dir = s.at("var/backups/opencovers");
  const name = "opencovers-2026-12-20T0520.dump.age";
  mkdirSync(dir, { recursive: true });
  if (configured) writeFileSync(s.at("etc/opencovers/backup.env"), "");
  if (dump) writeFileSync(join(dir, name), "x");
  if (good !== undefined) writeFileSync(join(dir, ".last-good"), `${Math.floor(Date.now() / 1000) - good} 20-12-2026 05:20 ${name}\n`);
  return dir;
};
const NOT_GOOD = "AVISO: NO TIENES UNA COPIA DE SEGURIDAD BUENA DE LAS ÚLTIMAS 24 HORAS.";
const NOT_KNOWN = "AVISO: NO SÉ SI TIENES UNA COPIA DE SEGURIDAD BUENA DE LAS ÚLTIMAS 24 HORAS.";
/** Both warnings: one in step 3, before anything is asked or done, and one that is the last thing on the screen. */
const warned = (r, title, says) => {
  const [before, ...parts] = r.stdout.split(`\n${title}\n`);
  assert.equal(parts.length, 2, `it has to say it twice\n${r.out}`);
  const [start, end] = parts;
  assert.match(before, /\nPaso 3\. (?![\s\S]*\nPaso 4\.)/, "the first one comes in step 3");
  assert.match(start, /\nPaso 4\. /);
  assert.match(end, /Si el servidor se estropea, puedes perder las reservas\.\n {2}Qué hacer: /);
  assert.ok(end.split("\n").filter(Boolean).every((l) => l.startsWith("  ")), `something comes after the last one:\n${end}`);
  for (const part of parts) assert.match(part, says);
};
const RUN_ONE = /ssh -t operador@servidor\.test "(date; )?sudo systemctl start opencovers-backup; sudo journalctl/;

// [what the server holds, what to do to it, the title, what it says]
const badBackups = [
  ["no backup at all", () => {}, NOT_GOOD, /No consta ninguna copia buena de cada hora\.[\s\S]*Ponlas hoy: https:\S+#parte-4-la-copia-de-cada-hora/],
  ["backup.env and no backup", (s) => hourly(s, { dump: false }), NOT_GOOD, /No consta ninguna copia buena de cada hora\./],
  ["a good one of 25 hours ago", (s) => hourly(s, { good: 25 * HOUR }), NOT_GOOD, /es de hace 25 horas \(20-12-2026 a las 05:20, hora UTC\)/],
  ["a good one of a minute over 24 hours", (s) => hourly(s, { good: 24 * HOUR + 60 }), NOT_GOOD, /es de hace 24 horas/],
  ["a good one of five days ago", (s) => hourly(s, { good: 5 * 24 * HOUR }), NOT_GOOD, /es de hace 5 días/],
  ["a dump of now whose run failed, after a good one of 25 hours ago", (s) => writeFileSync(join(hourly(s, { good: 25 * HOUR }), "opencovers-2026-12-21T0620.dump.age"), "x"), NOT_GOOD, /es de hace 25 horas/],
  ["the mark of a file that is gone", (s) => hourly(s, { good: HOUR, dump: false }), NOT_GOOD, /No consta ninguna copia buena de cada hora\./],
  ["a clock that was put back", (s) => hourly(s, { good: -2 * HOUR }), NOT_KNOWN, /una fecha que aún no ha llegado[^\n]*El reloj del servidor ha cambiado[\s\S]*La primera línea que sale es la hora del servidor/],
  ["a clock that was put forward", (s) => hourly(s, { good: 40 * 24 * HOUR }), NOT_GOOD, /es de hace 40 días/],
  ["a mark that a power cut left empty", (s) => writeFileSync(join(hourly(s), ".last-good"), ""), NOT_KNOWN, /No he podido leer/],
  ["a mark that cannot be read", (s) => mkdirSync(join(hourly(s), ".last-good")), NOT_KNOWN, /No he podido leer/],
  ["a folder on a disk that is not there", (s) => { mkdirSync(s.at("var/backups"), { recursive: true }); symlinkSync("/no-existe", s.at("var/backups/opencovers")); writeFileSync(s.at("etc/opencovers/backup.env"), ""); }, NOT_KNOWN, /No he podido leer/],
];
for (const [holds, prepare, title, says] of badBackups) {
  test(`updates all the same, and warns at the start and at the end, with ${holds}`, () => {
    const s = installed();
    prepare(s);
    const next = s.release();
    const r = update(s);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /HECHO\. OpenCovers está actualizado/);
    assert.equal(s.version(), next);
    warned(r, title, says);
    if (holds !== "no backup at all") warned(r, title, RUN_ONE);
  });
}

test("believes the real backup.sh: a run that failed after writing its file is no backup, and one that did everything is", () => {
  const s = installed();
  const dir = hourly(s, { dump: false });
  const programs = join(s.dir, "programas");
  mkdirSync(programs);
  executable(join(programs, "age"), '#!/usr/bin/env bash\n{ echo age-encryption.org/v1; cat; } > "$4"\n');
  executable(join(programs, "docker"), "#!/usr/bin/env bash\nhead -c 2000 /dev/zero\n");
  const backup = (remote) => {
    executable(join(programs, "rclone"), `#!/usr/bin/env bash\nexit ${remote}\n`);
    return spawnSync("bash", [join(root, "scripts/backup.sh"), "-f", s.at("srv/opencovers/compose.prod.yaml"), "-e", s.at("srv/opencovers/.env.prod"), "-r", s.at("etc/opencovers/backup-recipients.txt"), "-d", dir], {
      env: { ...process.env, PATH: `${programs}:${process.env.PATH}`, BACKUP_REMOTE: "rclone:caja:oc" },
    }).status;
  };
  assert.equal(backup(1), 1);
  assert.equal(readdirSync(dir).length, 1, "the file of the failed run is there");
  warned(s.run([CLAVE]), NOT_GOOD, /No consta ninguna copia buena de cada hora\./);
  assert.equal(backup(0), 0);
  const r = s.run([CLAVE]);
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.stdout, /AVISO/, r.out);
});

test("says nothing about the hourly backup when the last good one is of the last 24 hours", () => {
  for (const good of [0, 23 * HOUR]) {
    const s = installed();
    hourly(s, { good });
    s.release();
    const r = update(s);
    assert.equal(r.status, 0, r.out);
    assert.doesNotMatch(r.stdout, /AVISO|copia de seguridad buena|copias? (buena )?de cada hora/i, r.out);
  }
});

test("the backup of the update itself does not count as the hourly one", () => {
  const s = installed();
  s.release();
  assert.equal(update(s).status, 0);
  assert.equal(readdirSync(s.at("var/backups/opencovers-actualizaciones")).length, 1);
  s.release("72", "otra");
  warned(update(s), NOT_GOOD, /No consta ninguna/);
  assert.match(readFileSync(join(s.est, "marca"), "utf8"), /^(0\n)+$/, "and it is told to leave no mark");
});

test("warns of the hourly backup however the run ends, and the way it ends does not change", () => {
  const s = installed();
  hourly(s, { good: 25 * HOUR });
  const same = s.run([CLAVE]);
  assert.equal(same.status, 0, same.out);
  assert.match(same.stdout, /Nada que hacer/);
  warned(same, NOT_GOOD, /hace 25 horas/);
  s.release();
  const rehearsal = s.run(["servidor.test", CLAVE, "sí"], { args: ["ensayo"] });
  assert.equal(rehearsal.status, 0, rehearsal.out);
  warned(rehearsal, NOT_GOOD, /hace 25 horas/);
  const no = s.run([CLAVE, "no"]);
  assert.equal(no.status, 1, no.out);
  warned(no, NOT_GOOD, /hace 25 horas/);
  const stopped = update(s, { fail: "copia" });
  assert.equal(stopped.status, 1, stopped.out);
  assert.match(stopped.stdout, /PARADO en el paso 9/);
  warned(stopped, NOT_GOOD, /hace 25 horas/);
});

test("a new install says that it is normal to have no hourly backup yet, and what is missing before opening", () => {
  const r = install(server());
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.stdout, /AVISO/);
  const [start, end] = r.stdout.split("\nPaso 4. ");
  assert.match(start, /aún no hay ninguna\. En una instalación nueva es normal/);
  assert.match(end, /HECHO[\s\S]*Te falta un paso antes de abrir[\s\S]*en una instalación nueva es normal[\s\S]*Un restaurante real no abre sin ellas y sin haber probado a recuperar una\.\n[^\n]*#parte-4-la-copia-de-cada-hora\n[^\n]*#parte-6-ensayo-de-restauración\n$/);
});

test("says so when a copy with guest data cannot be deleted, and the next run deletes it", () => {
  const s = installed();
  s.release();
  const r = update(s, { fail: "borrar" });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, /No he podido borrar una copia de trabajo de los datos/);
  assert.match(r.stdout, /Cómo queda: La aplicación está abierta con la versión 0\.4\.1 y se puede reservar/);
  const again = s.run([CLAVE]);
  assert.equal(again.status, 0, again.out);
  assert.match(again.stdout, /se cortó cuando ya estaba abierta/);
  assert.doesNotMatch(again.stdout, /NADIE/, "it says that nobody can book, and they can");
  assert.deepEqual(s.databases(), ["opencovers"]);
});

// An install that stopped at its last check, with the app already in use.
const halfInstalled = () => {
  const s = server();
  const r = install(s, { fail: "https" });
  assert.match(r.stdout, /PARADO en el paso 12:/, r.out);
  writeFileSync(join(s.est, "cuentas"), "");
  return s;
};

test("treats an unfinished install with accounts as an update, with its copy first", () => {
  const s = halfInstalled();
  const old = s.version();
  s.release();
  const r = update(s, { fail: "api-nueva" });
  assert.match(r.stdout, /OpenCovers ya está instalado: se actualiza/, r.out);
  assert.match(r.stdout, /He dejado la versión de antes, que funciona/);
  assert.equal(s.version(), old);
  assert.equal(readdirSync(s.at("var/backups/opencovers-actualizaciones")).length, 1);
  const again = update(s);
  assert.equal(again.status, 0, again.out);
  assert.ok(!existsSync(s.at("etc/opencovers/instalando")));
});

test("does not redo an install over accounts it could not see at first, nor over a database it cannot read", () => {
  for (const [fail, says] of [["sin-leer-una", /hay que actualizarlo, no instalarlo/], ["sin-leer", /No puedo leer la base de datos/]]) {
    const s = halfInstalled();
    const old = s.version();
    s.release();
    // The first run could not ask the database, so it takes the server for a new one until it can.
    const r = s.run([CLAVE, "sí"], { fail });
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /PARADO en el paso 8:/, r.out);
    assert.match(r.stdout, says);
    assert.equal(existsSync(s.at("etc/opencovers/instalando")), fail === "sin-leer", "the note stays only while no data has been seen");
    assert.equal(s.version(), old);
    assert.equal(s.migrations(), "70");
  }
});

const startOver = /reinstala|empezar de cero|empieza de cero|ningún dato/i;

test("every sentence about missing data or reinstalling is in the list that the other tests check", () => {
  const about = /ning[uú]n dato|no hay (datos|cuentas)|no t(iene|en[ií]a)n? (datos|cuentas)|sin (datos|cuentas)|reinst[aá]l|de cero|b[oó]rra(lo|la|los|las)\b|uno vacío/i;
  const lines = readFileSync(script, "utf8").split("\n").filter((l) => !/^\s*#/.test(l) && about.test(l));
  for (const line of lines) assert.ok(Object.keys(frases).some((text) => line.includes(text)), `not in the list: ${line.trim()}`);
  for (const text of Object.keys(frases)) assert.ok(lines.some((l) => l.includes(text)), `no longer in the script: ${text}`);
});

test("says that the application has no accounts only when it has read the database", () => {
  const s = server();
  const first = install(s, { fail: "sin-entrada" });
  assert.match(first.stdout, /BIEN {2}se instala OpenCovers en él/, first.out);
  const read = s.run([CLAVE, "sí"], { fail: "sin-entrada" });
  assert.match(read.stdout, /BIEN {2}la aplicación todavía no tiene cuentas ni restaurantes: se instala/, read.out);
  for (const note of ["nueva", "base", "abierta", ""]) {
    writeFileSync(s.at("etc/opencovers/instalando"), note);
    const unread = s.run([CLAVE, "sí"], { fail: "sin-leer" });
    assert.match(unread.stdout, /BIEN {2}esta orden no llegó a terminar la instalación: la retomo/, unread.out);
  }
});

test("never orders to reinstall another Ubuntu without saying first who must not", () => {
  const s = server();
  writeFileSync(s.at("etc/os-release"), "ID=debian\nVERSION_ID=12\n");
  assert.match(install(s).stdout, /o no lo sabes, no lo reinstales: pide ayuda\. Si seguro que no, reinstálalo con Ubuntu 24\.04/);
});

// The first install stops as soon as it starts with PostgreSQL, and then somebody goes on without the command.
const cutAndThen = (files) => {
  const s = server();
  assert.match(install(s, { fail: "sin-entrada" }).stdout, /PARADO en el paso 11:/);
  assert.equal(s.read(s.at("etc/opencovers/instalando")), "base");
  writeFileSync(join(s.est, "cuentas"), "");
  for (const f of files) copyFileSync(join(s.est, `img/opencovers-${f.split("-")[1]}`), join(s.est, f));
  return s;
};
const APPLICATION = ["creado-api", "creado-web", "corre-api", "corre-web"];

test("forgets the first install once it sees data, so a later failure does not speak of starting over", () => {
  const s = cutAndThen(APPLICATION);
  const seen = s.run([CLAVE]);
  assert.match(seen.stdout, /Nada que hacer: ya tienes la última versión/, seen.out);
  assert.ok(!existsSync(s.at("etc/opencovers/instalando")), "the note of the first install is still there");
  for (const f of APPLICATION) rmSync(join(s.est, f));
  for (const fail of ["base", "sin-leer", "sin-postgres"]) {
    for (const time of ["first", "second"]) {
      const r = s.run([CLAVE, "sí"], { fail });
      assert.equal(r.status, 1, r.out);
      assert.doesNotMatch(r.stdout.replace("reinstales", ""), startOver, `${fail}, ${time}`);
    }
  }
});

test("a rehearsal sees the data and leaves even the note as it was", () => {
  const s = cutAndThen(APPLICATION);
  const r = s.run(["servidor.test", CLAVE], { args: ["ensayo"] });
  assert.match(r.stdout, /ya está instalado: se actualiza/, r.out);
  assert.equal(s.read(s.at("etc/opencovers/instalando")), "base");
});

test("says first not to reinstall when a backup was restored after the first install was cut and PostgreSQL then fails", () => {
  for (const fail of ["base,sin-leer", "sin-leer", "sin-entrada,sin-leer", "sin-postgres,sin-leer", "docker-mudo"]) {
    const s = cutAndThen([]);
    for (const time of ["first", "second"]) {
      const r = s.run([CLAVE, "sí"], { fail });
      assert.equal(r.status, 1, r.out);
      assert.match(r.stdout, /Si alguien ha llegado a abrir OpenCovers en este servidor o ha recuperado aquí una copia de seguridad, o no lo sabes, no reinstales ni borres nada: pide ayuda\./, `${fail}, ${time}: ${r.out}`);
      assert.doesNotMatch(r.stdout, /ningún dato|no hay datos|no tiene cuentas/, `${fail}, ${time}`);
    }
    // Once PostgreSQL works again, the data decides.
    assert.match(s.run([CLAVE, "sí"]).stdout, /ya está instalado: se actualiza/);
    assert.ok(!existsSync(s.at("etc/opencovers/instalando")));
  }
});
// What a power cut leaves of PostgreSQL: it does not start, it does not answer, or it does not let the application in.
const brokenPostgres = ["base", "sin-leer", "sin-entrada"];
for (const [first, how] of [["base", "fetched"], ["sin-entrada", "prepared"]]) {
  // Docker can also refuse to fetch it again over what the cut left.
  for (const fail of [...brokenPostgres, ...(how === "fetched" ? ["sin-postgres"] : [])]) {
    test(`says to start from an empty server when the first install was cut while PostgreSQL was being ${how} and then "${fail}" fails`, () => {
      const s = server();
      const cut = install(s, { fail: first });
      assert.match(cut.stdout, /PARADO en el paso 11:/, cut.out);
      assert.match(cut.stdout, /La base de datos no arranca/);
      assert.doesNotMatch(cut.stdout, startOver, "one failure may be only a slow server");
      const before = s.databases();
      for (const time of ["first", "second"]) {
        const r = s.run([CLAVE, "sí"], { fail });
        assert.equal(r.status, 1, `${time}: ${r.out}`);
        assert.match(r.stdout, /Qué ha pasado: La base de datos no funciona, y esta orden no llegó a terminar la primera instalación\./);
        assert.match(r.stdout, /Qué hacer: Si alguien ha llegado a abrir [^\n]* pide ayuda\. Si seguro que no, empieza de cero: reinstala Ubuntu 24\.04/);
        assert.ok(before.every((d) => s.databases().includes(d)), "the script deleted something");
      }
    });
  }
}

test("an install cut while PostgreSQL was being prepared goes on when PostgreSQL works", () => {
  const s = server();
  assert.match(install(s, { fail: "sin-entrada" }).stdout, /PARADO en el paso 11:/);
  const r = s.run([CLAVE, "sí"]);
  assert.equal(r.status, 0, r.out);
});

/** Servers where the application may have been open, whatever the note of the install says. */
const mayHaveData = {
  "was installed": () => installed(),
  "stopped at the last check, already open": () => halfInstalled(),
  "stopped while the application started": () => {
    const s = server();
    assert.match(install(s, { fail: "web" }).stdout, /PARADO en el paso 11:/);
    return s;
  },
  "has a note that a power cut emptied": () => {
    const s = halfInstalled();
    writeFileSync(s.at("etc/opencovers/instalando"), "");
    return s;
  },
  "somebody started by hand after the install stopped": () => {
    const s = server();
    install(s, { fail: "sin-entrada" });
    for (const f of ["creado-api", "creado-web", "cuentas"]) writeFileSync(join(s.est, f), "");
    return s;
  },
  "lost the note and the volume": () => {
    const s = installed();
    rmSync(join(s.est, "db/opencovers"), { recursive: true });
    return s;
  },
};
for (const [how, make] of Object.entries(mayHaveData)) {
  test(`never says to start from an empty server on one that ${how}`, () => {
    const like = make();
    for (const fail of [...brokenPostgres, "docker-mudo", "base,mudo-ps", "sin-postgres"]) {
      const s = server(like);
      s.release();
      for (const time of ["first", "second"]) {
        const { stdout, out } = s.run([CLAVE, "sí"], { fail });
        // With no Docker to ask, only the person knows that somebody opened it, so that screen leaves the condition to them.
        const said = how.startsWith("somebody") && fail === "docker-mudo" ? stdout.replace(/Si alguien ha llegado a abrir OpenCovers .*/, "") : stdout;
        assert.doesNotMatch(said.replace("reinstales", ""), startOver, `${fail}, ${time}: ${out}`);
      }
    }
  });
}

test("a server that cannot reach Docker Hub is not taken for a damaged one", () => {
  const s = server();
  for (const run of [install, (t, how) => t.run([CLAVE, "sí"], how)]) {
    const r = run(s, { fail: "sin-postgres,sin-registro" });
    assert.match(r.stdout, /no llega a la página de donde se descarga la base de datos[^\n]*\nQué hacer: Espera una hora/, r.out);
    assert.doesNotMatch(r.stdout, startOver);
  }
  assert.equal(resume(s).status, 0);
});

test("an update cut off by the connection finishes on the server, and the next run agrees", () => {
  const s = installed();
  const next = s.release();
  const r = update(s, { fail: "corte" });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, /\nATENCIÓN: PUEDE QUE AHORA MISMO NADIE PUEDA RESERVAR[^\n]*\nPARADO en el paso 9:/);
  assert.match(r.stdout, /se ha cortado la conexión/);
  assert.equal(s.version(), next);
  const again = s.run([CLAVE]);
  assert.match(again.stdout, /Nada que hacer/, again.out);
});

test("says on the next run that an update cut off by the connection went back, and forgets it after a good one", () => {
  const s = installed();
  const old = s.version();
  s.release();
  update(s, { fail: "corte,api-nueva" });
  assert.equal(s.version(), old);
  const again = s.run([CLAVE, "no"]);
  assert.match(again.stdout, /La última vez: La actualización no ha salido/, again.out);
  assert.equal(update(s).status, 0);
  assert.doesNotMatch(s.run([CLAVE]).stdout, /La última vez/);
});

test("a failure shows its own errors, not the ones of an earlier run", () => {
  const s = installed();
  s.release();
  writeFileSync(s.at("var/log/opencovers-instalar.log"), "ERROR: de otra vez\n", { flag: "a" });
  assert.doesNotMatch(update(s, { fail: "construir-nueva" }).stdout, /de otra vez/);
});

test("stops before asking for anything more while the server is still busy", () => {
  const s = installed();
  s.release();
  const r = update(s, { fail: "ocupado" });
  assert.match(r.stdout, /PARADO en el paso 3:/, r.out);
  assert.match(r.stdout, /todavía está trabajando en una orden anterior/);
});

test("says the connection dropped, never that the password is wrong or the application is down", () => {
  const s = installed();
  s.release();
  for (const at of ["sudo -n true", "sudo -k -S -p '' true", "-- mirar", "-- dns"]) {
    const r = s.run([CLAVE, "sí"], { env: { CORTE: at } });
    assert.equal(r.status, 1, `${at}\n${r.out}`);
    assert.match(r.stdout, /se ha cortado la conexión con el servidor/, `${at}\n${r.out}`);
    assert.doesNotMatch(r.stdout, /no entra|no es correcta|no responde|Reinicia el servidor|NADIE/, `${at}\n${r.out}`);
  }
});

test("refuses a wrong operator password before looking at the server", () => {
  const s = installed();
  s.release();
  const r = s.run(["mala", "mala", "mala"]);
  assert.match(r.stdout, /PARADO en el paso 2:/);
  assert.match(r.stdout, /contraseña de operador no es correcta/);
});

// macOS's bash 3.2 reads `$name»` as a variable called `name»`, and stops.
test("no variable touches a letter that bash 3.2 would take for part of its name", () => {
  assert.doesNotMatch(readFileSync(script, "utf8"), /\$[A-Za-z_]+[^\x00-\x7f]/);
});

test("every message that asks for help says what to send, and none points at a file of the repository", () => {
  const s = installed();
  s.release();
  assert.match(update(s, { fail: "copia" }).stdout, /copia esta pantalla desde «PARADO» y mándasela a quien te ayuda[\s\S]*No mandes nunca contraseñas/);
  const text = readFileSync(script, "utf8").split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
  assert.doesNotMatch(text, /\(guía|[^/n]docs\/|pide que miren/);
});
