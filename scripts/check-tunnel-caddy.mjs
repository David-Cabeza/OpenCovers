#!/usr/bin/env node
// compose.tunnel.yaml runs apps/web/Caddyfile unchanged and relies on its shape (ADR-0034): the file's global block
// takes the stack's own global options through CADDY_GLOBAL_OPTIONS, and every reverse_proxy to the API is the line
// `reverse_proxy {$API_UPSTREAM:api:3000}`, which the tunnel's API_UPSTREAM extends with the visitor's address.
// A route written another way would give every tunnel visitor one shared rate-limit budget again, so this fails.
// The stack serves two names, the staff host and the guest widget host, from that one file (amendment of ADR-0034,
// 2026-12-09). Both are site blocks of the one server in compose.tunnel.Caddyfile, so the one trusted hop there decides
// the visitor's address for both. This also fails if a site block sets its own trust, or the compose file loses a name.
// Plain Node, no dependencies. Usage: node scripts/check-tunnel-caddy.mjs
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(resolve(root, path), "utf8");
const errors = [];

const lines = read("apps/web/Caddyfile")
  .split("\n")
  .map((line, i) => ({ n: i + 1, text: line.trim() }))
  .filter(({ text }) => text && !text.startsWith("#"));

// The one block with no address: its braces stand alone at the start of a line.
const globalBlock = /^\{\n[\s\S]*?\n\}$/m.exec(read("apps/web/Caddyfile"))?.[0] ?? "";
if (!/^\t\{\$CADDY_GLOBAL_OPTIONS\}$/m.test(globalBlock)) {
  errors.push("apps/web/Caddyfile has no global block with `{$CADDY_GLOBAL_OPTIONS}`, where the tunnel stack pastes its trusted hop.");
}
if (/^\tservers\b/m.test(globalBlock)) {
  errors.push("apps/web/Caddyfile sets `servers` in its global block, which compose.tunnel.Caddyfile sets too.");
}
const proxies = lines.filter(({ text }) => /\breverse_proxy\b/.test(text));
if (proxies.length === 0) errors.push("apps/web/Caddyfile has no reverse_proxy. The check no longer matches the file.");
for (const { n, text } of proxies) {
  if (text !== "reverse_proxy {$API_UPSTREAM:api:3000}") {
    errors.push(`apps/web/Caddyfile:${n} \`${text}\` is not \`reverse_proxy {$API_UPSTREAM:api:3000}\`, so behind the tunnel it would not send the visitor's address.`);
  }
}
for (const { n, text } of lines) {
  if (text.includes("{$API_UPSTREAM") && !/\breverse_proxy\b/.test(text)) {
    errors.push(`apps/web/Caddyfile:${n} uses API_UPSTREAM outside a reverse_proxy line. The tunnel's value is a block there.`);
  }
}

if (!/^COPY apps\/web\/Caddyfile \/etc\/caddy\/Caddyfile$/m.test(read("apps/web/Dockerfile"))) {
  errors.push("apps/web/Dockerfile no longer copies the Caddyfile to /etc/caddy/Caddyfile, the path the image's Caddy runs.");
}
const compose = read("compose.tunnel.yaml");
const tunnelCaddy = read("compose.tunnel.Caddyfile");

// The two names: the staff site block (SITE_ADDRESS) and the widget one (WIDGET_ADDRESS), both reaching the API only
// through the reverse_proxy line checked above.
const blockHeads = read("apps/web/Caddyfile").match(/^\{\$[A-Z_]+:[^}]*\} \{$/gm) ?? [];
for (const name of ["SITE_ADDRESS", "WIDGET_ADDRESS"]) {
  if (!blockHeads.some((head) => head.startsWith(`{$${name}:`))) {
    errors.push(`apps/web/Caddyfile has no site block addressed by {$${name}:...}, a name the tunnel stack serves.`);
  }
}
// The visitor's address comes from one trusted hop, set once for the server. A site block with its own trust would
// give one of the names another rule.
const trustLines = tunnelCaddy.split("\n").map((l) => l.trim()).filter((l) => /^(trusted_proxies|client_ip_headers)\b/.test(l));
if (trustLines.filter((l) => l.startsWith("trusted_proxies ")).join() !== "trusted_proxies static {$TUNNEL_HOP}/32") {
  errors.push("compose.tunnel.Caddyfile must trust exactly one hop, `trusted_proxies static {$TUNNEL_HOP}/32`.");
}
if (!trustLines.includes("client_ip_headers Cf-Connecting-Ip") || !tunnelCaddy.includes("trusted_proxies_strict")) {
  errors.push("compose.tunnel.Caddyfile must read `client_ip_headers Cf-Connecting-Ip` with `trusted_proxies_strict`.");
}
if (/\b(trusted_proxies|client_ip_headers)\b/.test(read("apps/web/Caddyfile"))) {
  errors.push("apps/web/Caddyfile sets its own trusted_proxies or client_ip_headers. Only compose.tunnel.Caddyfile decides who is trusted, for both names.");
}
// Both names and the way in: the widget's name is required and fed to the API and to Caddy, DIETARY is the instance's
// own choice, and no port is published.
for (const needed of [
  "WIDGET_ADDRESS: http://${WIDGET_ADDRESS:?",
  "WIDGET_ADDRESS: ${WIDGET_ADDRESS:?",
  "DIETARY: ${DIETARY:-off}",
  'SITE_ADDRESS: ":80"',
  "ports: !reset []",
]) {
  if (!compose.includes(needed)) errors.push(`compose.tunnel.yaml no longer has \`${needed}\`.`);
}
if (/^\s+ports:\s*$/m.test(compose)) errors.push("compose.tunnel.yaml publishes a port.");
if (/widget\.invalid/.test(compose)) errors.push("compose.tunnel.yaml names widget.invalid again. The tunnel stack serves the widget.");
for (const needed of [
  "header_up X-Forwarded-For {client_ip}",
  "CADDY_GLOBAL_OPTIONS: import /etc/caddy/tunnel.Caddyfile",
  "target: /etc/caddy/tunnel.Caddyfile",
  "ipv4_address: *tunnel_hop",
  "TUNNEL_HOP: *tunnel_hop",
]) {
  if (!compose.includes(needed)) errors.push(`compose.tunnel.yaml no longer has \`${needed}\`.`);
}

if (errors.length) {
  console.error(`check-tunnel-caddy: ${errors.length} problem(s)\n${errors.map((e) => `- ${e}`).join("\n")}`);
  process.exit(1);
}
console.log(`check-tunnel-caddy: ok, ${proxies.length} reverse_proxy lines in the staff and widget site blocks carry the visitor's address from one trusted hop`);
