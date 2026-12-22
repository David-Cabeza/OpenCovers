# Venue data export

## Sub-features

"Exportar datos", the health data warning, the JSON download.

## How to get to it (user POV)

Sidebar "Ajustes", General, card "Tus datos". Admins only.

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/export.mjs`. It confirms the warning, saves the file into the evidence folder and checks it parses and has `complete: true`.

## Gotchas

- The saved file holds the invented guests of the seed. Do not attach it to a pull request anyway.
- Not covered: the busy, limit and incomplete messages.
