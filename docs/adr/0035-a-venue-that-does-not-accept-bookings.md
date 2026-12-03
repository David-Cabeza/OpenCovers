# ADR-0035: A venue that does not accept bookings refuses them

- Status: Proposed
- Date: 2026-12-03
- Deciders: David Cabeza (owner)

The owner decided that the venue setting `enabled`, "Accepting reservations" in the staff app, must block. The rules below it are defaults chosen while building it. The owner can overrule any of them.

## Context

`enabled` blocked nothing. With it off, a `write` key still booked, changed and cancelled, and the venue still took bookings online. Only `notice_address_required` looked at it. The staff app says "Turn this on to let platforms and agents book", and `venue.list` tells an assistant that it says whether the venue takes bookings (C106).

A new venue starts with it off. Every venue that books today can therefore have it off without knowing.

## Decision

1. **`enabled: false` refuses new bookings from outside the restaurant** (C108). A key's create, walk-in and seat from the waitlist fail with `venue_not_accepting`, `409`, not retryable. That is every route by which a key makes a reservation, over HTTP or MCP. On the public channel the venue reads as with online booking off: every route under `/public/{bookingKey}`, the waitlist join and the lost-link form included, and the widget page answer as for an unknown key.
2. **A staff session keeps every ability.** Phone bookings, walk-ins and seats from the waitlist work.
3. **Bookings already made stay manageable by everyone who can manage them today.** Read, cancel, status, modify, a move to another date, and the guest's self-service link and waitlist leave link are unchanged.
4. **A repeat of a key whose write succeeded answers as before**, whatever the setting says since: a create, a walk-in, a seat, a public create and a public waitlist join.
5. **The booking's own transaction decides.** After the idempotency key, a booking from outside takes a per-venue advisory lock in shared mode and reads `enabled`. A config save that turns it off takes the same lock in exclusive mode. So no booking from outside commits after the save has answered. Bookings share the lock and do not wait for each other. The save waits at most 5 seconds and then answers `venue_busy`, saving nothing.
6. **A key's availability shows nothing bookable.** The grid keeps its shape and every slot reads `available: false`, as on a blocked date. The explanation gives the reason `venue_not_accepting` first. A read about moving a booking answers as ever, and so does a session's.
7. **Upgrading turns every existing venue on.** Migration `0053_venues_accept_on_upgrade` sets `enabled` to true, so no venue stops booking. A venue created afterwards starts off. A venue on without a notice address stays so (C6) and can still save its other settings, which the config write refused before this change.
8. **The instance says that it enforces it.** `GET /v1/venues/{venueId}/config` reads `contractVersion` and `capabilities.enforcesEnabled`, the first part of rule (d) of [ADR-0029](0029-contract-rules-for-writes.md) (C97). An older engine sends neither, and there `enabled: false` stops nothing.

## Consequences

- **A new venue takes no booking from a key or a guest until an admin turns it on**, which needs a notice address. Turning online booking on does not do it, and the staff app's online booking card does not say so yet.
- A venue whose admin had left it off on purpose is turned on by the upgrade and has to be turned off again. Until this change the setting stopped nothing, so the venue was booking anyway.
- The setting stops new reservations only. A key can still move a booking to any free date, enlarge its party and add to the staff waitlist.
- While a venue is off, the lost-link form is off too. Links already sent keep working, and staff can issue a new one.
- The public waitlist join reads the setting before its transaction, as it reads the online booking settings. A join in flight while the venue is turned off can still add an entry. It books nothing, and only staff can seat it.
- A key's availability alone does not say why nothing is free. `enabled` in `venue.list` does.

## Alternatives considered

- Refusing in the HTTP route before the engine runs: a repeat of a key that had succeeded would be refused, and a booking could commit after the venue was turned off.
- A shared row lock on the venue instead of an advisory lock: every other write of the venue row, such as a public profile save, would then wait for bookings too.
- A second switch for outside bookings, leaving `enabled` inert: the owner wants the switch the staff app already shows to be the one that blocks.
- No data migration: every integration and every widget of a venue that never touched the switch would stop on upgrade.
- An error on the key's availability reads: a blocked date answers a grid with nothing free, and a client already handles that.
- `403`: the codes about the state of a venue that the caller cannot change by retrying answer `409`, and `403` is about who the caller is.
