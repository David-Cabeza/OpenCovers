# New reservation and walk-in when the answer is lost

## Sub-features

The warning that it is not known whether it was saved, the second press, changed details, a double press, closing and opening again, a clear refusal.

## How to get to it (user POV)

Sidebar "Agenda", then "Nueva reserva" or "Cliente sin reserva". The connection has to drop after the API saved, which the journey does.

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/lost-answer.mjs`. It lets each request reach the real API, cuts the answer, and counts the bookings of each invented guest through the search route. It cancels what it made, so it can run again.

## Gotchas

- A walk-in needs a free table now. If a run stopped halfway, its guests ("Prueba ...") still hold theirs: cancel them or run `down` and `up`.
- Not covered: the waitlist and API key dialogs, which use the same hook, and a request that hangs with no answer.
