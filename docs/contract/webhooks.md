# Webhooks

A webhook pushes each event of a venue's feed to an HTTPS endpoint, so a platform learns about a reservation change without polling. The event feed stays the source of truth. A webhook is a cursor over that feed that the engine advances for you.

The payload is thin. It names the event and the reservation, never the guest. To get the reservation, including `guest.consent` and `rating`, the receiver calls `GET /v1/venues/{venueId}/reservations/{reservationId}` with its own key. That read also returns `dietary` ([ADR-0027](../adr/0027-allergies-and-dietary-needs.md), C82), the allergies and diets, when the instance switch `DIETARY` is on. The payload never carries it, and a `modified` event does not say that it changed. The engine deletes the value when the reservation is cancelled and seven days after the visit ([ADR-0067](../adr/0067-allergies-go-seven-days-after-the-visit.md)). The second deletion sends no event, so a receiver that keeps a copy deletes it on `cancelled` and seven days after the visit.

## Registering an endpoint

Webhooks are managed over HTTP only. They are not exposed through MCP. Every call needs a `write` or `admin` key for the venue, or a staff session with that role. A `read` key gets `forbidden`.

- `POST /v1/venues/{venueId}/webhooks` with `{"url": "https://..."}` returns `201` and `{"id", "url", "enabled", "secret"}`.
- `GET /v1/venues/{venueId}/webhooks` returns `{"webhooks": [...]}` with `id`, `url`, `enabled`, `failures`, `lastError`, and `nextAttemptAt`. It never returns the secret.
- `DELETE /v1/venues/{venueId}/webhooks/{webhookId}` removes the endpoint and returns the remaining list.

A venue can have at most 5 endpoints. A sixth fails with `webhook_limit_reached`. An endpoint id from another venue fails with `webhook_not_found`, the same as an unknown id.

A new endpoint starts at the end of the feed. It receives only events written after it was registered. To catch up on older events, read the feed once with `GET /v1/venues/{venueId}/events`.

## Secret handling

The engine generates the secret, 32 random bytes encoded as base64url. It is returned once, in the create response. Store it then. The engine never shows it again. To rotate it, register a new endpoint, switch your receiver to the new secret, and delete the old endpoint.

## Delivery

Each event is one `POST` with `Content-Type: application/json`:

```json
{
  "id": "1042",
  "venueId": "casa-pepe",
  "type": "created",
  "reservationId": "r_8f2c",
  "version": 1,
  "occurredAt": "2026-11-12T19:04:11.512Z"
}
```

`type` is one of `created`, `modified`, `cancelled`, `seated`, `attended`, `no_show`, or `erased`. An `erased` event also carries `tombstoneHash`. `id` is the feed's event id, as a string: the venue's own number for the event, which counts only that venue's events ([ADR-0044](../adr/0044-a-venue-numbers-its-own-events.md), C128). The numbers grow with each event of the venue and are not promised to be consecutive. An event written before contract `0.10.0` keeps the number it had, and a venue's numbers jump once at that upgrade.

A `modified` event also carries `changed` ([ADR-0028](../adr/0028-move-a-reservation.md), C91): the names of the fields the write changed, from `date`, `time`, `service`, `partySize`, `zone`, `tables` and `status`, in that order, never their values. `status` is there only when staff undid a mark ([ADR-0063](../adr/0063-undo-a-status-change.md), C158): a `no_show` that is followed by a `modified` with `status` is a booking again, so read the reservation. It is empty when only other fields changed, so it never says that `dietary` changed. A move of a booking to another date or time is one `modified` event, never a `cancelled` and a `created` (C83). An event written before the field has no `changed`, which means unknown: read the reservation. A receiver that does not know the field ignores it. The previous values are not in the payload. A caller reads them in the reservation's trace.

Headers:

- `OpenCovers-Event-Id`: the event id, the same as `id` in the body and the venue's own number.
- `OpenCovers-Signature`: `t=<unix seconds>,v1=<hex>`.

Any `2xx` response acknowledges the event. Anything else is a failure, including a redirect, a timeout after 5 seconds, and a refused connection. The engine does not follow redirects.

## Signature

`v1` is the hex HMAC-SHA256 of the string `<t>.<raw body>`, keyed by the secret exactly as the create response returned it. `t` is the time the engine signed the request.

To verify, compute the HMAC over the raw request body, before any JSON parsing. Compare it in constant time. Reject a `t` too far from your clock, so a captured request cannot be replayed later.

