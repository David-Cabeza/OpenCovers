# ADR-0034: An own demo instance runs behind a Cloudflare Tunnel, with one host name

- Status: Accepted (owner, 2026-12-02: an instance of its own for demos, on the current server behind a Cloudflare Tunnel; these details by merging the pull request that adds this record). Nothing is deployed.
- Date: 2026-12-02
- Deciders: David Cabeza (owner)

## Context

The project needs an instance of its own to show the engine with an integration. The [hosted demo](0022-hosted-demo-sandbox.md) does not serve for that. It deletes a sandbox and its keys 14 days after the owner last signed in. It caps the reservations of a sandbox, and a merge to `main` that touches the engine redeploys it.

The machine available for it also runs the hosted demo, whose Caddy holds ports 80 and 443. `compose.prod.yaml` publishes both and has Caddy get a certificate on them. The new stack must not touch the demo stack.

The [hardening guide](../hardening.md) said that a proxy in front of Caddy is not supported, and [ADR-0007](0007-rate-limiting.md) supports one trusted hop, Caddy. A tunnel adds a hop in front of it.

## Decision

1. `compose.tunnel.yaml` builds on `compose.prod.yaml` (`extends`) and adds `cloudflared`. Its project name is `opencovers-tunnel`, so its containers, networks, volumes and images are its own, and its secrets live in its own env file.
2. No service publishes a port. `cloudflared` connects out to Cloudflare, which serves the public name over HTTPS and sends each request down that connection to Caddy as plain HTTP on `web:80`.
3. `cloudflared` shares a network with `web` only. A route set in the Cloudflare dashboard cannot reach the API or the database, so Caddy stays the only door to the API, as ADR-0007 assumes.
4. There is one host name, for the staff app and the API. There is no widget host: `/w/*`, `/r` and `/v1/public/*` answer `404`. The proposed name is `restaurante.opencovers.dev`. It does not exist yet.
5. `PUBLIC_URL` is required and sets `BETTER_AUTH_URL` and `TRUSTED_ORIGINS`. The file fixes `SITE_ADDRESS`, `WIDGET_ADDRESS` and `DIETARY=off`, so the env file cannot change them. `DEMO_MODE` is not set.
6. `apps/web/Caddyfile`, `compose.prod.yaml` and the API do not change. `TRUST_PROXY` stays `true`, and we accept that every visitor shares one rate-limit budget.
7. The instance holds invented data only.

The setup steps are in [deploy.md](../deploy.md#behind-a-cloudflare-tunnel).

## What was measured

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

## Consequences

**Easier.** The instance opens no port and needs no certificate of its own. It runs next to another stack that holds 80 and 443. Nothing redeploys it, so it changes only when someone updates it by hand.

**What is lost.**

- **Per-client rate limits.** Each per-address rule of ADR-0007 is one budget for the whole internet: sign-in and other writes under `/api/auth` (30 per 15 minutes), sign-up (5 per hour), invitation redemption (10 per 15 minutes) and venue creation (10 per hour). A stranger who knows the name can spend them and keep the owner and the staff from signing in, joining or creating a venue until the window ends, and can do it again. Restarting the API clears the counters. The same sharing caps password guessing at 30 per 15 minutes in total, and raising a budget raises that cap. The venue routes an integrator calls with a key are not rate limited, here or elsewhere.
- **The visitor's address.** The API and its session records see the connector's address only.
- **Privacy from the tunnel's operator.** HTTPS ends at Cloudflare, which can read passwords, session cookies, API keys and guest data. This is why the instance holds invented data only. An instance for a real restaurant needs a decision of its own.
- **HTTPS rules at the origin.** Caddy sends no `Strict-Transport-Security` and redirects nothing to HTTPS. Cloudflare has to. Browsers already insist on HTTPS under `.dev`, but an API client given an `http://` address does not.
- **The guest channel.** No booking widget, no self-service page and no public API.
- **Independence.** The name depends on Cloudflare and on the route kept in its dashboard, which is not in the repository.

**Accepted.** The instance shares a machine with the hosted demo, so a build or a runaway process affects both. It has no automatic deploy and no backups. A change to `db`, `api` or `web` in `compose.prod.yaml` reaches this stack at its next update, and a new service there would not until `compose.tunnel.yaml` names it. The file uses the `!reset` tag, checked with Docker Compose 2.40.3.

**Not verified.** A real tunnel, the headers `cloudflared` sends, the dashboard steps, DNS, the redirect to HTTPS at Cloudflare, and the memory and time a build needs on the server.

## Alternatives considered

- **Have Caddy trust `Cf-Connecting-Ip` from the connector.** It could bring back per-client limits. It needs a change to `apps/web/Caddyfile`, which the hosted demo also builds from and redeploys on, or a second Caddyfile for this stack that would drift. Not built or tested. Revisit it before real users.
- **Point the tunnel at the API for `/api` and `/v1`.** Rejected. It skips Caddy's headers and body limit, and with `TRUST_PROXY=true` it trusts a header from a path ADR-0007 does not cover.
- **Serve the new name from the hosted demo's Caddy.** Rejected. It couples the two stacks, and a demo deploy would restart both.
- **Publish other ports with `HTTP_PORT` and `HTTPS_PORT`.** Rejected. Caddy's automatic certificate needs 80 or 443, and visitors would type a port.
- **Another server.** Cleaner, and the better choice for a real customer. Not worth the cost for invented data.
- **A full copy of `compose.prod.yaml`, as `compose.demo.yaml` is.** Rejected. The list of variables would drift.
- **Change `compose.prod.yaml` to make its ports optional.** Not needed, and it would touch every self-hosted stack.
