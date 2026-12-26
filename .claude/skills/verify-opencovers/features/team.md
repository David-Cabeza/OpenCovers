# Team

## Sub-features

"Invitar" with a role, the list of invitations, "Revocar", change a role, remove a person, the audit log, and what someone who is not an admin finds in the sidebar and in the settings.

## How to get to it (user POV)

Sidebar "Equipo". Only an admin has it.

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/team.mjs`. It signs up an admin with a new restaurant (`scripts/own-venue.mjs`), so the seeded one stays as the other journeys need it. The invited person signs up from the link in a browser context of their own, so both sessions are open at once. After each change it asks the server with both.

## Gotchas

- Someone who is not an admin and opens `?view=team` gets the screen "Servicio".
- The list of a member has its roles in lower case ("lectura"), the invitation dialog with a capital ("Lectura").
- The token of an invitation is written over (`hide`) before the screenshot.
- Not covered: handing over who can create venues, offered only with `SIGNUP=first-user`.
