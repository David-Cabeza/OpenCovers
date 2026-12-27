# ADR-0065: Staff correct the name and the contact of a booking

- Status: Proposed
- Date: 2026-12-27
- Deciders: David Cabeza (owner)

## Context

Staff take bookings on the phone and type a name or a number wrong. Until now the only fix was to cancel and book again. A booking holds its own `guest.name` and `guest.contact` (an email or a phone), and a link to a guest record that the contact identifies ([ADR-0003](0003-guest-identity.md)). One record serves every booking made with that contact. So a correction has to say what happens to the record, and it must not change another person's data or join two records that nobody chose to join.

[ADR-0045](0045-erased-data-is-blocked-before-it-is-destroyed.md) left the rectification of a name or a contact out of scope, because no route did it.

## Decision

`reservation.modify` takes `guest.name` and `guest.contact` (C4). It needs `version` when either differs from the booking, and it does not take them in one body with a change of date, time, zone, party size or tables.

- The booking takes the new values. Every later message reads the contact of the booking when it is sent, so it goes to the new one. The engine sends nothing for the correction itself, and it sends no message to a phone.
- A contact that moves links the booking to the record of the new one, as a create does, except that a record that was there keeps its name, also an empty one. The engine never merges two records here.
- The record the booking leaves, or whose name is now wrong, changes only when it is the booking's alone: no other booking is linked to it, none was merged into it, and it holds the name (or none) and the contact the booking had. Then it takes the new name, or, if the booking left it, it is cleared. Otherwise it stays as it was.
- The replaced values of the booking, and of a record that changes, are sealed as ADR-0045 does for a note, with the reason `rectification`.
- When an email address is replaced by another contact, the booking's self-service links stop working: the mail that carried them went to the old address.

## Consequences

A typing mistake is one edit. The history of the booking shows who changed it and when, as for any modify, and no event holds a name or a contact.

A guest with other bookings keeps the old name and contact on the record and on those bookings. Staff correct each booking, and an admin can merge the two records that result. No screen edits a record directly.

A correction does not run the checks of a new booking: the blocklist and the daily limit per guest. It is a fix of who already holds a table.

A guest whose link ends gets a new one from the booking page ("lost link"), which finds the booking by the new address.

The waitlist entry that a booking was seated from keeps what it held.

## Alternatives considered

- **Change the record's contact in place.** One record serves every booking of a contact, so this would change the data of whoever else shares it, and it collides when the new contact has a record already.
- **Merge the old record into the one of the new contact.** A merge is a decision an admin takes, and it can move another person's history.
- **A new route for the correction.** `reservation.modify` already has the lock, the `version`, the idempotency key, the role check, the sealing and the event.
