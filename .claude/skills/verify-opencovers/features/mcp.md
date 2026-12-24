# MCP server

## Sub-features

`venue.list`, `reservation.availability`, `reservation.create`, `reservation.get`, `reservation.modify` (party size, and a move to another time with its `version`) and `reservation.cancel`, a retry with the same `idempotencyKey`, and the refusal of a read key.

## How to get to it (user POV)

An MCP host, such as Claude Desktop, starts the server with an API key and calls its tools. Staff see the result in the sidebar "Agenda".

## Driving it

`node .claude/skills/verify-opencovers/scripts/journeys/mcp.mjs`. No AI model takes part. The script is the host: it starts `apps/mcp/src` over stdio against the instance's API, with the read and write keys of the seed. It reads each write back with the staff session, then shows the booking in the agenda on a tablet.

## Gotchas

- Set `OPENCOVERS_BASE_URL` in every host you write here. The default is `:3000`, which can be another session's API.
- The agenda screenshots are the screen proof. `steps.log` has each tool call and its refusal text, without keys.
- Not covered: the other 15 tools (waitlist, venue configuration, floor, agenda, search, list, walk-in, status, events, explain, erasure), the built `dist/` and the package on npm.
