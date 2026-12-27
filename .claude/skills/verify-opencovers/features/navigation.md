# Signing in and moving around

## Sub-features

Sign in, the ten screens of the sidebar, the screen kept across a reload, the chosen venue kept across a reload for each of two accounts (tablet and phone), the dark theme, English, the banner and the screen of a server that does not answer, the page for an unknown address, the menu of a phone, sign out.

## How to get to it (user POV)

The staff app's address. The sidebar on a tablet, "Abrir menú" on a phone, the account button at the top to sign out.

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/navigation.mjs`. It taps each screen and waits for its heading. The server that does not answer is the browser refusing the requests to the API.

## Gotchas

- A new screen in the sidebar goes in the journey's `SCREENS` list.
