# OpenCovers MCP server

An MCP server that exposes the OpenCovers reservation API to MCP hosts such as Claude Desktop and Cursor. It is a thin wrapper over the HTTP API: each tool maps to one API operation, and the server is scoped to a single agent key.

## Run

From npm:

```bash
OPENCOVERS_API_KEY=... npx -y @opencovers/mcp
```

From a clone of the repository:

```bash
OPENCOVERS_API_KEY=... pnpm --filter @opencovers/mcp dev
```

Environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `OPENCOVERS_API_KEY` | (required) | The agent key the server authenticates with. |
| `OPENCOVERS_BASE_URL` | `http://localhost:3000` | The API base URL. |

The key determines which venues the server can see and which tools it may call. A read-only key is rejected on writes. A venue takes new bookings from a key only while its `enabled` is true, **Accepting reservations** in the staff app, which is off for a new venue. While it is off `reservation.create`, `reservation.walk_in` and `waitlist.seat` fail with `venue_not_accepting`. `venue.list` returns the venues the key may act on, and the assistant takes every `venueId` from it. A key made with `POST /v1/auth/keys` and the all-venues grant lists every venue of the instance, so on an instance shared by several restaurants never give such a key to an assistant: make a key per venue under **Settings → API keys**.

Create and revoke keys from the staff app under **Settings → API keys** (venue admins only).

## Try it against the hosted demo

You do not need to run the API. The [hosted demo](https://demo.opencovers.dev) gives you a sandbox restaurant with invented data.

1. Sign in at <https://demo.opencovers.dev>. Needs Node.js 22.9 or newer on your computer.
2. In the staff app, open **Settings → API keys** and create a key. Choose `write` to make bookings.
3. Add the server to your host with `OPENCOVERS_BASE_URL` set to `https://demo.opencovers.dev`.

In Claude Code:

```bash
claude mcp add opencovers \
  --env OPENCOVERS_API_KEY=your-key \
  --env OPENCOVERS_BASE_URL=https://demo.opencovers.dev \
  -- npx -y @opencovers/mcp
```

In Claude Desktop, use the configuration under [Configure a host](#configure-a-host) with that base URL, then restart the app.

Ask your assistant anything about the restaurant, such as "list Friday's agenda and tell me which tables are free at 21:30". It calls `venue.list` first, which returns the venues the key may act on with their ids, so you do not need to give it one. The demo key reaches only your sandbox. Versions up to 0.4.0 lack `venue.list`: with one of them, copy the venue id the staff app shows when you create the key and give it to your assistant.

Put the key only in the host's configuration, never in a chat. Use invented data: the demo is a sandbox, and it is deleted after 14 days without use. A call with its key counts as use.

The server runs on your computer (stdio). The claude.ai web chat cannot start it, and there is no remote `/mcp` endpoint yet.

## Configure a host

Claude Desktop (`claude_desktop_config.json`), using the npm package:

```json
{
  "mcpServers": {
    "opencovers": {
      "command": "npx",
      "args": ["-y", "@opencovers/mcp"],
      "env": {
        "OPENCOVERS_API_KEY": "your-key",
        "OPENCOVERS_BASE_URL": "http://localhost:3000"
      }
    }
  }
}
```

Or from a clone of the repository:

```json
{
  "mcpServers": {
    "opencovers": {
      "command": "pnpm",
      "args": ["--filter", "@opencovers/mcp", "dev"],
      "cwd": "/path/to/OpenCovers",
      "env": {
        "OPENCOVERS_API_KEY": "your-key",
        "OPENCOVERS_BASE_URL": "http://localhost:3000"
      }
    }
  }
}
```

## Tools

The server has 21 tools. See [docs/contract/mcp.md](../../docs/contract/mcp.md) for the full catalog, with the API route, hints and arguments of each.

- Reservations (13): `reservation.availability`, `reservation.availability_explain` (why a time is or is not bookable), `reservation.agenda`, `reservation.list`, `reservation.search`, `reservation.get`, `reservation.create`, `reservation.walk_in`, `reservation.modify`, `reservation.cancel`, `reservation.status`, `reservation.events` and `reservation.erasure` (admin key only).
- Waitlist (4): `waitlist.list`, `waitlist.add`, `waitlist.seat` and `waitlist.cancel`.
- Venue (4): `venue.list` (the venues the key may act on, call it first), `venue.floor` (every table and whether it is free at a moment, without guest names), `venue.getConfig` and `venue.setConfig`.

Every write that books, changes a booking or touches the waitlist takes an optional `idempotencyKey`. To retry after a timeout or an error, send the same key as the first call, and the engine returns the first result instead of writing twice. Without a key each call is a new write.

## Publishing

`pnpm --filter @opencovers/mcp build` compiles to `dist/`, and `prepack` does it automatically. The package is published to npm as `@opencovers/mcp` and listed in the official MCP registry through `server.json` (its `name` must match `mcpName` in `package.json`).

## Releasing the MCP package

Only the owner publishes, with a passkey. A release PR changes the version and `CHANGELOG.md`; it never publishes. Before publishing, from a clean checkout of `main`:

1. Run `pnpm --filter @opencovers/mcp test` and `pnpm --filter @opencovers/mcp typecheck`. The version test fails if `package.json`, both fields of `server.json` and `VERSION` in `src/index.ts` differ.
2. Run `pnpm --filter @opencovers/mcp build`, then `grep -c "X-OpenCovers-Channel" dist/client.js` and `grep -c "date must be YYYY-MM-DD" dist/index.js`. Both must be above 0.
3. Run `npm pack --dry-run` in `apps/mcp` and check that the list holds only `dist/`, `README.md`, `LICENSE` and `package.json`.
4. Run `npm view @opencovers/mcp version` to confirm the version you are about to publish is new.
5. Publish: `npm publish`. Wait until `npm view @opencovers/mcp version` shows the new version, or the registry answers 404, then run `mcp-publisher publish` from `apps/mcp`.
6. Create the GitHub release with notes copied from `CHANGELOG.md`.
