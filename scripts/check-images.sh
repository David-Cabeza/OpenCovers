#!/usr/bin/env bash
# Whether two built images carry the version in FOLDER, file by file (ADR-0059). Used by scripts/instalar.sh.
#
#   scripts/check-images.sh FOLDER API_IMAGE WEB_IMAGE
#
# FOLDER is a checkout of the version. A power cut can empty files inside Docker's build cache, and an empty program ends
# well and does nothing. So nothing here trusts an exit code: the images print the SHA-256 of what they hold, and this
# compares. The last line is printed only when everything matched:
#
#   check-images: 1234 files are the ones of this version
#
# It lives with the Dockerfiles it knows, because each version checks its own images.
set -euo pipefail
export LC_ALL=C

[ "$#" = 3 ] || { echo "usage: check-images.sh FOLDER API_IMAGE WEB_IMAGE" >&2; exit 2; }
folder=$1 api=$2 web=$3
docker_bin=${OC_DOCKER:-docker}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
total=0

# Both lists hold `SHA-256  path`. Every line of WANTED has to be in FOUND, and an empty WANTED proves nothing.
same() {
  local what=$1 wanted=$2 found=$3 missing
  # A section that never came is an empty one.
  touch "$wanted" "$found"
  sort -u "$wanted" > "$tmp/w"
  sort -u "$found" > "$tmp/f"
  [ -s "$tmp/w" ] || { echo "check-images: ERROR: $what: there is nothing to compare with" >&2; exit 1; }
  missing=$(comm -23 "$tmp/w" "$tmp/f")
  if [ -n "$missing" ]; then
    echo "check-images: ERROR: $what: $(wc -l <<< "$missing" | tr -d ' ') files are not the ones of this version, such as:" >&2
    head -n 3 <<< "$missing" | cut -d ' ' -f 3- >&2
    exit 1
  fi
  total=$((total + $(wc -l < "$tmp/w")))
}
# Prints what the image holds, in sections, and leaves each one in $tmp/SECTION. A program of the image that does nothing
# leaves its section empty, and `same` refuses that.
inside() {
  "$docker_bin" run --rm --network none --entrypoint sh "$1" -c "$2" < /dev/null > "$tmp/all"
  awk -v dir="$tmp" '/^== / { file = dir "/" $2; printf "" > file; next } { print > file }' "$tmp/all"
}
# The files of FOLDER that .dockerignore lets into an image.
sources() {
  (cd "$folder" && find "$@" \( -name node_modules -o -name dist -o -path apps/api/test \) -prune -o -type f -exec sha256sum {} +)
}

inside "$api" 'cd /app
  echo "== api"; find * -name node_modules -prune -o -type f -exec sha256sum {} +
  echo "== deps-sums"; cat /build-sums/deps
  echo "== deps"; find node_modules apps/api/node_modules /usr/local/share/corepack -type f -exec sha256sum {} +
  echo "== widget-sums"; cat /build-sums/widget'
sources package.json pnpm-lock.yaml pnpm-workspace.yaml apps/api > "$tmp/api-wanted"
same "the API" "$tmp/api-wanted" "$tmp/api"
same "the dependencies of the API" "$tmp/deps-sums" "$tmp/deps"
sources apps/widget > "$tmp/widget-wanted"
same "what the widget was built from" "$tmp/widget-wanted" "$tmp/widget-sums"
grep ' apps/widget/dist/' "$tmp/widget-sums" > "$tmp/widget-dist" || true
same "the widget" "$tmp/widget-dist" "$tmp/api"

inside "$web" 'cd /srv
  echo "== web"; find . -type f -exec sha256sum {} +
  echo "== web-sums"; cat /build-sums/web
  echo "== caddyfile"; sha256sum < /etc/caddy/Caddyfile'
sources apps/web > "$tmp/web-wanted"
same "what the staff app was built from" "$tmp/web-wanted" "$tmp/web-sums"
sed -n 's| apps/web/dist/| ./|p' "$tmp/web-sums" > "$tmp/web-dist"
same "the staff app" "$tmp/web-dist" "$tmp/web"
sha256sum < "$folder/apps/web/Caddyfile" > "$tmp/caddyfile-wanted"
same "the Caddyfile" "$tmp/caddyfile-wanted" "$tmp/caddyfile"

echo "check-images: $total files are the ones of this version"
