# Guest booking widget

## Sub-features

Day, party size, time, summary, details with the data protection notice, confirmation with the self-service link.

## How to get to it (user POV)

The restaurant's booking link, `/w/{bookingKey}`. `verify.sh up` prints it before its `ready.` line.

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/widget.mjs`. It books the first free time on a phone, waits for "Reserva confirmada", then signs in as staff and finds the guest with `reservations/search`. With `cut`, the answer to the booking is lost, cut or replaced by a server in between: in the seven languages a guest with an email and one with only a phone read that nobody knows whether it was saved, further presses keep the key, and each guest ends with one booking.

## Gotchas

- The time and choice controls are transparent radio inputs, so a click on the visible label needs `check({ force: true })`.
- Use a new contact on each run; the journey builds one from the guest name.
- Sending solves a proof of work and waits for the 3 second minimum, so allow 30 seconds.
- Not covered: waitlist, lost link, a whole confirmed booking in another language. Changing and cancelling are [guest-link.md](guest-link.md).
