# Blocked guests

## Sub-features

Block an email or a phone, list, look up, take the block away, and what the blocked guest sees in the booking page.

## How to get to it (user POV)

No screen of its own: an integration, or an admin with their session, uses `/v1/venues/{id}/blocklist`. Its effect shows in the booking page and in the log of "Equipo".

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/blocklist.mjs`. An admin's session blocks an invented email, the widget refuses it and takes another guest, the log shows it, and after the block is taken away the same guest books. Then the same with a phone, up to taking the block away.

## Gotchas

- An API key cannot read the list: it answers 403. The walk tries one to read.
- The refusal in the booking page must not say why: its text is the one of any failure it does not know. A server that breaks shows the same text, so the walk also needs the answer 409 `booking_declined`.
- It uses the seeded restaurant, which has its booking page open, and leaves two bookings eight days ahead and no block.
- Not looked at: that taking one block away leaves the others. The walk has one at a time.
- Not covered: a button to block from the record of a guest, which does not exist, and the public waitlist.
