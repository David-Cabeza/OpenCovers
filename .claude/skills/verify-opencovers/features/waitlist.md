# Waitlist

## Sub-features

"Añadir", "Sentar", "Quitar de la lista de espera".

## How to get to it (user POV)

Sidebar "Lista de espera".

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/waitlist.mjs`. It adds two parties, seats one and takes the other off, and reads the waitlist and the bookings back.

## Gotchas

- Seating creates a booking for tonight on a table of the seeded room. A new `up` starts from an empty one.
- Not covered: the date filter, entries for another night, the public waitlist of the widget.
