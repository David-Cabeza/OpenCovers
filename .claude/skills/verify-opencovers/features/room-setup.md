# Settings: the room and its services

## Sub-features

Add and change a table, add and change a service, and the editor of the plan: drag tables or move them with the arrow keys, add a bar, drag it, turn it, make it longer, delete it, and look at one zone. On a phone: slide the plan sideways, drag a table on it, and "Ver todo".

## How to get to it (user POV)

Sidebar "Ajustes", section "Sala".

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/room-setup.mjs [tablet|phone]`. It signs up an admin with a new restaurant (`scripts/own-venue.mjs`), so the seeded one stays as the other journeys need it. On the tablet it starts from an empty room; on the phone, from a room of three tables that does not fit. It reads tables, services and plan back from the server, also after what the form refuses.

## Gotchas

- Two new tables start in the same corner of the plan, the last one on top: drag that one away first.
- After a choice in a list the page stays locked for a moment. Wait for `body[data-scroll-locked]` to go before the next tap.
- On a phone, drag a table that is not the last one on the right. With the plan slid to its end, dragging the last one to the left makes the plan narrower, it slides under the finger, and the table lands further than it was dragged. It is a fault of the editor, seen while this walk was written and not fixed yet.
- Not covered: removing a table or a service (`removal.mjs`), and the arrow keys on a bar.
