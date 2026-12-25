# Waitlist

## Sub-features

"Añadir", the filter by day, "Sentar", "Quitar de la lista de espera".

## How to get to it (user POV)

Sidebar "Lista de espera".

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/waitlist.mjs`. It adds two parties, looks at another day and comes back, seats one and takes the other off, and reads the waitlist and the bookings back.

## Gotchas

- Seating creates a booking for tonight on a table of the seeded room. A new `up` starts from an empty one.
- Not covered: entries for another night, which only a guest makes in the public waitlist of the widget, and the allergy shortcut after seating.
