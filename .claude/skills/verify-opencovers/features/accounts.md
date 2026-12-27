# Accounts: sign up, first restaurant, invitation

## Sub-features

"Registrarse" and its refusals, "Crear tu primer local", the screen of an invitation signed in and signed out, a link already used, and the Back button on a tablet that two people share.

## How to get to it (user POV)

Open the app with no session, or open an invitation link.

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/accounts.mjs`. It signs a new person up on screen. The invitations come from another restaurant, made with `scripts/own-venue.mjs`; `team.mjs` walks how an admin makes one.

## Gotchas

- The token goes in the fragment of the link and leaves the address as soon as the page reads it.
- The screen of a used link only asks whether it works (`/v1/invitations/check`). The walk also redeems it through the API, which must refuse.
- Load the link with a full navigation: a change of the fragment alone does not open the invitation.
- The last two steps open a browser of their own that keeps pages in memory for Back, as a person's does. Playwright turns that off everywhere else.
- Not looked at: the role given by an invitation to read, when who accepts it is already signed in. Signed in, the walk joins with one to write.
- Not covered: closed sign-up, and an invitation that expires.
