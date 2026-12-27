# ADR-0065: Staff correct the name and the contact of a booking

- Status: Proposed
- Date: 2026-12-27
- Deciders: David Cabeza (owner)

## Context

Staff take bookings on the phone and type a name or a number wrong. Until now the only fix was to cancel and book again. A booking holds its own `guest.name` and `guest.contact` (an email or a phone), and a link to a guest record that the contact identifies ([ADR-0003](0003-guest-identity.md)). One record serves every booking made with that contact. So a correction has to say what happens to the record, and it must not change another person's data or join two records that nobody chose to join.

[ADR-0045](0045-erased-data-is-blocked-before-it-is-destroyed.md) left the rectification of a name or a contact out of scope, because no route did it.

## Decision

`reservation.modify` takes `guest.name` and `guest.contact` (C4). It needs `version` when either differs from the booking, and it does not take them in one body with a change of date, time, zone, party size or tables.

- The booking takes the new values. Every later message reads the contact of the booking when it is sent, so it goes to the new one. The engine sends no message to a phone.
- A contact that moves a `booked` booking is held to what a staff create holds it to, in the same order: the daily limit per guest, the booking itself not counted (`guest_booking_limit`), then the blocklist of [ADR-0018](0018-guest-blocklist.md) (`booking_declined`). A refused correction writes nothing. A change of the name, or of how the same contact is written, asks neither. Nor does a correction of a `seated` or `attended` booking: that party came, and a walk-in is not checked.
- A contact that moves links the booking to the record of the new one, as a create does, except that a record that was there keeps its name, also an empty one. The engine never merges two records here.
- The record the booking leaves, or whose name is now wrong, changes only when it is the booking's alone: no other booking is linked to it, none was merged into it, and it holds the name (or none) and the contact the booking had. Then it takes the new name, or, if the booking left it, it is cleared. Otherwise it stays as it was.
- The replaced values of the booking, and of a record that changes, are sealed as ADR-0045 does for a note, with the reason `rectification`.
- When the engine issues no new link (next point), a self-service link that no mail carried keeps working. When a mail did carry one (the confirmation of an online booking, a reissue or a lost-link resend) and the email address is replaced, the booking's links stop working.
- **Proposed, decided when this is merged.** When the new contact is an email the engine can mail (guest email on, a sender, a widget to link to), a `booked` booking gets a new link as on a staff reissue (C51): the earlier ones stop working and the new one goes to the new address in the existing `self_service_link` email, unchanged. The engine decides this from the venue's settings, not from delivery: the earlier links stop with the change, before the mail is tried. It leaves as every other mail does, right after the change commits, and a repeat of the key sends no second one.

## Consequences

A typing mistake is one edit. The history of the booking shows who changed it and when, as for any modify, and no event holds a name or a contact.

A guest with other bookings keeps the old name and contact on the record and on those bookings. Staff correct each booking, and an admin can merge the two records that result. No screen edits a record directly.

A booking whose own contact was blocked, or is over the limit, after it was made can still have its name corrected.

**A link mail the provider does not take leaves the guest with no link.** With guest email on and a provider that refuses or loses the mail, an expired key for one, the correction has already stopped the earlier links, the one the guest kept from the screen included, also when no mail had ever carried it. The new one does not arrive and nothing sends it again. Whoever corrected reads only that the booking was saved, and only the server log records the failure. A request for a lost link brings one only once the provider works again, and one made while it failed counts toward the limit of C51. Staff can change or cancel the booking for a guest who calls, and can issue a link through the API. The queue of [ADR-0060](0060-a-mail-that-fails-is-sent-later.md), not built, does not take this mail as decided.

With email switched off after a link was mailed, a correction ends the link and the guest cannot ask for one. Staff can still issue one (C51).

The waitlist entry that a booking was seated from keeps what it held.

## Alternatives considered

- **Change the record's contact in place.** One record serves every booking of a contact, so this would change the data of whoever else shares it, and it collides when the new contact has a record already.
- **Merge the old record into the one of the new contact.** A merge is a decision an admin takes, and it can move another person's history.
- **A new route for the correction.** `reservation.modify` already has the lock, the `version`, the idempotency key, the role check, the sealing and the event.
