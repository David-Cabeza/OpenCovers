#!/usr/bin/env node
// compose.tunnel.yaml runs apps/web/Caddyfile unchanged and relies on its shape (ADR-0034): the image keeps the file
// at /etc/caddy/Caddyfile, the file has no global options of its own, and every reverse_proxy to the API is the line
// `reverse_proxy {$API_UPSTREAM:api:3000}`, which the tunnel's API_UPSTREAM extends with the visitor's address.
// A route written another way would give every tunnel visitor one shared rate-limit budget again, so this fails.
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

if (lines[0]?.text === "{") {
  errors.push("apps/web/Caddyfile:1 opens a global options block. Move its options into compose.tunnel.Caddyfile too.");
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
  errors.push("apps/web/Dockerfile no longer copies the Caddyfile to /etc/caddy/Caddyfile, the path compose.tunnel.Caddyfile imports.");
}
if (!/^import \/etc\/caddy\/Caddyfile$/m.test(read("compose.tunnel.Caddyfile"))) {
  errors.push("compose.tunnel.Caddyfile no longer imports /etc/caddy/Caddyfile.");
}
const compose = read("compose.tunnel.yaml");
for (const needed of ["header_up X-Forwarded-For {client_ip}", "--config /etc/caddy/tunnel.Caddyfile", "ipv4_address: *tunnel_hop", "TUNNEL_HOP: *tunnel_hop"]) {
  if (!compose.includes(needed)) errors.push(`compose.tunnel.yaml no longer has \`${needed}\`.`);
}

if (errors.length) {
  console.error(`check-tunnel-caddy: ${errors.length} problem(s)\n${errors.map((e) => `- ${e}`).join("\n")}`);
  process.exit(1);
}
console.log(`check-tunnel-caddy: ok, ${proxies.length} reverse_proxy lines carry the visitor's address behind the tunnel`);