```js
const crypto = require("node:crypto");

function verifyWebhook(secret, rawBody, signatureHeader, toleranceSeconds = 300) {
  const parts = Object.fromEntries(
    signatureHeader.split(",").map((part) => part.split("=", 2)),
  );
  const t = Number(parts.t);
  if (!Number.isInteger(t) || typeof parts.v1 !== "string") return false;
  if (Math.abs(Date.now() / 1000 - t) > toleranceSeconds) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${t}.${rawBody}`)
    .digest();
  const received = Buffer.from(parts.v1, "hex");
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}
```

## Ordering and retries

Events reach an endpoint strictly in id order. The engine sends the next event only after the previous one was acknowledged.

When a delivery fails, the engine stops that endpoint. It never skips ahead. It retries the same event after `min(30s × 2^(failures − 1), 1h)`, so 30 seconds, then 1 minute, 2, 4, and so on up to one hour between attempts. `failures`, `lastError`, and `nextAttemptAt` in the listing show the state. The event numbers in `lastError` (`event 1042: HTTP 500`, or the range retention dropped) are the venue's numbers, the same as the body `id`. A success resets `failures` to 0 and moves on to the next event. `lastError` keeps the most recent error until another one replaces it.

Endpoints are delivered independently. A slow or failing endpoint does not delay another one. All endpoints of an instance share a fixed number of delivery lanes, 8 by default, and 2 of them are kept for endpoints that are not slow. An endpoint is slow when its last delivery visit took more than 3 seconds, so many slow endpoints, in one venue or in several, cannot take every lane.

Within a venue, events commit in id order. A write takes a per-venue lock for its event insert and holds it to commit, so an event with a lower id is always visible before one with a higher id, and a cursor never passes an id that has yet to appear. Ordering does not depend on a wait. The engine still sends an event only once it is about 2 seconds old, so a delivery can start up to 2 seconds after the write.

## At-least-once

Delivery is at least once. The same event can arrive more than once, for example when your receiver acknowledged it but the engine restarted before recording the acknowledgement. Deduplicate on the event id. Because events arrive in order, keeping the highest id you processed is enough. Keep it per venue: two venues use the same numbers (C128). A highest id kept from before the upgrade to `0.10.0` stays valid, because every number the venue issues after the upgrade is higher than any number issued before it, and an endpoint registered before the upgrade gets, after it, the event it would have been sent next.

## Retention

Events are kept for the venue's retention period. If an endpoint stays down longer than that, the oldest undelivered events are pruned before they can be sent. The engine then jumps the endpoint to the oldest event still retained and records the dropped range in `lastError`. Resynchronize by reading the affected reservations.

A guest record also expires after the venue's retention period, counted from the guest's latest visit. A cancelled booking is not a visit, and a guest with none counts from when the record was made ([ADR-0064](../adr/0064-a-cancelled-booking-is-not-a-visit.md)). A guest with a visit that ends inside the period, or a future booking, stays. On expiry the engine clears the record's email, phone, and name, and blanks every reservation linked to it the same way erasure does. Each of those reservations emits one `erased` event with its tombstone hash, so a receiver learns of it as it learns of an erasure. A reservation with no guest record that still holds a name or contact expires the same way once it ended before the period. A reservation that is booked or seated and not yet over, or ends in the future, stays. Waitlist entries older than the period are deleted. The job runs hourly in bounded batches, so a large backlog clears over several runs.

## Allowed URLs

A webhook makes the engine send requests on the venue's behalf, so the engine refuses targets inside its own network.

- The URL must use `https` and must not contain a user name or password.
- The engine resolves the host name. If any address it resolves to is in a blocked range, the URL fails with `webhook_url_rejected`. The blocked ranges are loopback (`127.0.0.0/8`, `::1`), private (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`), link-local including cloud metadata (`169.254.0.0/16`, `fe80::/10`), carrier-grade NAT (`100.64.0.0/10`), unspecified (`0.0.0.0/8`, `::`), multicast and reserved (`224.0.0.0/3`, `ff00::/8`), IETF protocol assignments (`192.0.0.0/24`), benchmarking (`198.18.0.0/15`, `2001:2::/48`), documentation (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`, `2001:db8::/32`, `3fff::/20`), discard-only and dummy (`100::/64`, `100:0:0:1::/64`), local-use NAT64 (`64:ff9b:1::/48`), segment routing (`5f00::/16`), the deprecated or tunnelling prefixes that relay to or embed another address (6to4 `2002::/16` and its relay `192.88.99.0/24`, Teredo `2001::/32`, ORCHID `2001:10::/28`, site-local `fec0::/10`, IPv4-compatible `::/96`), and every IPv4-mapped (`::ffff:a.b.c.d`) or NAT64 (`64:ff9b::a.b.c.d`) form of a blocked IPv4 address. These are the ranges of the IANA IPv4 and IPv6 special-purpose address registries that are not globally reachable, plus the deprecated ones.
- The check runs again before each delivery batch, and the engine connects to the exact address it just checked. A DNS record that changes to a private address after registration makes the delivery fail. It does not reach the private address.

The rejection message does not say why. It does not reveal what a host name resolved to.

For local development and tests, `WEBHOOK_ALLOW_INSECURE=true` allows `http` URLs and private addresses. It is off by default. Never set it in production.
