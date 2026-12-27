# Settings: General and Online

## Sub-features

General: "Aceptar reservas" with its notice address, booking rules, the hour the day changes, how long guest data is kept and blocked, the booking policy, the mail account of the restaurant. En línea: public profile, booking page with its zones, look, logo, code to embed and key.

## How to get to it (user POV)

Sidebar "Ajustes", sections "General" and "En línea". Only an admin changes them.

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/venue-settings.mjs [general|online]`. It signs up an admin with a new restaurant (`scripts/own-venue.mjs`), so the seeded one stays as the other journeys need it. Each change is read back from the server, and what a guest or a search engine sees is opened with no session. The Online section ends by turning off the bookings, the booking page and the public profile, one at a time, and asks for the address of each.

## Gotchas

- The save bar covers the bottom of the screen: `show(locator)` brings what the step is about to the middle before the screenshot.
- The logo upload needs `LOGO_TAKEDOWN_CONTACT`, which `verify.sh up` sets to an invented address.
- The mail key is invented too: the walk confirms the sender and never sends a message.
- Shortening how long guest data is kept opens a dialog; raising it does not.
- Not looked at: that saving the booking policy alone leaves the booking rules as they were.
- Not covered: a message that arrives, the nightly deletion, the export, and what someone who is not an admin sees (`team.mjs`).
