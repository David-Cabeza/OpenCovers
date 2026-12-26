# Service screen

## Sub-features

Reservation list with filters and search, floor plan, panel of a table or booking, the zones of the plan, swipe actions, hold and drag to another table, "Sentar", "No vino" (asks first), "Sentar sin reserva", "Marcar como atendida", "Deshacer" in the message.

## How to get to it (user POV)

It is the first screen after signing in. Sidebar "Servicio".

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/service.mjs`. It taps a table and expects `aria-pressed="true"` and "Volver a la lista"; swipes the first row left and checks "Mesa" is not covered; holds a row 500 ms, drags it to a table and reads the new table back after a reload. Then it makes two bookings for tonight in the agenda, one of them for the quarter just begun, seats one from its panel and marks the other as not come by sliding its row, undoes each of the three marks once, seats a walk-in at a free table, and marks both parties as attended, reading each status back from the server.

## Gotchas

- Not every table accepts a booking (seats, overlaps), so the journey tries tables in order until one does.
- A table that is free now can have a booking soon, and then the server refuses the walk-in: the journey closes the message and tries the next table.
- Not covered: the mouse hover preview, the notice of the tables the web leaves out because nobody marked them, and a real iPad.
- Chrome's touch emulation is not an iPad. Scrolling and long-press behaviour in Safari still need a real device.
