# ADR-0031: A booking after midnight belongs to its night

- Status: Proposed
- Date: 2026-11-30
- Deciders: David Cabeza (owner)

The owner agreed on 2026-11-30 that this is designed before it is built. This record is design only. Nothing in it is built.

## What changes for the restaurant

Today a table booked for 00:30 on Friday night is filed under Saturday. The host working Friday night does not see it on Friday's agenda, pre-shift sheet or pacing. At midnight the staff app's "today" jumps to Saturday, so the tables seated at 23:30 vanish from the agenda while the guests are still eating. Online guests are never offered a time after midnight, even when the service runs until 01:00.

After this change:

- A venue's day runs from a **day-change time** (05:00 unless the owner sets another) to the same time the next day. We call that span a **night**. Friday's night is Friday 05:00 to Saturday 05:00.
- Every booking belongs to one night. A 00:30 booking on Saturday morning belongs to Friday's night and shows on Friday's agenda, pre-shift sheet, floor plan, pacing and waitlist.
- The staff app stays on Friday until 05:00 on Saturday.
- Blocked dates, the booking horizon and the one-booking-per-guest-per-day limit count nights, not calendar days.
- Guests see and receive the real clock time. A 00:30 booking still reads "Saturday 26 December, 00:30" in the email and the calendar file.

## Decisions the owner takes

| # | Decision | Recommendation |
| --- | --- | --- |
| D1 | Which rule puts a booking on a night? | A fixed day-change time per venue, default 05:00. Not the booking's service (see Options). |
| D2 | Can a venue change the day-change time? | Yes, from 00:00 to 08:00, in Setup. 00:00 gives back today's calendar days. The answer warns when a service crosses the new time. |
| D3 | Do blocked dates, the horizon and the per-guest daily cap count nights? | Yes, all three. Blocking 24 December closes the whole night of the 24th, its 00:30 included, and leaves the 00:30 after the 23rd open. This reverses one line of [ADR-0013](0013-booking-policy.md). Lead time stays on the clock. |
| D4 | Do online guests get times after midnight? | Yes, under the night they belong to, marked "next day". Today they never see them. A venue that wants them staff-only already has the channel's service filter. |
| D5 | What do guest emails, the guest page and the calendar file say for 00:30? | The real calendar date and time, unchanged ("Saturday 26 December, 00:30"). No "Friday night" wording for now. |
| D6 | What does `date` mean for integrators? | On writes, unchanged: the calendar date of the time sent. On reads, every reservation gains `serviceDate` (its night). The agenda, search, pacing and floor `date` parameters change meaning to the night, announced as a breaking change. |
| D7 | What happens to bookings already stored? | Nothing is rewritten. The night is computed from each booking's start, so old bookings move to their night on the day the change ships. |

D6 touches the Widdot integration and MCP users. Telling them before the release is an owner task.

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
| Public availability and day strip | Times after midnight are dropped (`s.date === date`), so guests are never offered them. A night's day status ignores its tail. | `publicDayGrid`, `publicDays` | Verified |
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
| MCP | `reservation.list` is the calendar agenda. `reservation.search` is the calendar range. The availability tools tell agents to send the slot's date. | `apps/mcp/src/index.ts` | Code |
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

### C. One day-change time per venue, night derived from the start (recommended)

A booking's night is the local date of its start, minus one day when the local time is before the day-change time. A night N spans `[N at the day-change time, N+1 at the day-change time)` in the venue's time zone.

- One rule for bookings, "now", floor times, pacing and the rules. It does not read services, so overlapping services, services that start at midnight and services edited after booking do not matter.
- No backfill. Old bookings fall into their night as soon as the code reads them that way.
- Queries become a range on `starts_at`, which needs a new index `(venue_id, starts_at)`. That is a schema-only migration.
- Changing the day-change time moves the bookings between the old and the new time to the other night. The settings answer reports how many upcoming bookings that moves.
- A service that crosses the day-change time (a club open until 06:00 with the default 05:00) splits across two nights. The settings and services answers warn, and the owner moves the time.

### What a client's `date` means on writes

| Choice | Effect | Verdict |
| --- | --- | --- |
| W1. Calendar date of the time sent (today) | Every client that works today keeps working. #502 already hands the right `date` with each slot. | Keep |
| W2. The night | `date: Saturday, time: 00:30` would book Sunday 00:30 for every client that is correct today, silently. | Rejected |
| W3. Accept an optional `serviceDate` alongside | Two ways to say the same thing, and a conflict rule to define. Nobody asked for it. | Not now |

## Decision

We adopt option C with W1.

