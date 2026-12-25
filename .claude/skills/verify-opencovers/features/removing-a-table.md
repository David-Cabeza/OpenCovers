# Removing a table or a service

## Sub-features

What the dialog says before a table or a service is removed: how many active bookings use it, the nearest five, how many
are left without a table or on too few seats, and that it does not know when the count is not complete.

## How to get to it (user POV)

Sidebar "Ajustes", tab "Sala", the bin of a row in "Mesas" or "Servicios". Removing is for admins.

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/removal.mjs tablet es`, then `phone` (320x568) and `en`. Each
run adds six tables and eight bookings, so runs do not disturb each other. It fails if the buttons move by a pixel
between counting, the answer and a failed read, or if one is off the screen or under 44 px. `verify.sh run`, and so CI
(`verify-screens`), runs it on a tablet in Spanish; run the phone and the English screens by hand.

## Gotchas

- A count is used again for 15 seconds, so reload to see it count.
- Not covered: the keyboard, and a venue with no booking horizon.
