---
name: verify-opencovers
description: Drive the real OpenCovers app (staff app on a tablet, guest booking widget on a phone) with touch events, and its MCP server against the real API, and keep screenshots as proof. Use after changing apps/web, apps/widget, apps/mcp or an API behaviour they show, before saying the change works, and in a pull request that needs evidence.
---

# Verify OpenCovers

Surfaces: the staff app (`apps/web`, the primary one, tablet first), the guest widget (`apps/widget`) and the MCP server (`apps/mcp`, [features/mcp.md](features/mcp.md)). The API and public site are not covered here; the API has its own tests (`pnpm --filter @opencovers/api test`).

Needs: Node from `.nvmrc`, `pnpm install` done in this worktree, Docker with the `opencovers-db-1` container created (`docker compose up -d` in the main checkout), and Chrome at `/usr/bin/google-chrome` (or set `CHROME=`). Paths below are from the repository root.

## Launch

```sh
.claude/skills/verify-opencovers/scripts/verify.sh up
```

It creates the database `opencovers_verify_<worktree>`, migrates it, builds the widget, starts the API (:3100) and the staff app (:5183), and seeds the demo restaurant with one all-day service. It takes under a minute and is ready when it prints the two addresses. If a port is taken: `API_PORT=3200 WEB_PORT=5283 .../verify.sh up`. It never uses :3000, :5173 or the `opencovers` dev database, so it can run beside another session's `pnpm dev`.

Sign in: `demo@opencovers.test` / `demo-password-123` (local values, public in the source). Every guest is invented.

## Doctor

```sh
.claude/skills/verify-opencovers/scripts/verify.sh doctor
```

Read-only. Run it first when anything looks wrong. All lines must say `ok`, and `head` must be the commit you mean to prove. The API does not reload on change: run `down` and `up` after editing `apps/api`. The staff app reloads; the widget is served from its build, so rebuild it (`pnpm --filter @opencovers/widget build`) after editing `apps/widget`.

## Drive

Journeys are in `scripts/journeys/`, one per feature. See [features/README.md](features/README.md).

```sh
node .claude/skills/verify-opencovers/scripts/journeys/service.mjs
```

For a new journey, copy one and use `scripts/harness.mjs`: `run(name, body, options)` signs in, gives `page`, `step(name, fn)`, `log`, `finger(from, to, { hold })` (real touch events) and `center(locator)`. The default is a 1180x820 touch tablet; pass `viewport`, `touch: false` or `signIn: false` to change it. Select by visible Spanish text, role and label, or by `data-object="table:<id>"` and `data-drag-reservation`, never by screen coordinates.

## Evidence

Each run writes `.audit/verify/<time>-<journey>/` (git-ignored): a numbered screenshot per step, `steps.log`, and `error.txt` if it failed. Open the screenshots; a PASS line alone does not show that the screen looks right.

- Do what a user does (tap, type, drag). Do not call a write route to set up the state you are proving.
- Read the result back from the server (reload, or a GET), not from the toast.
- A change to what a screen shows needs the screenshot of that state in the pull request or the reply.
- If a journey fails, find out whether the app or the script is wrong before changing either. Never weaken a journey to make it pass.

## Cleanup

```sh
.claude/skills/verify-opencovers/scripts/verify.sh down
```

Stops only the two processes this worktree started, drops its database and removes its logs. Evidence in `.audit/verify/` stays. It does not stop the database container.

## Gotchas

- Sign in with a tap. A mouse click leaves the pointer over the next screen and hover marks a table, which looks like a bug.
- Do not run `docker compose up` from a worktree: it recreates the shared database container with that worktree's paths. `verify.sh` uses `docker start`.
- The service screen depends on the time of day. The all-day seed has bookings at any hour, but "late" and "due soon" counts change.