1. **Day-change time.** The venue config gains `dayChangeTime`, `HH:MM` from `00:00` to `08:00`, default `05:00`. Only an admin sets it. A `PUT` answers `warnings` naming each service whose window contains the time, and the number of upcoming active bookings whose night changes.
2. **The night of an instant.** `nightOf(instant)` is the local date of the instant, minus one day when the local time is before `dayChangeTime`. `nightRange(N)` is `[toTimestamp(N, t), toTimestamp(N+1, t))`. Both live in `lib/time.ts`. Both use wall-clock times, so a night is 23 or 25 hours on a clock-change night and no slot drifts.
3. **Reads.** Every reservation in every answer gains `serviceDate`, its night. `date` and `time` keep their meaning.
4. **Filters.** The agenda, search, pacing and the dietary warning filter by `nightRange` on `starts_at`. Pacing walks each slot as a wall-clock time on its own calendar day. `GET /floor` reads `date` as a night: a `time` before `dayChangeTime` is on the next calendar day.
5. **Availability.** The staff and public grids of night N list every slot whose start is in `nightRange(N)`, each with its calendar `date`. A service that opens at 00:00 joins the grid of the night before. The public grid stops dropping times after midnight and gains the same `date` per slot.
6. **Rules.** Blocked dates, the horizon and the per-guest cap compare `nightOf(start)`. The guest-day lock is keyed by night. "Today" for the horizon and for `past_date` is `nightOf(now)`. Lead time stays on instants. Service weekdays stay as ADR-0015 says.
7. **Writes.** `date` on create, walk-in and modify stays the calendar date of `time`. A move's cap runs when the night changes, not the calendar date.
8. **Waitlist.** A public entry's `date` is a night. "Today's" staff queue and the seat check use `nightOf(now)`. The leave link expires at the end of the entry's night. Retention removes public entries whose night is over.
9. **Staff app.** "Today" is `nightOf(now)` in the venue's time zone. Day headers read as nights where the venue has a service after midnight. Times after midnight show a "next day" mark. The night helpers of #498 are replaced by `serviceDate` and the slot `date` from the API, then deleted.
10. **Unchanged.** Emails, the guest page, the calendar file, webhook bodies and the event `changed` list keep the calendar date and clock time. `changed` keeps naming `date` when the calendar date changes.
11. **Contract.** `openapi.yaml`, `conformance.md` and `conformance-status.md` change together, with new cases written first as GAP. The CHANGELOG lists the change of meaning of the read parameters under Breaking.

### Plan

Each phase is one pull request to `main` with its own tests. Estimates are working days for one agent, with review.

| Phase | Pull request | Size |
| --- | --- | --- |
| 1 | `docs(contract)`: `dayChangeTime`, `serviceDate`, the night meaning of the read parameters, the rules by night, the waitlist, as new GAP cases. This ADR moves to Accepted. | 0.5 |
| 2 | `feat(api)`: `dayChangeTime` config with its warnings, `nightOf` and `nightRange`, the `(venue_id, starts_at)` index, `serviceDate` on every reservation answer. Additive only. Demo template sets the field. | 1 |
| 3 | `feat(api)`: agenda, search, pacing and floor by night, pacing slots on wall-clock time. The breaking phase. MCP descriptions of `reservation.list` and `reservation.search` updated. | 1 |
| 4 | `feat(api)`: blocked dates, horizon, per-guest cap and the move cap by night. | 1 |
| 5 | `feat(api)`: waitlist today, seat, link expiry and retention by night. | 0.5 |
| 6 | `feat(api)`: staff and public grids by night, public slots after midnight with their `date`. | 1 |
| 7 | `feat(web)`: today as the current night, night headers, "next day" marks, the setting in Setup, table chips across midnight, `lib/service-night.ts` removed. | 1.5 |
| 8 | `feat(widget)`: times after midnight under their night, booked with the slot's `date`. | 1 |

About 7.5 days in all. Phases 2 to 6 ship from the API alone. Until phase 7 the staff app keeps its own night logic, so the screens keep working between phases. Phase 3 is the one integrators notice, so the MCP release and the note to Widdot go with it.

## Consequences

**Easier.** The host sees one night on one screen, past midnight included. Pacing counts every guest who is in the room. A guest cannot book two tables on one night by straddling midnight. Blocking a night blocks all of it. The staff app no longer derives nights from service hours.

**Harder.** Every date filter becomes a time range, so a reader who writes `eq(reservations.date, …)` for a new feature gets the old bug back. Phase 2 adds `nightRange` as the one way to filter, and phase 3 leaves no `reservations.date` filter in the code. A service that crosses the day-change time is split. The read parameters change meaning, which integrators must learn.

**Accepted.** `date` on a reservation stays the calendar date. Clients that want the night read `serviceDate`. Changing the day-change time re-files the bookings between the two times. The clock-change bug in pacing is fixed in phase 3 as part of walking slots on wall-clock time.

## Alternatives considered

- **Option A, derive from the service at read time.** Rejected. Bookings move when services change, midnight-start services get the wrong night, and it cannot say which night it is now.
- **Option B, store `service_date` from the service.** Rejected for now. It needs a backfill and every write path, and it inherits A's midnight-start flaw. If a range on `starts_at` is ever too slow, C's night can be stored as a column computed by `nightOf`, with no change of meaning.
- **W2, `date` on writes means the night.** Rejected. It silently moves every correct booking from every existing client by a day.
- **Keep calendar reads and add a `night` parameter beside `date`.** Rejected. Two meanings of one word forever, while every caller wants the night. The project is pre-alpha and has two known integrators to tell.
- **Change only the staff app.** Rejected. The rules, pacing, the waitlist, MCP and the widget would still count calendar days.
