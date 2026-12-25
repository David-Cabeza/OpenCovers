# The guest's private link

## Sub-features

The link on the confirmation, the booking it shows, changing the party size and the note, cancelling, the link after the cancellation.

## How to get to it (user POV)

Book in the widget. The confirmation shows the link; the confirmation email carries it too.

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/guest-link.mjs`. It books a week ahead on a phone, opens the link, changes and cancels, and reads each result back with a staff session in a separate browser context.

## Gotchas

- The page takes the token out of the address, so a reload loses it: go to `about:blank` and open the link again.
- The token is kept out of the evidence. Do the same in a new step: no `log` or `answer` of the link.
- Not covered: a change refused near the booking time, languages other than Spanish.
