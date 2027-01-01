# ADR-0064: A cancelled booking does not keep a guest's data

- Status: Accepted
- Date: 2026-12-27
- Deciders: David Cabeza (owner)

## Context

A venue keeps a guest's data for its retention period, counted from the guest's latest visit ([ADR-0037](0037-a-venue-sets-how-long-it-keeps-guest-data.md)). The contract already said that a cancelled booking is not a visit (C18, C61). The engine counted from a stored date that a booking moved forward and a cancellation did not move back, so a booking made and cancelled kept the guest for one more period. Anyone who knew a guest's email or phone could do that from the booking page.

The contract did not say when a guest whose bookings were all cancelled expires.

## Decision

1. The period counts from the end of the guest's latest booking that is not cancelled. Retention reads the bookings, not the stored date.
2. A guest whose bookings were all cancelled has no visit. The period counts from when the record was made, and later bookings that are cancelled do not start it again. At the end of the period the guest expires, even if the last cancellation was today.
3. The same rule covers every channel, and guests moved by a merge or an unmerge.
4. There is no grace period after a cancellation.

## Consequences

- **A regular guest can lose their record while changing the day.** Their last visit ended more than one period ago, and a booking they made before the period ran out has kept the record since. They cancel it to book another day. The next hourly run clears the record and the name, contact and notes of the cancelled booking. If they book again before the run, the record stays. If they book after it, they get a new record without the old history. Moving the booking instead of cancelling it keeps everything.
- The first run after the update clears the guests that cancelled bookings had kept past their period, up to 5,000 per venue and hour. No migration is needed. What a run clears is sealed first, unless the instance turned blocking off ([ADR-0045](0045-erased-data-is-blocked-before-it-is-destroyed.md)).
- The hourly run reads the bookings of every guest. With nobody to expire, a run took 194 ms instead of 30 ms for a venue with 50,000 guests, and 809 ms instead of 44 ms with 200,000 (median of 7 runs on one laptop). Saving the venue's settings waits for that long, and bookings do not.
- `lastVisitAt` does not change. It still counts cancelled bookings, and the staff app shows it as the last activity.

### For the owner to see

The owner has not decided this one. It follows from decision 1, and it is written here so that the owner sees it.

- Cancelling a booking that was already seated or attended also takes that visit away. If the guest's other visits are older than the period, the next hourly run clears the record. The staff app offers to cancel a seated booking. An attended one can be cancelled only through the API.

## Alternatives considered

- **Move the stored date back when a booking is cancelled.** Every path that cancels, merges or unmerges would have to do it, and the dates already moved would need a migration.
- **Count a guest with no visit from their latest cancellation.** A stranger could then keep the record for ever by booking and cancelling.
- **Wait some days after a cancellation before clearing.** It would spare the guest who changes the day. It adds a second period to explain in every privacy notice, and moving the booking already covers that guest.
