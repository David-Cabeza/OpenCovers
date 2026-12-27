# Agenda: what happens to a booking

## Sub-features

"Editar detalles" (the note), "Mover reserva", "Cambiar mesas", "Ver traza", "Sentar", "Marcar como atendida", "No se presentó" (asks first), "Deshacer" in the message and in the row's menu, "Cancelar" (asks first, and with the party seated it says that the visit stops counting and offers "Marcar como atendida").

## How to get to it (user POV)

Sidebar "Agenda", pick the day, then the actions button of a reservation's row.

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/agenda.mjs`. It makes two bookings nine days ahead, so no other journey's booking is in the way, and one for the quarter just begun, because a no-show is taken from the hour of the booking on. It undoes a wrong "Sentar", "Marcar como atendida" and "No se presentó", asks to cancel a seated party and marks it attended from there, on a tablet, at a phone's size and with the keyboard, double taps "Cancelar" with the row at the height where the second tap lands on each answer, cancels another seated one, gives a table away with a request of its own to see the undo refused, and after each change reads the reservation back from the server.

## Gotchas

- The end of a date range is not in it: ask for `nightEnd` as the day after.
- The time choices of "Mover reserva" are transparent radio inputs: `check({ force: true })`.
- Not covered: unclosed reservations of earlier nights, allergies and diets, the `read` role.
