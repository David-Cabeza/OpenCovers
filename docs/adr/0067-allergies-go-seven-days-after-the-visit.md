# ADR-0067: Allergies and diets go on a cancel and seven days after the visit

- Status: Accepted
- Date: 2026-12-27
- Deciders: David Cabeza (owner)

## Context

A reservation can carry `dietary`, the allergies and diets the guest declared ([ADR-0027](0027-allergies-and-dietary-needs.md)). It is health data, and some diets can reveal a religious belief. The kitchen needs it until the visit is over.

Until now the engine kept it as long as the guest's other data: 400 days unless an admin sets another period, and never less than 30. Cancelling the booking did not remove it. [ADR-0046](0046-allergies-on-for-real-guests.md) left a shorter period open.

The clear value is in one place, the `dietary` column of the reservation. The guest record, the waitlist, the history, the event feed, webhooks, emails and logs never hold it (C82). A venue export reads the same column.

## Decision

1. **A cancel clears it**, in the transaction that cancels, whoever cancels: staff, a key, or the guest through the link.
2. **It goes seven days after the visit.** The hourly retention job clears it on its first run once the venue's current night (C100) is seven nights or more after the night of the visit. A visit of six nights ago keeps it. The status does not matter: a `no_show` and a booking that nobody marked lose it too.
3. **Every value goes**, those that staff wrote included, and whether the instance switch `DIETARY` is on or off.
4. **The seven days are fixed.** No venue setting changes them. The shortest retention period a venue can choose is 30 days, so the seven days always come first.
5. **Nothing brings a value back.** A cancel cannot be undone ([ADR-0063](0063-undo-a-status-change.md)), and undoing a status change later than the seven days returns the booking without the value. If an undo of a cancel is ever built, the booking comes back without its allergies, and staff ask again.
6. **Both paths seal the value first**, with reason `retention`, as [ADR-0045](0045-erased-data-is-blocked-before-it-is-destroyed.md) (points 6 and 8) says for what retention clears. That record does not change. If sealing fails, the cancel fails and cancels nothing, and the retention step clears nothing and runs again an hour later.
7. **The retention step writes no version and no event.** An event whose only news is that a value went would tell every reader of the feed, for the whole retention period, that this booking had an allergy. An integrator that copied the value deletes its copy when the booking is cancelled and seven days after the visit.
8. **Retention runs a minute after the API starts**, and then every hour. It used to run for the first time after an hour, so an API that restarted more often than that never deleted anything. `/health/retention` answers `503` when no pass has finished 15 minutes after the start. It used to wait three hours, which a restart always hid.

## Consequences

- Values already stored follow the same rule. The first runs after the update clear them, from a minute after the API starts and up to 5,000 per venue and run, cancelled bookings included. No migration and no index are needed.
- Retention trusts the server's clock. With the clock eight days ahead, a run clears the value of a visit that is tomorrow. The guides ask for a synchronized clock.
- A visit after midnight belongs to the night before (C100). With the day changing at 05:00, a booking for 01:00 on the 10th is of the night of the 9th, and its value goes from 05:00 on the 16th.
- Encrypted backups keep a cleared value until they rotate, 30 days by default. A restored dump brings values back, and the first retention run clears them again.
- The answer to a cancel no longer carries `dietary`.
- A guest who cancels to book another day is asked again, and the staff app says so before it cancels a booking that has a value. Moving the booking keeps it.
- A booking that is still `booked` seven days after its night loses the value. If staff then move it to a coming day, they have to ask the guest again.
- A value written on a visit older than seven days is accepted and goes on the next run.
- The sealed copy starts its blocking period at the cancel or at the seventh day, so it is destroyed earlier than when the value waited for the guest's other data.
- The booking note (`commentary`) is free text and keeps its own period. The engine cannot tell whether somebody wrote an allergy there.
- A venue export that an admin already downloaded keeps what it had.
- For a venue with 200,000 reservations and 10,000 values due, two runs cleared 5,000 each in 1.3 and 1.7 seconds. With nothing due, the query took 41 ms (one laptop, PostgreSQL 16).

### For the owner to see

- The approved consent text ([dietary-consent-text.md](../contract/dietary-consent-text.md), `2026-12-a`) still tells the guest that the detail goes with the rest of the booking data. The engine now deletes it sooner. This record does not change that text: a new wording needs the owner's approval and a new version id.

## Alternatives considered

- **A setting per venue.** Nobody has asked for another period, and every privacy notice would have to explain it.
- **168 hours after the booking ends.** A venue thinks in service nights, and the engine already counts them. With hours, two parties of one night would lose the value at different times.
- **An event when the seven days pass.** It would let integrators drop their copy without counting days. It would also mark, in a feed kept for months, which bookings had an allergy.
- **A migration that clears the old values.** It would skip the sealing, or repeat it in SQL without the key, and one long update could hold the table.
