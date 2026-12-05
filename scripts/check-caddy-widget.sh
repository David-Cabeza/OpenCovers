#!/usr/bin/env bash
# Runs the shipped apps/web/Caddyfile in Caddy, in front of a stub API, and reads the headers each site block
# sends (ADR-0017 section 1, C41). Needs Docker. Usage: bash scripts/check-caddy-widget.sh
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
caddyfile=${CADDYFILE:-$root/apps/web/Caddyfile}
# The two hosts the check sends in the Host header. The demo stack uses the same Caddyfile with its own hosts:
#   STAFF_HOST=demo.opencovers.dev WIDGET_HOST=book.demo.opencovers.dev bash scripts/check-caddy-widget.sh
staff=${STAFF_HOST:-staff.test}
widget=${WIDGET_HOST:-book.test}
name="oc-caddy-check-$$"
cleanup() {
  docker rm -f "$name-api" "$name-caddy" "$name-caddy-demo" "$name-caddy-single" >/dev/null 2>&1 || true
  docker network rm "$name" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker network create "$name" >/dev/null
# The stub answers like the API: the widget page carries its own per-venue frame-ancestors.
docker run -d --name "$name-api" --network "$name" --network-alias api node:22-slim node -e '
require("http").createServer((req, res) => {
  const headers = { "Content-Type": "text/plain" };
  if (req.url.startsWith("/w/")) {
    headers["Content-Security-Policy"] = "default-src '"'self'"'; frame-ancestors '"'self'"' https://casa.example";
  }
  if (req.url === "/w/embed.js") {
    headers["Content-Type"] = "text/javascript; charset=utf-8";
    headers["Cross-Origin-Resource-Policy"] = "cross-origin";
    delete headers["Content-Security-Policy"];
  }
  if (["/r", "/r/waitlist"].includes(req.url.split("?")[0])) {
    headers["Content-Security-Policy"] = "default-src '"'self'"'; frame-ancestors '"'none'"'";
    headers["X-Frame-Options"] = "DENY";
  }
  let bytes = 0;
  req.on("data", (chunk) => (bytes += chunk.length));
  req.on("end", () => {
    res.writeHead(200, headers);
    res.end(`upstream xff=${req.headers["x-forwarded-for"]} bytes=${bytes}`);
  });
}).listen(3000)' >/dev/null
docker run -d --name "$name-caddy" --network "$name" --network-alias caddy \
  -e "SITE_ADDRESS=http://$staff" -e "WIDGET_ADDRESS=http://$widget" \
  -v "$caddyfile:/etc/caddy/Caddyfile:ro" caddy:2-alpine >/dev/null
# The same file with NOINDEX=on, as compose.demo.yaml sets it for the demo hosts.
docker run -d --name "$name-caddy-demo" --network "$name" --network-alias caddy-demo \
  -e "SITE_ADDRESS=http://$staff" -e "WIDGET_ADDRESS=http://$widget" -e NOINDEX=on \
  -v "$caddyfile:/etc/caddy/Caddyfile:ro" caddy:2-alpine >/dev/null
# One host, no WIDGET_ADDRESS: the guest API keeps answering on the staff host.
docker run -d --name "$name-caddy-single" --network "$name" --network-alias caddy-single \
  -e "SITE_ADDRESS=http://$staff" \
  -v "$caddyfile:/etc/caddy/Caddyfile:ro" caddy:2-alpine >/dev/null
sleep 2

# Prints the status line, the headers and the body of one request through Caddy, a 404 included. With a third
# argument it POSTs that many bytes, with a Content-Length, or chunked when the fourth argument is "chunked".
get() {
  docker exec -e "TARGET=${TARGET:-caddy}" "$name-api" node -e '
const [host, path, size, mode] = process.argv.slice(1);
const target = process.env.TARGET || "caddy";
const headers = { Host: host, "X-Forwarded-For": "203.0.113.9" };
const body = size ? Buffer.alloc(Number(size), 32) : null;
if (body && mode !== "chunked") headers["Content-Length"] = body.length;
const req = require("http").request({ host: target, port: 80, path, method: body ? "POST" : "GET", headers }, (res) => {
  let text = "";
  res.on("data", (chunk) => (text += chunk));
  res.on("end", () => {
    console.log(`HTTP/1.1 ${res.statusCode}`);
    for (const [k, v] of Object.entries(res.headers)) console.log(`${k}: ${v}`);
    console.log(text);
  });
});
req.on("error", (err) => console.log(`request error ${err.code}`));
if (body) for (let at = 0; at < body.length; at += 16384) req.write(body.subarray(at, at + 16384));
req.end();' "$@"
}

failures=0
check() {
  local label=$1 pattern=$2 out=$3 want=$4
  if grep -qiE -- "$pattern" <<<"$out"; then found=yes; else found=no; fi
  if [ "$found" = "$want" ]; then echo "ok    $label"; else echo "FAIL  $label"; failures=$((failures + 1)); fi
}

out=$(get "$staff" /w/pk_AAAAAAAAAAAAAAAAAAAAAA)
check "staff /w/*: 404" "HTTP/1.1 404" "$out" yes
check "staff /w/*: X-Frame-Options DENY" "X-Frame-Options: DENY" "$out" yes
check "staff /w/*: frame-ancestors 'none'" "Content-Security-Policy: .*frame-ancestors 'none'" "$out" yes
check "staff /w/*: never reaches the API" "upstream" "$out" no

out=$(get "$staff" /v1/public/pk_AAAAAAAAAAAAAAAAAAAAAA)
w=$(get "$staff" /w/pk_AAAAAAAAAAAAAAAAAAAAAA)
check "staff /v1/public/*: 404" "HTTP/1.1 404" "$out" yes
check "staff /v1/public/*: never reaches the API" "upstream" "$out" no
check "staff /v1/public/*: the same body as /w/*" "Aquí no hay nada que reservar" "$out" yes
[ "$(sed -n '/^$/,$p' <<<"$out")" = "$(sed -n '/^$/,$p' <<<"$w")" ] && echo "ok    staff /v1/public/*: identical body to /w/*" || { echo "FAIL  staff /v1/public/*: identical body to /w/*"; failures=$((failures + 1)); }
check "staff /v1/public/*: X-Frame-Options DENY" "X-Frame-Options: DENY" "$out" yes
check "staff /v1/public/*: frame-ancestors 'none'" "frame-ancestors 'none'" "$out" yes
out=$(get "$staff" /v1/public/pk_AAAAAAAAAAAAAAAAAAAAAA/reservations 100)
check "staff POST /v1/public/*: 404, never reaches the API" "upstream" "$out" no

out=$(get "$staff" /v1/venues/x/reservations)
check "staff /v1/venues/*: still reaches the API" "upstream" "$out" yes

# Single host (WIDGET_ADDRESS unset): nothing changes for /v1.
out=$(TARGET=caddy-single get "$staff" /v1/public/pk_AAAAAAAAAAAAAAAAAAAAAA)
check "single host /v1/public/*: reaches the API" "upstream" "$out" yes
out=$(TARGET=caddy-single get "$staff" /v1/venues/x/reservations)
check "single host /v1/venues/*: reaches the API" "upstream" "$out" yes

out=$(get "$widget" /w/pk_AAAAAAAAAAAAAAAAAAAAAA)
check "widget /w/*: 200 from the API" "upstream" "$out" yes
check "widget /w/*: no X-Frame-Options" "X-Frame-Options" "$out" no
check "widget /w/*: the API's frame-ancestors" "frame-ancestors 'self' https://casa.example" "$out" yes
check "widget /w/*: no frame-ancestors 'none'" "frame-ancestors 'none'" "$out" no
check "widget /w/*: client X-Forwarded-For replaced" "xff=203.0.113.9" "$out" no
check "widget: no Server header" "^ *Server:" "$out" no

out=$(get "$staff" /w/embed.js)
check "staff /w/embed.js: 404" "HTTP/1.1 404" "$out" yes
check "staff /w/embed.js: never reaches the API" "upstream" "$out" no

out=$(get "$widget" /w/embed.js)
check "widget /w/embed.js: 200 from the API" "upstream" "$out" yes
check "widget /w/embed.js: the API's script type" "Content-Type: text/javascript" "$out" yes
check "widget /w/embed.js: the API's Cross-Origin-Resource-Policy" "Cross-Origin-Resource-Policy: cross-origin" "$out" yes
check "widget /w/embed.js: nosniff" "X-Content-Type-Options: nosniff" "$out" yes
check "widget /w/embed.js: no X-Frame-Options" "X-Frame-Options" "$out" no

out=$(get "$widget" /v1/public/pk_AAAAAAAAAAAAAAAAAAAAAA)
check "widget /v1/public/*: 200 from the API" "upstream" "$out" yes
check "widget /v1/public/*: frame-ancestors 'none'" "Content-Security-Policy: .*frame-ancestors 'none'" "$out" yes
check "widget /v1/public/*: no X-Frame-Options" "X-Frame-Options" "$out" no

for page in /r /r/waitlist; do
  out=$(get "$staff" "$page?lang=en")
  check "staff $page: 404" "HTTP/1.1 404" "$out" yes
  check "staff $page: never reaches the API" "upstream" "$out" no
  out=$(TARGET=caddy-single get "$staff" "$page?lang=en")
  check "single host $page: 404" "HTTP/1.1 404" "$out" yes
  check "single host $page: never reaches the API" "upstream" "$out" no

  out=$(get "$widget" "$page?lang=en")
  check "widget $page: 200 from the API" "upstream" "$out" yes
  check "widget $page: the API's frame-ancestors 'none'" "Content-Security-Policy: .*frame-ancestors 'none'" "$out" yes
  check "widget $page: the API's X-Frame-Options DENY" "X-Frame-Options: DENY" "$out" yes
  check "widget $page: Referrer-Policy no-referrer" "Referrer-Policy: no-referrer" "$out" yes
done

out=$(get "$widget" /v1/public/pk_AAAAAAAAAAAAAAAAAAAAAA/reservations 65536)
check "widget body of 64 KB: reaches the API" "bytes=65536" "$out" yes
for mode in length chunked; do
  out=$(get "$widget" /v1/public/pk_AAAAAAAAAAAAAAAAAAAAAA/reservations 65537 "$mode")
  check "widget body over 64 KB ($mode): 413" "HTTP/1.1 413" "$out" yes
  check "widget body over 64 KB ($mode): not passed whole to the API" "bytes=65537" "$out" no
done

out=$(get "$staff" /v1/venues 1048576)
check "staff body of 1 MB: reaches the API" "bytes=1048576" "$out" yes
for mode in length chunked; do
  out=$(get "$staff" /v1/venues 1048577 "$mode")
  check "staff body over 1 MB ($mode): 413" "HTTP/1.1 413" "$out" yes
  check "staff body over 1 MB ($mode): not passed whole to the API" "bytes=1048577" "$out" no
done

for path in / /r/ /r/waitlist/ /r/other /api/auth/get-session /v1/venues/x/reservations /index.html; do
  out=$(get "$widget" "$path")
  check "widget $path: 404, not proxied" "HTTP/1.1 404" "$out" yes
done

# Search engines (hosted demo). Default Caddy: no header, /robots.txt is the staff app's, not ours. NOINDEX=on: both hosts.
for host in "$staff" "$widget"; do
  for path in /robots.txt /w/pk_AAAAAAAAAAAAAAAAAAAAAA /nothing; do
    out=$(get "$host" "$path")
    check "default $host $path: no X-Robots-Tag" "X-Robots-Tag" "$out" no
  done
  out=$(get "$host" /robots.txt)
  check "default $host /robots.txt: no Disallow" "Disallow" "$out" no
  for path in /robots.txt /w/pk_AAAAAAAAAAAAAAAAAAAAAA /v1/public/pk_AAAAAAAAAAAAAAAAAAAAAA /r /r/waitlist /nothing; do
    out=$(TARGET=caddy-demo get "$host" "$path")
    check "demo $host $path: X-Robots-Tag noindex, nofollow" "X-Robots-Tag: noindex, nofollow" "$out" yes
  done
  out=$(TARGET=caddy-demo get "$host" /robots.txt)
  check "demo $host /robots.txt: 200" "HTTP/1.1 200" "$out" yes
  check "demo $host /robots.txt: text/plain" "Content-Type: text/plain" "$out" yes
  check "demo $host /robots.txt: Disallow: /" "^Disallow: /$" "$out" yes
  check "demo $host /robots.txt: never reaches the API" "upstream" "$out" no
done
out=$(TARGET=caddy-demo get "$staff" /api/auth/get-session)
check "demo staff /api/*: X-Robots-Tag on proxied answers" "X-Robots-Tag: noindex, nofollow" "$out" yes

[ "$failures" -eq 0 ] && echo "all checks passed" || { echo "$failures check(s) failed"; exit 1; }
