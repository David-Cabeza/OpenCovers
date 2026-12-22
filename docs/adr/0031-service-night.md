# ADR-0031: A booking after midnight belongs to its night

- Status: Accepted (owner, 2026-11-30: D1, D2, D3, D5, D6 and D7; D4 was decided earlier with #505). Contract written: C99 to C105. Phases 2 to 6 built (C99 to C105 pass), and phase 7, the staff app.
- Date: 2026-11-30
- Deciders: David Cabeza (owner)

The owner agreed on 2026-11-30 that this is designed before it is built, and approved its decisions the same day. Phase 1 puts them in the contract (`docs/contract`, C99 to C105, written as GAP). Phase 2 builds `dayChangeTime` with its warnings, `nightOf` and `nightRange`, the `(venue_id, starts_at)` index and `serviceDate`. Phase 3 builds the night reads and pacing by held interval. Phase 4 builds the rules by night (C103). Phase 6 builds today as the current night on the public channel (C104). Phase 5, built after phase 6, takes the waitlist by night (C105). No code of phase 7 is built.

## What changes for the restaurant

Today a table booked for 00:30 on Friday night is filed under Saturday. The host working Friday night does not see it on Friday's agenda, pre-shift sheet or pacing. At midnight the staff app's "today" jumps to Saturday, so the tables seated at 23:30 vanish from the agenda while the guests are still eating. Since #505, merged on 2026-11-30, online guests are offered times after midnight (C98), and those bookings are filed the same way.

After this change:

- A venue's day runs from a **day-change time** (05:00 unless the owner sets another) to the same time the next day. We call that span a **night**. Friday's night is Friday 05:00 to Saturday 05:00.
- Every booking belongs to one night. A 00:30 booking on Saturday morning belongs to Friday's night and shows on Friday's agenda, pre-shift sheet, floor plan, pacing and waitlist.
- The staff app stays on Friday until 05:00 on Saturday.
- No existing integration changes what it books or which day it reads. New, optional fields and parameters carry the night.
- Blocked dates, the booking horizon and the one-booking-per-guest-per-day limit count nights, not calendar days.
- Guests see and receive the real clock time. A 00:30 booking still reads "Saturday 26 December, 00:30" in the email and the calendar file.

## Decisions

The owner approved D1, D2, D3, D5, D6 and D7 on 2026-11-30, as written below. D4 was decided before, with #505.

| # | Question | Decision |
| --- | --- | --- |
| D1 | Which rule puts a booking on a night? | A fixed day-change time per venue, default 05:00. Not the booking's service (see Options). It decides which night a booking is listed and counted on. It never changes what a client books. |
| D2 | Can a venue change the day-change time? | Yes, from 00:00 to 08:00, in Setup. 00:00 gives back today's calendar days. The answer warns when a service crosses the new time. |
| D3 | Do blocked dates, the horizon and the per-guest daily cap count nights? | Yes, all three. Blocking 24 December closes the whole night of the 24th, its 00:30 included, and leaves the 00:30 after the 23rd open. This reverses one line of [ADR-0013](0013-booking-policy.md), which #505 follows for online bookings (see "What the day-change time changes in #505"). Lead time stays on the clock. |
| D4 | Do online guests get times after midnight? | Already decided: the owner approved #505 on 2026-11-30, and it is merged (C98). It adds an optional `afterMidnight` object to public availability and `/days`, and leaves `times`, `slots`, `status` and `firstTime` as they are. This record builds on that shape and does not put those times anywhere else. |
| D5 | What do guest emails, the guest page and the calendar file say for 00:30? | The real calendar date and time, unchanged ("Saturday 26 December, 00:30"). No "Friday night" wording for now. |
| D6 | What does `date` mean for integrators? | Unchanged everywhere, on writes and on reads. Every reservation gains `serviceDate` (its night). The agenda, search and floor gain an optional `night` parameter, which the staff app and MCP use. No existing parameter changes meaning, because a client that reads a Friday-night list as calendar Friday would act on the wrong day without any error. |
| D7 | What happens to bookings already stored? | Nothing is rewritten. The night is computed from each booking's start, so old bookings move to their night on the day the change ships. |

D6 needs no notice to integrators before release. Telling Widdot and MCP users about `night` and `serviceDate` when they ship is enough.

## Context

A reservation stores `date` (the calendar date the client sent), `startsAt` and `endsAt` (instants), and `service` (the name of the service that placed it, frozen at booking). The availability grid of a date lists the services that open that day ([ADR-0015](0015-service-weekdays.md)), so a service from 19:00 to 01:00 lists 00:30 under Friday. Since #502 each slot carries the calendar `date` to send with it (Saturday for 00:30). Since #498 the staff app books such a slot on Saturday. Both were right, and both made the gap this record closes visible: the booking is stored and listed under Saturday.

### Every place that filters, counts or labels by date

"Verified" means run over HTTP against the API at `54e3b09` and PostgreSQL 16, with a Europe/Madrid venue, one service 19:00 to 01:00 every day, six tables of four, and D = Friday 2026-12-25. The script and its log are linked from the pull request. "Code" means read in the source only.

| Place | What it does today for night D, 00:30 | Source | How we know |
| --- | --- | --- | --- |
| Agenda (`GET /agenda`) | Listed on D+1. D lists the 23:30 booking of night D and the 00:30 booking of night D-1. | `listByDate`, `reservations.ts` | Verified |
| Pre-shift sheet | Reads the agenda of the day on screen, so the same as above. | `pre-shift-view.tsx` | Code |
| Staff "today" | The browser's calendar date. At 00:00 every screen without `?date=` moves to D+1. | `lib/day-param.ts` | Code |
| Floor plan (`GET /floor`) | `date` and `time` are a calendar instant. Night D at 00:45 has to be asked as D+1. The live view follows the clock, so it is right by accident, while its booking panel reads the D+1 agenda. | `getFloorPlan`, `floor-view.tsx` | Verified |
| Pacing (`GET /pacing`) | Night D walks its slots to 01:00 but counts only bookings stored on D. The 00:30 booking is in no pacing at all. A 23:30 booking is counted in the slots after midnight. | `getPacing` | Verified |
| Pacing across a clock change | Slots after midnight are the night's date plus 24 hours. On the October change a 03:30 slot is read at 02:30, in March at 04:30. | `slotTimestamp` | Verified (pure function) |
| Search (`GET /reservations/search`), demo bar | Calendar date range. `[D, D+1)` returns the 00:30 of night D-1 and misses the 00:30 of night D. | `searchReservations` | Verified |
| Staff availability | Lists 00:00 to 00:45 under D with `date` D+1. A service that opens at 00:00 is listed under D+1. | `gridAvailability` | Verified (first part), #498 (second) |
| Public availability and day strip | At `54e3b09`, before #505, times after midnight are dropped (`s.date === date`), so guests are never offered them. #505, merged since, adds them in a separate `afterMidnight` object (C98) and keeps the calendar rules. | `publicDayGrid`, `publicDays` | Verified at `54e3b09` |
| Per-guest daily cap | Counts calendar dates. With a cap of 1, a guest holding 00:30 of night D could also book 20:00 of night D, and was refused 21:00 of night D+1. The guest-day lock is keyed by calendar date. | `guestDayCount`, `lockGuestDay` | Verified |
| Blocked dates | Blocking D refused 21:00 of night D and accepted 00:15 of night D. Blocking D+1 refused 00:45 of night D. ADR-0013 chose this. | `blockedRange` in `timeReasons` | Verified |
| Booking horizon | With D the last bookable date, 21:30 of night D passed and 00:00 of night D failed with `beyond_booking_horizon`. Availability shows those times as taken. | `timeReasons` | Verified |
| Lead time | Compares instants. Right as is. | `timeReasons` | Code |
| Service weekdays | An overnight service belongs to the day it opens. Already night-like. | `serviceAt` | Code |
| Move (`modify`) | Moving 23:30 to 00:15 of the same night reports `changed: ["date","time"]`. The cap of a move runs only when the calendar date changes. | `moveRequest`, `moveCap`, `events.ts` | Verified |
| Walk-in, waitlist seat | Default date is the calendar date now, so a 00:30 walk-in is stored on D+1. | `walkIn` | Code |
| Staff waitlist | "Today's" queue is the venue's calendar today. At 00:30 a widget entry for night D leaves the default list, and seating it fails with `invalid_transition`. | `listWaitlist`, `seatWaitlist` | Code |
| Public waitlist | The leave link expires at the local midnight that ends the entry's date, in the middle of the night. Retention removes entries dated before calendar today. | `endOfDate`, `retention.ts` | Code |
| Event feed and webhooks | Webhook bodies carry no date. `changed` and the trace name `date` as a field. | `webhooks.ts`, `events.ts` | Code |
| Emails | Day from the stored calendar date, time from `startsAt`: "Saturday 26, 00:30". The resend email reads the same. | `notifications.ts`, `link-resend.ts` | Code |
| Calendar file (ICS) | UTC instants from `startsAt` and `endsAt`. Right as is. | `ics.ts` | Code |
| Self-service page | Shows the calendar date and time. The change cutoff uses the instant. | `public-booking.ts`, `Manage.tsx` | Code |
| MCP | `reservation.agenda` is the calendar agenda and requires `date`. `reservation.search` is the calendar range and requires `dateStart` and `dateEnd`. `reservation.list` is the authenticated guest's own list and takes no date. The availability tools tell agents to send the slot's date. | `apps/mcp/src/index.ts` | Code |
| Dietary warning | Counts bookings dated yesterday or later, which already covers a night's tail. | `dietaryValuesHidden` | Code |
| Staff app night helpers | The move dialog, the availability view and the agenda's first free time work out the night from service hours. | `lib/service-night.ts` (#498) | Code |
| New-reservation table chips | Read one calendar day's agenda, so a table busy from 23:30 shows free at 00:30 (the API still refuses it). | `new-reservation-dialog.tsx` | #498 |
| Exports | None. No CSV or download route exists. | Searched `apps/api`, `apps/web` | Code |
| Retention of bookings, guest last visit | Use instants. Right as is. | `retention.ts`, `guests.ts` | Code |
| Demo template | No service crosses midnight. | `demo/template.ts` | Code |

### Constraints

- The contract and its conformance cases come before the code.
- `apps/api/migrations/` is generated by Drizzle.
- Integrators exist: the published MCP package and the Widdot integration on the demo API. Any client that sends `date: Saturday, time: 00:30` today must keep booking the same instant.

## Options

Three ways to decide a booking's night, then what a client's `date` means.

### A. Derive the night from the booking's service, at read time

What the staff app does since #498: a time before its service's opening is on the next day, so its night is the day before.

- No migration.
- Every query needs the service definitions. The agenda becomes "two calendar days, then filter in code".
- A service renamed, deleted or given new hours after booking moves its old bookings to another night, or drops them back on their calendar day.
- A service that starts at midnight ("late session, 00:00 to 03:00") opens on the calendar day after, so its 00:30 lands on the wrong night. #498 saw this live with overlapping services.
- Gives no answer for "which night is it now?" when no service is open, which the staff screens and the waitlist need.

### B. Store a `service_date` column, set at write time from the service

The engine already knows the day the service opened (`serviceAt`), and a reservation already freezes its `service` name the same way.

- Equality filters, a plain index, a short diff in every reader.
- Service edits after booking change nothing.
- Every write path must set it: create, walk-in, waitlist seat, move, the demo seeding. A backfill must fill old rows from their stored service, with a fallback for services that no longer exist.
- Inherits A's midnight-service flaw and has the same gap for "now".

### C. One day-change time per venue, night derived from the start (chosen)

A booking's night is the local date of its start, minus one day when the local time is before the day-change time. A night N spans `[N at the day-change time, N+1 at the day-change time)` in the venue's time zone.

- One rule for bookings, "now", floor times, pacing and the rules. It does not read services, so overlapping services, services that start at midnight and services edited after booking do not matter.
- No backfill. Old bookings fall into their night as soon as the code reads them that way.
- Queries become a range on `starts_at`, which needs a new index `(venue_id, starts_at)`. That is a schema-only migration.
- Changing the day-change time moves the bookings between the old and the new time to the other night. The settings answer reports how many upcoming bookings that moves.
- A service that crosses the day-change time (a club open until 06:00 with the default 05:00) splits across two nights. The config save answers with a warning, and the owner moves the time. Saving a service does not warn (owner, 2026-11-30).

### What a client's `date` means on writes

| Choice | Effect | Verdict |
| --- | --- | --- |
| W1. Calendar date of the time sent (today) | Every client that works today keeps working. #502 already hands the right `date` with each slot. | Keep |
| W2. The night | `date: Saturday, time: 00:30` would book Sunday 00:30 for every client that is correct today, silently. | Rejected |
| W3. Accept an optional `serviceDate` alongside | Two ways to say the same thing, and a conflict rule to define. Nobody asked for it. | Not now |

### What the read parameters mean

The same hazard applies to reads. A client that is correct today pairs the `date` it asked with each row or slot it gets back.

| Change considered | What an existing client does wrong | Verdict |
| --- | --- | --- |
| Agenda `date` becomes the night | Asks for Saturday, no longer sees Saturday's 00:30 (filed under Friday), and sends no reminder for it. | Rejected. Add `night` instead. |
| Search `dateStart`/`dateEnd` become nights | Same as the agenda, at the edges of the range. | Rejected. Add `nightStart`/`nightEnd` instead. |
| Floor `date` becomes the night | Sends `date: Saturday, time: 00:45`, correct today, and gets Sunday 00:45. | Rejected. Add `night` instead. |
| A service that opens at 00:00 moves to the staff grid of the night before | A client from before #502 that ignores the slot `date` books Friday 00:30 instead of Saturday 00:30. | Rejected. The grid stays by opening day (ADR-0015). |
| Public times after midnight go into `times` or `slots` with a per-slot `date` | An older widget or a third party pairs them with the date it asked and books the night before. | Rejected. #505's separate `afterMidnight` object carries them. |
| Pacing counts the night's slots | Its slots already run to the end of the night under the date asked. Only the counts change, and they become right. Amended in section 4: a slot counts every booking that overlaps it, with no night filter. | Kept. A fix, not a change of meaning. |
| Rules by night (D3) | Changes which times are accepted, never the day of a time a client sends. A refusal is an explicit error. | Kept. Listed under Breaking in the CHANGELOG. |

## Decision

We adopt option C with W1.

1. **Day-change time.** The venue config gains `dayChangeTime`, `HH:MM` from `00:00` to `08:00`, default `05:00`. Only an admin sets it. A `PUT` answers `warnings` naming each service whose window contains the time, and the number of upcoming active bookings whose night changes.
2. **The night of an instant.** `nightOf(instant)` is the local date of the instant, minus one day when the local time is before `dayChangeTime`. `nightRange(N)` is `[toTimestamp(N, t), toTimestamp(N+1, t))`. Both live in `lib/time.ts`. Both use wall-clock times, so a night is 23 or 25 hours on a clock-change night and no slot drifts.
3. **Reads.** Every reservation in every answer gains `serviceDate`, its night. `date` and `time` keep their meaning. No existing query parameter changes meaning.
4. **Filters.** The agenda and the floor take an optional `night`, and search takes `nightStart` and `nightEnd`, each exclusive of `date` or `dateStart`/`dateEnd` (both sent is `invalid_request`). They filter by `nightRange` on `starts_at`. With `night`, the floor reads a `time` before `dayChangeTime` on the next calendar day. Pacing keeps `date`, which already names a night in its answer, and now counts by `nightRange`, walking each slot as a wall-clock time on its own calendar day. The dietary warning filters by `nightRange` too.

   Amendment 2026-11-30, phase 1: pacing reads no night filter. A service that opens at 00:00 is listed under the day it opens (section 5), while its bookings have the night before as `serviceDate`, so counting by `nightRange` would show 0 covers in its slots. Pacing is meant to count every guest in the room (Consequences). So each slot, walked as a wall-clock instant on its own calendar day, counts every `booked` or `seated` booking whose held interval contains that instant, whatever its night or calendar date (and `attended` ones, see the amendment of 2026-12-22). Pacing keeps `date`, its answer shape and its slots. C102 states it. The instant of a wall-clock time comes from the same conversion a create uses, so a slot and a booking made from it agree. That conversion (`toTimestamp`) is off by an hour around a clock change today, which is a separate bug: see the conformance status note on C102.

   Note 2026-11-30, phase 3: the night reads do not filter by `nightRange` alone. When the clock skips or repeats `dayChangeTime` itself, `nightRange` and `nightOf` differ by up to the length of the change, and an agenda read would leave out a booking whose `serviceDate` is the night asked. So the query takes `nightRange` with a day to spare on each side and keeps the rows by `nightOf`. The dates that stay on `reservations.date` are the calendar reads of the agenda and search, which keep their meaning, and the per-guest cap until phase 4.

   Amendment 2026-12-22: pacing also counts an `attended` booking, in the slots before the instant it was marked `attended`. Leaving it out emptied the slots of a night as its tables were closed. Counting its whole held interval would show as taken the time after an early departure. The instant is that of its `attended` event, so no migration. When retention has deleted the event, the booking counts its whole held interval. C102 states it.

   Note 2026-11-30: `toTimestamp` is fixed and pacing already reads each slot as a wall-clock time on its own calendar date, ahead of phase 3 ([ADR-0032](0032-clock-change-times.md), C8). Counting by held interval is still phase 3.
5. **Availability.** The staff grid stays by opening day (ADR-0015), with a `date` per slot (#502). A service that opens at 00:00 stays in the grid of the day it opens, while its bookings get the night before as `serviceDate`. The staff app fetches both grids when it shows a night. The public side is #505's: after-midnight times only in `afterMidnight`, with its own `date`. This record adds nothing to the public shape. (Phase 6 adds `currentNight` to the public config: see the note under "What the day-change time changes in #505".)
6. **Rules.** Blocked dates, the horizon and the per-guest cap compare `nightOf(start)`. The guest-day lock is keyed by night. "Today" for the horizon and for `past_date` is `nightOf(now)`. Lead time stays on instants. Service weekdays stay as ADR-0015 says.
7. **Writes.** `date` on create, walk-in and modify stays the calendar date of `time`. A move's cap runs when the night changes, not the calendar date.
8. **Waitlist.** A public entry's `date` is a night. "Today's" staff queue and the seat check use `nightOf(now)`. The leave link expires at the end of the entry's night. Retention removes public entries whose night is over.
9. **Staff app.** "Today" is `nightOf(now)` in the venue's time zone. Day headers read as nights where the venue has a service after midnight. Times after midnight show a "next day" mark. The night helpers of #498 are replaced by `serviceDate` and the slot `date` from the API, then deleted.
10. **Unchanged.** Emails, the guest page, the calendar file, webhook bodies and the event `changed` list keep the calendar date and clock time. `changed` keeps naming `date` when the calendar date changes.
11. **Contract.** `openapi.yaml`, `conformance.md` and `conformance-status.md` change together, with new cases written first as GAP. The CHANGELOG lists the rules by night under Breaking, as they change which times are accepted. The new parameters and `serviceDate` are Added.

### What the day-change time changes in #505

#505 keeps the engine's rules as they are: blocked dates, the horizon and the per-guest cap by the calendar date of the time, weekdays by opening day, lead time on the clock. Its `afterMidnight` shape stays. Phase 6 changes only which times it lists.

| Rule | #505 as built | With D1 and D3 |
| --- | --- | --- |
| Blocked date D | Day D still offers its after-midnight times. Blocking D+1 removes them. | Blocking D removes them. Blocking D+1 leaves them. |
| Horizon ends on D | Day D offers no after-midnight times. | Day D offers them. |
| Per-guest cap of 1 | A guest with 21:00 on D may also book D's 00:30, and that 00:30 blocks the guest's D+1 evening. | One booking per night: the 00:30 is refused, and the D+1 evening is free. |
| After midnight, now is Saturday 00:30 | Friday is past, so the rest of Friday's night is not offered. | Friday is still "today" until 05:00, so its remaining after-midnight times are offered under Friday, past lead time. The widget's own strip must agree on "today". |
| Service ends after the day-change time | Not a case. | A time after 05:00 listed in Friday's `afterMidnight` has Saturday as `serviceDate`. The settings warning covers it. |
| `afterMidnight.date`, weekdays, lead time | Calendar date, opening day, clock. | Unchanged. |

Note 2026-11-30, phase 4: the public reads and the create share one rule path, so the first three rows and the rules of row five are built with phase 4. A read that kept calendar rules would have offered times the create refuses. `past_date` and `beyond_horizon` count from the current night too (section 6). Left for phase 6: row four, and the default `from` of `/days`. Until then, between 00:00 and the day-change time, the current night's remaining times are not listed online, though a create takes them.

Note 2026-11-30, phase 6: two things differ from what this record planned.

- The public shape gains one field, although the plan says phase 6 changes none. The public config carries `currentNight`. Without it the widget takes today from the browser, so between 00:00 and the day-change time it offers a last date that answers `beyond_horizon`, and it cannot work the night out, because the config holds neither `dayChangeTime` nor the night. The field is optional in the contract and says nothing else about the venue. The last bookable night needs no field of its own: it is `currentNight` plus `maxAdvanceDays`.
- `afterMidnight` no longer drops a date for being before today, neither by the calendar nor by the night. Each start is judged by the create's rules, which already refuse a past one. A date before the current night keeps a start only when a service runs past the day-change time, which with `00:00` is any service past midnight. A create takes such a start, so the read lists it, beside `reason: past_date`.

Update 2026-12-01: the widget reads both changes since #520. Its first, default and last dates come from `currentNight`, and without that field from the browser's date.

Note 2026-12-01, phase 5 (section 8), built as planned with these points.

- The leave link's end is worked out at each read from the entry's night and the venue's `dayChangeTime` and time zone, and compared with the database clock. The stored `expires_at` still records the end at the time the link was made, and nothing reads it. So a link made before this phase, or before the venue moved its day change, ends with its night, as C105 now says. As with D7, nothing is rewritten.
- The caps of the public join (C71) count entries of the current night or later.
- Not changed, and open: the join still follows the `status` of `/days` (C69), which is stated over starts on the date itself (C98). Once those have all passed, from late evening and after midnight, tonight reads `closed` even when its free tables after midnight run out, and it takes no new join. Entries already made keep working. Offering `full` there changes C63, C98 and C69.
- A service that opens at 00:00 is listed under the day it opens, while its starts belong to the night before. A join for that date names the later night, so its entry cannot be seated during that service.

Note 2026-12-01, phase 7 (section 9), built as planned with these points.

- Section 5 says the app fetches both grids when it shows a night. It does so for availability and for pacing, and only for a venue where a service opens before the day change. From the grid of the night's own date it takes everything but what belongs to the night before, and from the next date's grid what belongs to this night. So each time is listed under one night, and a service that runs past the day change keeps its tail under the day it opens, although a booking there reads the next night.
- Every screen that shows a day waits for the venue's config, at most 4 seconds. If it fails or does not answer, the lists take the engine's default day change, `05:00`, so that bookings and their allergies stay on screen, and say so. Until it is read no write works a date out from that guess: a time typed on the agenda is not booked and a reservation is not moved, the list of earlier open reservations is not offered, the waitlist leaves the server to judge a seat, and the floor plan goes by calendar `date`. Walk-ins still work, as they send no date, and so does booking a slot of Availability, which sends the `date` the API gave that slot.
- The floor plan also reads the agenda of the night before when a table is held by a booking that is not in the night on screen, so its allergy mark is not lost at the day change.
- A time typed by hand is sent with the calendar date it has in the night on screen: the next date when it is before the day change.
- Open, two cases where the availability grid and the night disagree: a service that runs past the day change, and any service past midnight with the day change at `00:00`. The grid keeps the tail of the service under the day it opens (section 5), while a booking there belongs to the next night. First, a typed time and a listed slot of the same clock time name different mornings: with `00:00`, 00:30 typed on Friday's agenda books early Friday, and Friday's availability lists 00:30 **+1**, early Saturday. With `05:00` and a service from 22:00 to 06:00, the same happens to 05:30. Second, the move dialog of a booking in such a tail opens on its own night, whose grid does not hold it: it shows the booking's own time alone, marked current, without the times around it, and the same clock time listed under the service is the next morning. The staff app before this phase listed them, by working the night out from the service hours, which section 9 removes.

### Plan

Each phase is one pull request to `main` with its own tests. Estimates are working days for one agent, with review.

| Phase | Pull request | Size |
| --- | --- | --- |
| 1 | `docs(contract)`: `dayChangeTime`, `serviceDate`, the new `night` parameters, pacing by night, the rules by night, the waitlist, as new GAP cases. This ADR moves to Accepted. | 0.5 |
| 2 | `feat(api)`: `dayChangeTime` config with its warnings, `nightOf` and `nightRange`, the `(venue_id, starts_at)` index, `serviceDate` on every reservation answer. Additive only. Demo template sets the field. | 1 |
| 3 | `feat(api)`: `night` on agenda and floor, `nightStart`/`nightEnd` on search, pacing walks wall-clock slots and counts every booking that overlaps each one (amendment to section 4). Additive. MCP `reservation.agenda` gains an optional `night` and `reservation.search` optional `nightStart` and `nightEnd`, and their `date`, `dateStart` and `dateEnd` become optional, since both tools require them today. | 1 |
| 4 | `feat(api)`: blocked dates, horizon, per-guest cap and the move cap by night. | 1 |
| 5 | `feat(api)`: waitlist today, seat, link expiry and retention by night. | 0.5 |
| 6 | `feat(api)`: the public `afterMidnight` of #505 follows the rules by night (section 6) and "today" by `nightOf(now)`. No change of shape. | 0.5 |
| 7 | `feat(web)`: today as the current night, night headers, "next day" marks, the setting in Setup, table chips across midnight, `lib/service-night.ts` removed. | 1.5 |

About 6 days in all, after #505. The widget work this record first planned (online times after midnight) is #505 and is not counted. Phases 2 to 6 ship from the API alone. Until phase 7 the staff app keeps its own night logic, so the screens keep working between phases. Phase 4 is the one that changes what is accepted, so its release notes go to integrators.

## Consequences

**Easier.** The host sees one night on one screen, past midnight included. Pacing counts every guest who is in the room. A guest cannot book two tables on one night by straddling midnight. Blocking a night blocks all of it. The staff app no longer derives nights from service hours.

**Harder.** Every date filter becomes a time range, so a reader who writes `eq(reservations.date, …)` for a new feature gets the old bug back. Phase 2 adds `nightRange` as the one way to filter, and phase 3 leaves no `reservations.date` filter in the code. A service that crosses the day-change time is split. The agenda, search and floor carry two parameters, `date` and `night`, for as long as old clients exist.

**Accepted.** `date` on a reservation stays the calendar date. Clients that want the night read `serviceDate` or ask with `night`. Changing the day-change time re-files the bookings between the two times. A midnight-start service sits in one staff grid and its bookings on the night before. The clock-change drift in pacing, slots after midnight read as the date plus 24 hours, is fixed in phase 3 as part of walking slots on wall-clock time. The hour `toTimestamp` gets wrong around a clock change is a separate bug (amendment to section 4).

## Alternatives considered

- **Option A, derive from the service at read time.** Rejected. Bookings move when services change, midnight-start services get the wrong night, and it cannot say which night it is now.
- **Option B, store `service_date` from the service.** Rejected for now. It needs a backfill and every write path, and it inherits A's midnight-start flaw. If a range on `starts_at` is ever too slow, C's night can be stored as a column computed by `nightOf`, with no change of meaning.
- **W2, `date` on writes means the night.** Rejected. It silently moves every correct booking from every existing client by a day.
- **Change the meaning of `date` on the agenda, search and floor to the night.** Rejected. It was this record's first proposal. A client that is correct today would read or seat the wrong day with no error (see "What the read parameters mean").
- **Put public times after midnight into `times` or `slots` with a per-slot `date`.** Rejected. It was this record's first proposal. An older widget would book the night before. #505's `afterMidnight` avoids it.
- **Change only the staff app.** Rejected. The rules, pacing, the waitlist, MCP and the widget would still count calendar days.
