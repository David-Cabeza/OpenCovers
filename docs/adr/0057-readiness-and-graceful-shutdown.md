# ADR-0057: A readiness check, and a shutdown that finishes the work in flight

- Status: Proposed
- Date: 2026-12-23
- Deciders: David Cabeza

## Context

The Saturday Gate asks for both. `/health` answered the same whatever the database did, so an update or a monitor could not tell that the API was unable to serve.

The API had no handler for a stop signal. In the image it also never received one: the start command ran under `sh` and `pnpm`, and `sh` as process 1 ignores `SIGTERM`. Docker waited 10 seconds and killed the process. A booking could be saved and never answered, and a mail or a webhook in flight was cut. Meanwhile the API kept taking bookings it was about to lose.

## Decision

### Two questions, two routes

`/health` stays as it is: the process is up. The compose health check keeps asking it, so a database that is down does not turn the API unhealthy. Restarting the API would not bring a database back.

`GET /health/ready` says whether the API can serve: the database answers within 2 seconds, holds the newest migration this build ships, and accepts writes (an update leaves it refusing them until it opens, [ADR-0059](0059-one-command-installs-and-updates-an-instance.md)). It answers `200` `{"ok":true}` or `503` `{"ok":false}` and nothing else, since anyone can read it. The answer is reused for 2 seconds and only one probe runs at a time, so calling it often costs the database one query every 2 seconds at most. A probe the database does not answer closes its connection.

`scripts/update.sh`, the demo deploy and the uptime workflow ask `/health/ready`.

### Stopping

The API process is process 1 of its container (`exec`), so `docker stop` reaches it. On `SIGTERM` or `SIGINT` it:

1. stops listening and closes idle connections;
2. stops the hourly retention job and the webhook passes. A retention batch or a webhook delivery already started finishes;
3. lets every request and mail in flight end, then closes the database pool and exits 0;
4. exits 1 after 20 seconds if something has not ended. The compose files give the container 30 seconds.

It does not keep a list of the work. The pool no longer holds the process open while idle, so Node exits its event loop when the last query, socket and timer of the work are gone. A mail or job added later is covered without registering it.

A booking is one transaction. It is committed or it is not, and the request that made it is answered before the process leaves. The exception is a request still running after 20 seconds: it gets no answer, and a `COMMIT` it had already sent stands. Its idempotency key replays the answer. A killed process or a lost machine has the same window.

### The proxy while the API restarts

The compose files have Caddy hold a request it cannot connect, and try again, for up to 30 seconds (`lb_try_duration`). Caddy stops reusing connections to the API (`keepalive off`), so none is closed under it between two requests.

A closing server can still reset a connection after the request was sent. In 55 restarts under load this answered `502` five times, to requests that were not saved. Once, in an earlier run, the booking was saved and answered `502`; we did not find how. So Caddy also sends some requests again after such a failure (`lb_retry_match`), with the body kept in memory to do it (`request_buffers`): a `GET`, and a write with an `Idempotency-Key` on a route where a second send writes nothing more. Every other write answers `502` and is not sent again. The key alone is not enough: most routes do not read it, and `POST /webhooks` sent twice adds two webhooks.

The routes are an allow-list of paths in the Compose files, so a new route is sent once until someone adds it. `scripts/write-routes.json` names every write route of the API as `resent` or `sentOnce`. `apps/api/test/write-routes.test.ts` fails when a route is in neither, or when a `resent` one does not read the key; `pnpm check:proxy-restart` cuts each route's connection behind each stack's proxy and counts what arrives. `self-service-link` reads the key and is sent once: every call mints a link and mails it.

One resent route does more than replay. A repeat of a widget booking makes one booking, and mails a new self-service link that replaces the one in the confirmation (conformance C44). Sending it once would leave a saved booking without its answer.

An update restarts the API first and Caddy after it. `docker compose up` for the whole stack stops the old API, then recreates Caddy before it starts the new API. Caddy waits for the requests it holds, which wait for an API not yet started, until Docker kills it 10 seconds later. We measured that: the held requests were cut and the restart took 10 seconds longer. `scripts/update.sh` and the demo deploy run `build`, then `up -d --no-build --wait api`, then `up -d --no-build`. `--wait` holds the second `up` until the new API has applied its migrations and listens. A second `--build` in place of the first command would rebuild the API image and replace the API a second time, which we also measured.

## Consequences

- A guest or a host waits some seconds while the API restarts instead of getting an error. The exception is a booking form opened before the restart, on an instance without `PUBLIC_CHALLENGE_SECRET`: the new API cannot check its challenge and answers `400`, as before this change. An update that replaces the `web` container still refuses new connections while Caddy restarts: 1.2 to 2 seconds in runs of the production stack, about 1.4 seconds in three deploys of the demo stack.
- The demo's `cleanup` service runs `sh`, which as process 1 ignores `SIGTERM`. A deploy recreates it together with `web` and starts the new Caddy only when it has stopped, so the demo refused connections for 11 seconds. With `init: true` it stops at once. The deploy that brings this in still waits for the old container.
- With Docker's containerd image store every update replaces it: a fully cached build still gives the image a new id, from its attestations. Building with `BUILDX_NO_DEFAULT_ATTESTATIONS=1` keeps the id. We do not set it here: first it has to be checked that a change to a file Caddy only mounts still restarts Caddy.
- The update to the first release with this behavior runs the old `update.sh` against the old API, which is killed after 10 seconds. In three runs under load, requests failed for about 5 seconds and one booking each time was saved without its answer.
- `docker compose up -d --build` by hand, on an instance taking bookings, needs the two steps.
- While the API is down for good, a request now takes 30 seconds to fail instead of failing at once.
- Caddy holds each request body, 1 MiB at most, before it sends it on.
- A request that brings the API down is sent again, once the API is back, for as long as the 30 seconds last.
- Each request from Caddy to the API opens its own connection, on the stack's private network.
- A timer or a socket that lives as long as the process must be stopped at shutdown, or the process stays until the 20 seconds run out.
- A stop during the migration at startup still waits for Docker to kill the container. The migration is one transaction.
- A Caddyfile used outside the compose files does not retry unless `API_UPSTREAM` carries the same options.

## Alternatives considered

- Resending every write that carries a key, and making each route that ignores it store and replay it. The key is part of the contract on some routes only, and each new one would have to remember it; a route that forgot would write twice with no test noticing.
- Making `/health` check the database. The compose health check, the monitors and the `cleanup` service read it, and each would report the API down for a fault that is not its own.
- Counting requests and background jobs and awaiting the list. Every new fire-and-forget call would have to register, and a forgotten one would be cut with no test noticing.
- `init: true` in the compose files. `tini` would pass the signal to `sh`, which still would not pass it on.
- A second API container and a rolling update. It removes the wait too, and it is its own objective in the roadmap.
