# Agenda: what happens to a booking

## Sub-features

"Editar detalles" (the note), "Mover reserva", "Cambiar mesas", "Ver traza", "Sentar", "Marcar como atendida", "No se presentó", "Cancelar".

## How to get to it (user POV)

Sidebar "Agenda", pick the day, then the actions button of a reservation's row.

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/agenda.mjs`. It makes three bookings nine days ahead, so no other journey's booking is in the way, and after each change reads the reservation back from the server.

## Gotchas

- The end of a date range is not in it: ask for `nightEnd` as the day after.
- The time choices of "Mover reserva" are transparent radio inputs: `check({ force: true })`.
- Not covered: unclosed reservations of earlier nights, allergies and diets, the `read` role.
