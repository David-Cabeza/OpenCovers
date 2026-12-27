# Settings: API keys and the setup for Claude

## Sub-features

"Nueva clave", the key shown once, the setup to copy for Claude Desktop and Claude Code, the list, "Revocar".

## How to get to it (user POV)

Sidebar "Ajustes", section "Desarrolladores". Only an admin sees the keys.

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/developers.mjs`. It signs up an admin with a new restaurant (`scripts/own-venue.mjs`), so the seeded one stays as the other journeys need it. It copies the key and the setup, calls the API with that key, for this restaurant and for the one of someone else, keeps it when asked, revokes it and calls again. Then it makes a key to read, which the server must not let write.

## Gotchas

- "Copy" writes to a variable of the page (`ownClipboard`), not to the clipboard of the machine.
- Not looked at: that revoking one key of two leaves the other.
- Not covered: the setup in a real Claude. `mcp.mjs` drives the same server.
