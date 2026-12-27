#!/usr/bin/env bash
# Writes .env.prod for compose.prod.yaml from .env.prod.example, with every secret generated on this machine
# (docs/instalar.md). It never prints a secret and never overwrites a file.
#
#   sudo bash scripts/env-prod-init.sh [-o FILE]
#
# It asks for the two host names, the public half of the blocking key and, optionally, the Resend key. The answers can
# also be piped in, one per line, in that order. The messages are in Spanish: they are read next to the Spanish guide.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
out=$root/.env.prod
while getopts "o:" opt; do
  case "$opt" in
    o) out=$OPTARG ;;
    *) echo "usage: env-prod-init.sh [-o FILE]" >&2; exit 2 ;;
  esac
done

fail() { printf 'ERROR: %s. No se ha escrito nada\n' "$*" >&2; exit 1; }
# read fails at the end of the input, which leaves the answer empty and the check below to refuse it.
ask() { printf '%s: ' "$1" >&2; IFS= read -r "${@:3}" "$2" || true; }
host() {
  [[ "$1" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] \
    || fail "'$1' no es un nombre de dominio: minúsculas, sin https:// ni barras, como app.example.com"
}

[ -f "$root/.env.prod.example" ] || fail "no encuentro .env.prod.example"
[ ! -e "$out" ] || fail "$out ya existe y no se toca: sus claves son las que leen la base de datos"
command -v openssl > /dev/null || fail "falta openssl"

app="" book="" blocking="" resend="" from=""
ask "Dominio de la aplicación del personal (ejemplo app.example.com)" app
host "$app"
ask "Dominio de las reservas de clientes (ejemplo book.example.com)" book
host "$book"
[ "$app" != "$book" ] || fail "los dos dominios tienen que ser distintos"

ask "Mitad PÚBLICA de la clave de bloqueo" blocking
# base64 of the DER encoding of an X25519 public key: a fixed 12-byte prefix and 32 bytes of key.
[[ "$blocking" =~ ^MCowBQYDK2VuAyEA[A-Za-z0-9+/]{43}=$ ]] \
  || fail "eso no es la mitad pública (60 caracteres que empiezan por MCowBQYDK2VuAyEA)"

ask "Clave de Resend, no se ve al pegarla (Intro para dejarlo sin correo)" resend -s
echo >&2
if [ -n "$resend" ]; then
  [[ "$resend" =~ ^re_[A-Za-z0-9_-]+$ ]] || fail "una clave de Resend empieza por re_"
  ask "Remitente (ejemplo Reservas <reservas@example.com>)" from
  [[ "$from" == *?@?* && "$from" != *[\"\$\\\`]* ]] || fail 'el remitente tiene que llevar una dirección con @, y no puede llevar ninguno de estos signos: " $ \ `'
fi

umask 077
tmp=$(mktemp "$out.XXXXXX")
trap 'rm -f "$tmp"' EXIT
cp "$root/.env.prod.example" "$tmp"

# Replaces the first `NAME=` or `# NAME=` line, or adds one. The value goes through the environment, never a command line.
put() {
  V=$2 awk -v name="$1" '
    !done && ($0 ~ "^" name "=" || $0 ~ "^# " name "=") { print name "=" ENVIRON["V"]; done = 1; next }
    { print }
    END { if (!done) print name "=" ENVIRON["V"] }
  ' "$tmp" > "$tmp.new"
  cat "$tmp.new" > "$tmp"
  rm -f "$tmp.new"
}

put SITE_ADDRESS "$app"
put PUBLIC_URL "https://$app"
put WIDGET_ADDRESS "$book"
put POSTGRES_PASSWORD "$(openssl rand -hex 24)"
put BETTER_AUTH_SECRET "$(openssl rand -base64 32)"
put BLOCKLIST_KEY "$(openssl rand -base64 32)"
put PUBLIC_CHALLENGE_SECRET "$(openssl rand -base64 32)"
put RESEND_KEY_ENCRYPTION_KEY "$(openssl rand -base64 32)"
put BLOCKING_PUBLIC_KEY "$blocking"
if [ -n "$resend" ]; then
  put RESEND_API_KEY "$resend"
  put RESEND_FROM_EMAIL "\"$from\""
fi

# ln, unlike mv, fails when the target appeared meanwhile.
ln "$tmp" "$out" || fail "$out ya existe"
echo "Escrito $out (solo lo lee su dueño). Guarda una copia en tu gestor de contraseñas."
