# Settings: the room and its services

## Sub-features

Add and change a table, add and change a service, and the editor of the plan: drag tables, add a bar, move it with a finger or the arrow keys, turn it, make it longer, delete it, and look at one zone.

## How to get to it (user POV)

Sidebar "Ajustes", section "Sala".

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/room-setup.mjs`. It signs up an admin with a new restaurant (`scripts/own-venue.mjs`), so the seeded one stays as the other journeys need it. It starts from an empty room and reads tables, services and plan back from the server.

## Gotchas

- Two new tables start in the same corner of the plan, the last one on top: drag that one away first.
- After a choice in a list the page stays locked for a moment. Wait for `body[data-scroll-locked]` to go before the next tap.
- Not covered: removing a table or a service (`removal.mjs`), a phone.
