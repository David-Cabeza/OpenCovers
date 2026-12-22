# Service screen

## Sub-features

Reservation list with filters and search, floor plan, panel of a table or booking, swipe actions, hold and drag to another table.

## How to get to it (user POV)

It is the first screen after signing in. Sidebar "Servicio".

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/service.mjs`. It taps a table and expects `aria-pressed="true"` and "Volver a la lista"; swipes the first row left and checks "Mesa" is not covered; holds a row 500 ms, drags it to a table and reads the new table back after a reload.

## Gotchas

- Not every table accepts a booking (seats, overlaps), so the journey tries tables in order until one does.
- Not covered: "Seat", "No-show", walk-in, zones, and the mouse hover preview.
- Chrome's touch emulation is not an iPad. Scrolling and long-press behaviour in Safari still need a real device.
