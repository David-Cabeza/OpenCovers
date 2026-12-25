# New reservation and walk-in when the answer is lost

## Sub-features

The warning that it is not known whether it was saved, the second press, changed details, a double press, closing and sending again from the message (with and without connection), the same details typed again, the old message after that (no button), a second party that is really the same, an answer that takes long, a late answer with the next guest's dialog open, a clear refusal after a lost answer, signing out and a session that expires with a write in flight (the sign-in screen names nobody).

## How to get to it (user POV)

Sidebar "Agenda", then "Nueva reserva" or "Cliente sin reserva". The connection has to drop after the API saved, which the journey does.

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/lost-answer.mjs`, and again with `VIEWPORT=390x844` for a phone, where messages take the whole width. It lets each request reach the real API, cuts or holds the answer, and counts the bookings of each invented guest through the search route. It cancels what it made, so it can run again.

## Gotchas

- The hours of the demo close from 23:45 to 09:00, and then every booking and walk-in is refused. `verify.sh` opens its own venue at every hour, from one day change to the next.
- A walk-in needs a free table now. The journey first cancels what a run that stopped halfway left ("Prueba ...").
- Not covered: the waitlist and API key dialogs, which use the same hook, and what a reload of the page loses: the messages in doubt are not stored.
