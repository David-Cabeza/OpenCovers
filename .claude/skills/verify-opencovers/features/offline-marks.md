# The Service screen with no network

## Sub-features

A mark that got no answer: its message, the line in the booking's panel, "Sin confirmar" on its row, the buttons of the other tables, "Enviar otra vez" with and without network, nothing sent when the network returns, an answer lost after the save (the message goes by itself), a table that is another party's by then, a change of table, an edit and a no-show without network, and a corrected name and contact without network and then with its answer lost.

## How to get to it (user POV)

Sidebar "Servicio". Turn the wifi off with the screen loaded, then tap a mark.

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/offline-marks.mjs tablet-es`, and again with `tablet-en`, `phone-es` and `phone-en`. It makes a restaurant of its own, cuts the network of the browser (`setOffline`) or only the answer (`route`), and reads every result back with a second device, which also gives the table to another party.

## Gotchas

- `setOffline` is a browser that knows it has no network. A wifi that stays associated with no internet is not covered: there a request can wait instead of failing.
- Not covered: the drag of a booking, the undo and the late notice without network (component tests in `service-offline.test.tsx`), and what a reload loses.
