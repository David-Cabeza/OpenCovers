# Team

## Sub-features

"Invitar" with a role, the list of invitations, "Revocar", change a role, remove a person, the audit log, and what someone who is not an admin finds in the sidebar and in the settings.

## How to get to it (user POV)

Sidebar "Equipo". Only an admin has it.

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/team.mjs`. It signs up an admin with a new restaurant (`scripts/own-venue.mjs`), so the seeded one stays as the other journeys need it. The invited person signs up from the link in a browser context of their own (`person`), so both sessions are open at once. The admin reads each change back from the server. The other person adds to the waitlist. The server refuses them the team, the keys, revoking a key, and a change of the booking rules or of the booking page. As a reader they are refused the waitlist too. Once removed, they do not find the restaurant.

## Gotchas

- Someone who is not an admin and opens `?view=team` gets the screen "Servicio".
- The list of a member has its roles in lower case ("lectura"), the invitation dialog with a capital ("Lectura").
- Removing someone from their last restaurant ends their session: the server answers 401 until they sign in again, and then 404 for the restaurant.
- Not looked at: that removing one person of two, or revoking one invitation of two, leaves the other.
- Not covered: handing over who can create venues, offered only with `SIGNUP=first-user`.
