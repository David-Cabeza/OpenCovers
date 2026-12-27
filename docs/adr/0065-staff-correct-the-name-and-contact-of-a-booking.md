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
- The record of the contact the booking had, when it is the booking's alone (no other booking is linked to it and none was merged into it), is deleted if the contact was corrected, whatever name it says: nobody booked with that contact. If only the name was, it takes the new name when it held the old one or none.
- When others stay on that record and the contact was corrected, the record stops saying the name of who left. It keeps its name while another booking with its contact says it. If none does, it takes the name of the latest of those bookings, or none when there is no such booking, as when only records merged into it are left. Its email and phone stay.
- A name corrected alone changes no record that others share, and a correction changes no record that was merged into another.
- The waitlist entry the booking was seated from stops holding a name, a contact and a consent time. From then on only the booking says who it was.
- The replaced values of the booking, of its waitlist entry and of a record that changes are sealed as ADR-0045 does for a note, with the reason `rectification`.
- Undoing a merge goes by the contact each booking holds now, before the list of what the merge moved ([ADR-0003](0003-guest-identity.md), amendment of 2026-12-27).
- When the engine issues no new link (next point), a self-service link that no mail carried keeps working. When a mail did carry one (the confirmation of an online booking, a reissue or a lost-link resend) and the email address is replaced, the booking's links stop working.
- **Proposed, decided when this is merged.** When the new contact is an email the engine can mail (guest email on, a sender, a widget to link to), a `booked` booking gets a new link as on a staff reissue (C51): the earlier ones stop working and the new one goes to the new address in the existing `self_service_link` email, unchanged. The engine decides this from the venue's settings, not from delivery: the earlier links stop with the change, before the mail is tried. It leaves as every other mail does, right after the change commits, and a repeat of the key sends no second one.

## Consequences

A typing mistake is one edit. The history of the booking shows who changed it and when, as for any modify, and no event holds a name or a contact.

A guest with other bookings keeps the old name and contact on the record and on those bookings. Staff correct each booking, and an admin can merge the two records that result. No screen edits a record directly.

A booking whose own contact was blocked, or is over the limit, after it was made can still have its name corrected.

**A link mail the provider does not take leaves the guest with no link.** With guest email on and a provider that refuses or loses the mail, an expired key for one, the correction has already stopped the earlier links, the one the guest kept from the screen included, also when no mail had ever carried it. The new one does not arrive and nothing sends it again. Whoever corrected reads only that the booking was saved, and only the server log records the failure. A request for a lost link brings one only once the provider works again, and one made while it failed counts toward the limit of C51. Staff can change or cancel the booking for a guest who calls, and can issue a link through the API. The queue of [ADR-0060](0060-a-mail-that-fails-is-sent-later.md), not built, does not take this mail as decided.

With email switched off after a link was mailed, a correction ends the link and the guest cannot ask for one. Staff can still issue one (C51).

Until this decision a booking kept its contact for life, and other parts relied on it. An erasure found a waitlist entry by the entry's own contact, so one left with the old contact outlived the erasure of the person. An unmerge gave back every booking the merge had moved, also one that was somebody else's by then. The points above on the entry, the record and the unmerge close those.

Two people can share a phone, and a record says one name. If Ana's booking is corrected away from the phone she shared with Luis, an erasure of Ana goes by her contact of now and does not reach the record he stays on, which said "Ana". So the correction takes the name off, where the two part. The record can also lose a name that only a booking already cleared by retention said, and then takes that of a booking it has.

A record that was merged into another keeps its name and contact, and the merge entry of the audit keeps them too, because undoing the merge gives them back. After a correction to a third contact, an erasure by the record the booking has now does not reach them. An erasure of the record it was merged into does. If the merge was undone since, the record is back in the guest list with that name and no booking, and is erased on its own.

A guest id read before a correction can name a record that is gone. Reading it answers `guest_not_found`, and an erasure by it counts nothing. Read the booking again for the id it has now.

## Alternatives considered

- **Give the waitlist entry the new name and contact.** An erasure would find it, but the engine would hold two copies to keep equal, and the leave link of a public entry, which went to the old address, would show the new contact, masked.
- **Refuse to correct a booking that came from the waitlist or from a merge.** Neither is rare, and staff would be back to cancelling and booking again.
- **Let an erasure look for the name in the other records.** Two people can have the same name, so it would erase what is not theirs.
- **Change the record's contact in place.** One record serves every booking of a contact, so this would change the data of whoever else shares it, and it collides when the new contact has a record already.
- **Merge the old record into the one of the new contact.** A merge is a decision an admin takes, and it can move another person's history.
- **A new route for the correction.** `reservation.modify` already has the lock, the `version`, the idempotency key, the role check, the sealing and the event.
