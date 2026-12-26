# ADR-0062: The last status change of a visit can be undone

- Status: Accepted
- Date: 2026-12-26
- Deciders: David Cabeza (owner)

## Context

Seating, `attended` and `no_show` are one tap in the staff app, made on a tablet and in a hurry, and each was final. A wrong "no-show" freed the table at once and the engine could give it away. A guest who then walked in had no booking. The staff could also mark tomorrow's bookings, which nobody can have missed yet.

Nothing is lost when a booking is marked. Its table allocations stay with `active` false, and the exclusion constraint reads the active ones only. Each status has one way in: `seated` and `no_show` from `booked`, `attended` from `seated`.

## Decision

1. **`POST /venues/{venueId}/reservations/{reservationId}/status/undo`**, with `{ "version" }` and an `Idempotency-Key`. `no_show` and `seated` go back to `booked`, and `attended` to `seated`. The version is the one the person sees, so it never undoes what somebody else did after.
2. **It comes back whole or not at all.** The same tables are held again, in one transaction and under the planner lock. If another booking took one of them, the call fails with `slot_taken` and writes nothing. It never picks another table: the person who corrects a mistake has to know that something changed.
3. **No time limit.** It works while the tables are free and the guest's data is not erased, so an earlier night can be corrected too.
4. **It is a correction, not a booking.** Hours, notice, the blocklist and the guest's daily cap are not asked again. What the room can hold is: the tables, who sits at them now (C159), and `overbookingCeiling` for a booking without tables.
5. **A guest who sat without a booking has no "seated" to undo.** That reservation was never `booked`. Its history has no move to `seated`, which is how the engine knows. Staff cancel it, which frees the table.
6. **`undoTo` on the reservation** says what an undo would give back, `booked`, `seated` or null, so a client offers it only where it exists and does not copy the rule.
7. **The event is `modified` with `changed: ["status"]`.** The history keeps both lines, the mark and the undo, each with who and when.
8. **A no-show can be marked from the hour of the booking on** (C157), in the engine, so a key or an assistant is held to it too. Before that, a guest who calls to say they are not coming is cancelling. The engine compares two instants, so the night, the time zone and midnight do not matter.
9. **No MCP tool.** An assistant that marked the wrong visit tells the person, who undoes it in the staff app.

There is no migration. The status before and after goes in `events.placement`, which is JSON.

### What does not come back

The guest's late notice. ADR-0043 deletes it when the booking stops being `booked`, so that it never becomes a history of lateness, and the database refuses one on any other status. Bringing it back would mean storing it somewhere else. The staff app says so when it undoes a booking whose notice it was showing.

## Consequences

- A receiver of events that acted on a `no_show` sees a `modified` after it and has to read the reservation. The names `changed` can hold gain one, `status`. A client that refuses a name it does not know has to add it.
- Undoing can take a guest above their daily cap, if they booked again meanwhile.
- The guest's link reads as confirmed again. No email goes out, as none went out when the booking was marked.
- In a demo sandbox a finished booking can turn active again, so the undo counts against the cap of active bookings (ADR-0022, amended).
- A party still sitting at the table does not stop a no-show from going back to `booked`, when their planned hours do not overlap. The booking waits for its table, as every booking behind a late party does (C159), and cannot be seated there until it is free.

## Alternatives considered

- **`booked` as one more value of the status route.** It would not say what is being undone, and a stale screen could undo the wrong thing.
- **A time limit, such as ten minutes.** The mistake is often seen when the guest arrives, or the day after. The free table is the limit that matters.
- **Give another table when the first is taken.** It hides from the staff that the table they had promised is gone.
- **A new event type.** ADR-0028 rejected it: a receiver that knows only today's types would skip it and miss the change.
- **Ask before every mark instead of undoing.** A question answered forty times a night is no longer read. The staff app asks only for a no-show, which gives the table away.
- **Allow a no-show from the start of the day.** Rejected by the owner.
