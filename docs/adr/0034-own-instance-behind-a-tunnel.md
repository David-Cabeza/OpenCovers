# ADR-0034: An own demo instance runs behind a Cloudflare Tunnel, with one host name

- Status: Accepted (owner, 2026-12-02: an instance of its own for demos, on the current server behind a Cloudflare Tunnel; these details by merging the pull request that adds this record). Decision 6 amended on 2026-12-02 to bring back per-visitor rate limits. Amended on 2026-12-09 (a widget name and `DIETARY` per instance, see [Amendment](#amendment-of-2026-12-09-a-widget-name-and-dietary-per-instance)). Amended on 2026-12-27: no real guest data behind this tunnel (see [Amendment](#amendment-of-2026-12-27-no-tunnel-in-front-of-real-guest-data)). Nothing is deployed.
- Date: 2026-12-02
- Deciders: David Cabeza (owner)

## Context

The project needs an instance of its own to show the engine with an integration. The [hosted demo](0022-hosted-demo-sandbox.md) does not serve for that. It deletes a sandbox and its keys 14 days after the owner last signed in (since 2026-12-03, after 14 days without use: [ADR-0022](0022-hosted-demo-sandbox.md), amendment of that date). It caps the reservations of a sandbox, and a merge to `main` that touches the engine redeploys it.

The machine available for it also runs the hosted demo, whose Caddy holds ports 80 and 443. `compose.prod.yaml` publishes both and has Caddy get a certificate on them. The new stack must not touch the demo stack.

The [hardening guide](../hardening.md) said that a proxy in front of Caddy is not supported, and [ADR-0007](0007-rate-limiting.md) supports one trusted hop, Caddy. A tunnel adds a hop in front of it.

## Decision

1. `compose.tunnel.yaml` builds on `compose.prod.yaml` (`extends`) and adds `cloudflared`. Its project name is `opencovers-tunnel`, so its containers, networks, volumes and images are its own, and its secrets live in its own env file.
2. No service publishes a port. `cloudflared` connects out to Cloudflare, which serves the public name over HTTPS and sends each request down that connection to Caddy as plain HTTP on `web:80`.
3. `cloudflared` shares a network with `web` only. A route set in the Cloudflare dashboard cannot reach the API or the database, so Caddy stays the only door to the API, as ADR-0007 assumes.
4. There is one host name, for the staff app and the API. There is no widget host: `/w/*`, `/r` and `/v1/public/*` answer `404`. The proposed name is `restaurante.opencovers.dev`. It does not exist yet.
5. `PUBLIC_URL` is required and sets `BETTER_AUTH_URL` and `TRUSTED_ORIGINS`. The file fixes `SITE_ADDRESS`, `WIDGET_ADDRESS` and `DIETARY=off`, so the env file cannot change them. `DEMO_MODE` is not set.
6. `apps/web/Caddyfile`, `compose.prod.yaml` and the API do not change. Each visitor keeps a rate-limit budget of its own (amended, see [Per-visitor limits](#per-visitor-limits)):
   - `cloudflared` has a fixed address on the `edge` network, `10.213.34.2`. Docker hands other containers addresses from `10.213.34.8/29` only, so none can get it.
   - Caddy runs `compose.tunnel.Caddyfile`, which imports the image's `apps/web/Caddyfile` unchanged and adds one thing: on a request from that address only, the visitor's address is the one in `Cf-Connecting-Ip`. From any other address, the header is ignored and the visitor is the connection's own address.
   - `API_UPSTREAM` in `compose.tunnel.yaml` holds Caddyfile tokens that Caddy pastes after each `reverse_proxy` to the API, so each one sends that address as `X-Forwarded-For`. `TRUST_PROXY` stays `true`, and the API counts each visitor apart.
   - `scripts/check-tunnel-caddy.mjs`, run in CI by `pnpm check:docs`, fails when `apps/web/Caddyfile` changes in a way this no longer covers.
7. The instance holds invented data only.

The setup steps are in [deploy.md](../deploy.md#behind-a-cloudflare-tunnel).

## What was measured

These rows were measured before decision 6 was amended. The limits rows describe the stack without `compose.tunnel.Caddyfile`. [Per-visitor limits](#per-visitor-limits) has the measurements after it.

On 2026-12-02, on a development machine, with an HTTPS proxy (Caddy with its internal certificate) on `cloudflared`'s network standing in for Cloudflare. **No real tunnel and no Cloudflare account was used.** The stand-in kept the `Host` header and set `X-Forwarded-For` and `Cf-Connecting-Ip` to each visitor's address.

| Question | Result |
| --- | --- |
| Can the first account sign up through the hop? | Yes, in Chrome. The session cookie was `__Secure-`, `Secure` and `HttpOnly`. A second sign-up got `403`. |
| Does the session last? | Yes, across a page reload, an API restart, and `down` then `up` with the volumes kept. |
| Do an integrator's calls work? | `scripts/smoke.mjs` exited `0` in read-only and write mode, with the certificate verified. |
| What address does the API see? | The connector's. The sessions opened through the hop stored the stand-in container's address. |
| Are two visitors told apart by the limits? | No. After visitor A made 30 wrong sign-ins, the 31st got `429`, and so did the first sign-in of visitor B, from another address. B got `429` too with a forged `X-Forwarded-For`, `Cf-Connecting-Ip` and `X-Real-IP`. |
| Control, without the hop | Two containers that called `web:80` directly had separate budgets. One got its own 30 although it forged a different `X-Forwarded-For` on each call. |
| Sign-up | Visitor A got five `403` (sign-up closed) and then `429`. Visitor B's first sign-up got `429`. |
| What does a spent sign-in budget stop? | A sign-in with the right password got `429`. An open session kept reading, and `smoke.mjs` in write mode still exited `0`. After `restart api` the sign-in worked. |
| Is `Strict-Transport-Security` sent? | No. Caddy receives plain HTTP, so it does not add it. |
| What can a container in `cloudflared`'s place reach? | `web:80`. The API and the database did not resolve by name and did not answer by address. |
| Do the guest routes answer? | `/w/*`, `/r` and `/v1/public/*` gave `404`. |

## Per-visitor limits

Added on 2026-12-02, after the table above showed that every visitor shared one budget.

**What Cloudflare documents** ([HTTP headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/), read on 2026-12-02, not tested). `CF-Connecting-IP` "provides the client IP address connecting to Cloudflare to the origin web server" and contains "only one IP address". "When no Worker subrequest is triggered, `cf-connecting-ip` reflects the client's IP address". A Worker on the zone can change it. The page does not say in so many words what happens to a value the client sends, and no Cloudflare page says that `cloudflared` passes the header on. The managed transform "Remove visitor IP headers" removes it. Pseudo IPv4 in "Overwrite Headers" mode replaces it with an address hashed from the IPv6 address.

**Who can reach `web:80`, and what Caddy does with each.** Caddy trusts `Cf-Connecting-Ip` from `10.213.34.2/32` only, and with `trusted_proxies_strict` it reads a list in the header from the right.

| Sender | Address Caddy uses |
| --- | --- |
| `cloudflared`, with the header | The header's address. Without it, or with a value that is not an address, `cloudflared`'s own, so those visitors share one budget as before. |
| Any other container on the `edge` network | Its own. Docker gives them addresses from `10.213.34.8/29`, never `10.213.34.2`. |
| `api` and `db`, on the default network | Their own. |
| The host, and so any process on it | The gateway of the network it comes in on. The `edge` gateway is `10.213.34.8`, outside the trusted address. Trusting the whole subnet would have trusted the host. |

**Measured** on 2026-12-02 with Caddy 2.11.9, Docker Compose 2.40.3 and the stand-in described above, now running as the `cloudflared` service so that it held `10.213.34.2`. Like the real edge as documented, it set `Cf-Connecting-Ip` to the address that connected to it, replacing the client's. The driver and its log are outside the repository. **No real tunnel and no Cloudflare account was used.**

| Question | Result |
| --- | --- |
| Caddy's running config | One server on `:80`, `trusted_proxies` `10.213.34.2/32`, `client_ip_headers` `Cf-Connecting-Ip`, strict. All 8 `reverse_proxy` handlers dial `api:3000` and set `X-Forwarded-For` to the client address. |
| Can the env file change it? | No. With `TUNNEL_HOP`, `API_UPSTREAM` and `SITE_ADDRESS` set in the environment, the container had the file's values. |
| What address does the API see? | The visitor's. The session opened through the hop stored the address the stand-in saw for that visitor. |
| Two visitors through the hop | After visitor A made 30 wrong sign-ins, the 31st got `429`. Visitor B's first got `401`. Sign-up: A got five `403` (closed) and a `429`, and B's first got `403`. |
| Forged headers through the hop | Visitor B rotating `Cf-Connecting-Ip`, `X-Forwarded-For`, `X-Real-IP` and `True-Client-IP` got 30 and then `429`. Visitor D naming visitor C's address got 30 and then `429`, and C's next sign-in got `401`. |
| Straight to `web:80`, skipping the hop, with forged headers | A container on `edge`, a container on the default network, the `api` container and the host each got 30 and then `429`, rotating the header or naming visitor C or `10.213.34.2`. C's next sign-in through the hop got `401`. |
| Sign-up, session and integrator | Sign-up in Chrome, a reload, sign-out and sign-in worked. `scripts/smoke.mjs` exited `0` in read-only and write mode. The API logged no `X-Forwarded-For` warning. |

## Amendment of 2026-12-09: a widget name and `DIETARY` per instance

The owner decided that each customer instance needs a name for the guest widget and a `DIETARY` of its own. This amends decisions 2, 4 and 5 and the "guest channel" loss below. The earlier text stays as it was decided.

1. **Two public names.** The tunnel has two published applications, the staff name (`PUBLIC_URL`) and the widget name (`WIDGET_ADDRESS`, a bare host such as `book-restaurante.example.com`), and both point to `http://web:80`. `cloudflared` still reaches `web` only. Caddy tells the names apart by host with the shipped `apps/web/Caddyfile`, unchanged: the widget name has its own site block, `http://` plus `WIDGET_ADDRESS`, which `compose.tunnel.yaml` builds from the same variable the API reads. Plain HTTP, so Caddy asks for no certificate, and the API still builds `https://` links from the bare name.
2. **What each name serves.** The staff name keeps answering `404` to `/w/*`, `/r`, `/r/waitlist` and `/v1/public/*`. The widget name forwards `/w/*`, `/r`, `/r/waitlist`, `/favicon.ico` and `/v1/public/*` to the API and answers `404` to everything else: the staff app, `/api/*`, the rest of `/v1/*` and `/health`.
3. **One trusted hop for both.** The server options in `compose.tunnel.Caddyfile` trust `Cf-Connecting-Ip` from `10.213.34.2/32` only, and they apply to both site blocks. `API_UPSTREAM` is pasted after every `reverse_proxy` in both, so the widget name keeps per-visitor budgets, the proof-of-work budget among them ([#539](https://github.com/David-Cabeza/OpenCovers/pull/539)). `scripts/check-tunnel-caddy.mjs` now also fails when either site block is missing, when a site block sets its own trust, or when the hop is not the one address.
4. **`WIDGET_ADDRESS` is required** in the env file and must not share the staff name's host (the API refuses to start otherwise).
5. **`DIETARY` is the instance's own.** It defaults to `off` and an operator sets `on` in `.env.tunnel`. Any other value stops the API at startup, as everywhere. Health data goes through Cloudflare in clear (see "Privacy from the tunnel's operator" below): turning it on is the instance's controller's decision, taken with that in view.
6. **Not changed.** No port is published, `cloudflared` has no route to the API or the database, `apps/web/Caddyfile`, `compose.prod.yaml` and the API do not change.

**Measured** on 2026-12-09 with the stack from `compose.tunnel.yaml` running `db`, `api` and `web`, and a `curl` container holding `10.213.34.2` on the `edge` network in `cloudflared`'s place. **No real tunnel and no Cloudflare account was used.** Staff host (`Host: staff.example`): `/w/x`, `/r` and `/v1/public/nokey` gave `404`, `/` and `/health` `200`. Widget host (`Host: book.example.com`): `/`, `/health`, `/v1/venues` and `/api/auth/get-session` gave `404` from Caddy, `/r` `200`, `/favicon.ico` `204`, and `/v1/public/nokey` the API's JSON `venue_not_found`. With `RATE_LIMIT_PUBLIC_READ=3/15m`, visitor A named in `Cf-Connecting-Ip` got `404` three times and then `429`, visitor B's first call got `404`, A sending a two-address `X-Forwarded-For` was still `429`, and a container that was not the hop rotating `Cf-Connecting-Ip` got three calls and then `429`. `DIETARY=maybe` stopped the API, `on` and unset started it with `dietary: on` and `dietary: off`.

## Amendment of 2026-12-23: the shipped file loads the tunnel's options

The shipped `apps/web/Caddyfile` now has a global block of its own, which keeps the query and the headers of a request out of what Caddy logs ([Guest searches and proxy logs](../deploy.md#guest-searches-and-proxy-logs)). Caddy takes one global block, so `compose.tunnel.Caddyfile` can no longer declare one and import the shipped file. This amends decision 6 and point 3 of the amendment of 2026-12-09 in how the file is loaded, not in what is trusted.

1. `compose.tunnel.Caddyfile` holds the server options only. `compose.tunnel.yaml` mounts it and sets `CADDY_GLOBAL_OPTIONS` to its `import`, which the global block of the shipped file pastes. Caddy runs `/etc/caddy/Caddyfile`, as in the other stacks, so the image's command is no longer overridden.
2. The variable is empty in every other stack.
3. `scripts/check-tunnel-caddy.mjs` fails when the global block stops pasting the variable, when it sets `servers` itself, or when the compose file stops setting it.
4. `cloudflared` is outside the filter. When it cannot complete a request it logs the whole address. Lowering its log level would hide every error it reports, so it is left as it is and the deployment guide says so.

The adapted Caddy configuration of the tunnel stack is the same as before except for the logging block: `10.213.34.2/32` trusted, `Cf-Connecting-Ip`, strict. Not run behind a real tunnel.

## Amendment of 2026-12-27: no tunnel in front of real guest data

On 2026-12-31 the owner approved the public text that says that visits go straight to the venue's server, with no other company in between that can read them. The points below are the rule that follows from it.

1. **An instance that holds real guest data does not run behind this tunnel**, or behind any other proxy that can read its traffic. It runs `compose.prod.yaml` on its own server, where HTTPS ends.
2. **This stack is for invented data only.** That replaces the part of point 5 of the amendment of 2026-12-09 that left Cloudflare reading health data to the instance's controller. `DIETARY` stays a setting of the instance, for trying the feature with invented data.
3. **It is a rule for the operator.** The software does not check it: the stack starts whatever the data is.
4. **DNS is not affected.** A name may be hosted at Cloudflare if its record is "DNS only", because the traffic then goes straight to the server.

Backups of an instance with real guest data leave the server encrypted and go to a company other than the one that hosts it ([subencargados.md](../legal/subencargados.md)).

## Consequences

**Easier.** The instance opens no port and needs no certificate of its own. It runs next to another stack that holds 80 and 443. Nothing redeploys it, so it changes only when someone updates it by hand.

**What is lost.**

- **Per-client rate limits depend on Cloudflare.** They hold while Cloudflare puts the visitor's address in `Cf-Connecting-Ip`. With "Remove visitor IP headers" on, every visitor shares `cloudflared`'s budget again: sign-in and other writes under `/api/auth` (30 per 15 minutes), sign-up (5 per hour), invitation redemption (10 per 15 minutes) and venue creation (10 per hour), so a stranger can keep the owner out until the window ends. With Pseudo IPv4 overwriting headers, the API counts each IPv6 address, not each `/48`, so one IPv6 client gets many budgets. A Worker on the name can set the header to anything. The venue routes an integrator calls with a key are not rate limited, here or elsewhere.
- **A fixed subnet.** The `edge` network is `10.213.34.0/28`. If another network on the machine uses it, `up` fails and the numbers in `compose.tunnel.yaml` have to change.
- **Privacy from the tunnel's operator.** HTTPS ends at Cloudflare, which can read passwords, session cookies, API keys and guest data. This is why the instance holds invented data only. An instance for a real restaurant needs a decision of its own.
- **HTTPS rules at the origin.** Caddy sends no `Strict-Transport-Security` and redirects nothing to HTTPS. Cloudflare has to. Browsers already insist on HTTPS under `.dev`, but an API client given an `http://` address does not.
- **The guest channel.** No booking widget, no self-service page and no public API.
- **Independence.** The name depends on Cloudflare and on the route kept in its dashboard, which is not in the repository.

**Accepted.** The instance shares a machine with the hosted demo, so a build or a runaway process affects both. It has no automatic deploy and no backups. A change to `db`, `api` or `web` in `compose.prod.yaml` reaches this stack at its next update, and a new service there would not until `compose.tunnel.yaml` names it. The file uses the `!reset` tag, checked with Docker Compose 2.40.3.

**Not verified.** A real tunnel, what Cloudflare and `cloudflared` do with a `Cf-Connecting-Ip` the client sends, the headers `cloudflared` sends, the dashboard steps, DNS, the redirect to HTTPS at Cloudflare, and the memory and time a build needs on the server.

## Alternatives considered

- **Accept one shared budget.** The first version of decision 6. Replaced after the measurement above showed that one stranger could keep everyone out.
- **Add `header_up` to `apps/web/Caddyfile`.** Rejected. The hosted demo builds from that file and redeploys on a change to it.
- **A full copy of `apps/web/Caddyfile` for this stack.** Rejected. About 170 lines would drift, and a check would make every change to the shipped file a change to two.
- **Rewrite the shipped file with `sed` when the container starts.** Rejected. It does the same as `API_UPSTREAM` with a less readable edit.
- **Trust the whole `edge` subnet instead of one address.** Rejected. The host reaches `web` from the network's gateway, inside that subnet, so any process on the host could have named any address.
- **Trust `X-Forwarded-For` from the connector.** Rejected. Cloudflare appends to the value the client sends, and its documentation recommends `CF-Connecting-IP`.
- **Point the tunnel at the API for `/api` and `/v1`.** Rejected. It skips Caddy's headers and body limit, and with `TRUST_PROXY=true` it trusts a header from a path ADR-0007 does not cover.
- **Serve the new name from the hosted demo's Caddy.** Rejected. It couples the two stacks, and a demo deploy would restart both.
- **Publish other ports with `HTTP_PORT` and `HTTPS_PORT`.** Rejected. Caddy's automatic certificate needs 80 or 443, and visitors would type a port.
- **Another server.** Cleaner, and the better choice for a real customer. Not worth the cost for invented data.
- **A full copy of `compose.prod.yaml`, as `compose.demo.yaml` is.** Rejected. The list of variables would drift.
- **Change `compose.prod.yaml` to make its ports optional.** Not needed, and it would touch every self-hosted stack.
