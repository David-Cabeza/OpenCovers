---
name: verify-opencovers
description: Drive the real OpenCovers app (staff app on a tablet, guest booking widget on a phone) with touch events, and its MCP server against the real API, and keep screenshots as proof. Use after changing apps/web, apps/widget, apps/mcp or an API behaviour they show, before saying the change works, and in a pull request that needs evidence.
---

# Verify OpenCovers

Surfaces: the staff app (`apps/web`, the primary one, tablet first), the guest widget (`apps/widget`) and the MCP server (`apps/mcp`, [features/mcp.md](features/mcp.md)). The API and public site are not covered here; the API has its own tests (`pnpm --filter @opencovers/api test`).

Needs, on macOS or Linux: Node from `.nvmrc`, `pnpm install` done in this worktree, Docker with the `opencovers-db-1` container created (`docker compose up -d` in the main checkout), and Google Chrome (or set `CHROME=` to another Chromium). Paths below are from the repository root.

## Run everything

```sh
.claude/skills/verify-opencovers/scripts/verify.sh run
```

Starts an instance, runs every journey, and takes the instance down, also when a journey fails or you stop it with Ctrl-C. Exit 0 means every journey passed. CI runs this on Linux (`.github/workflows/verify-screens.yml`).

## Launch

To keep an instance up while you work:

```sh
.claude/skills/verify-opencovers/scripts/verify.sh up
```

It creates the database `opencovers_verify_<worktree>_<hash>`, migrates it, builds the widget, starts the API and the staff app, and seeds the demo restaurant with one all-day service. It takes under a minute and is ready when it prints the two addresses. It takes the first free ports from :3100 and :5183, so two worktrees can verify at once. `API_PORT=` and `WEB_PORT=` pick them, and then a taken port is an error. It never uses :3000, :5173 or the `opencovers` dev database, so it can run beside another session's `pnpm dev`. A launch that fails or is interrupted leaves no process, port or database, however many times you press Ctrl-C. A kill -9 cannot clean up: the next `up` or `run` in the same worktree removes what it left, and so does `down`.

One `up` or `run` at a time in a worktree: a second one says in one line that another is running and touches nothing. `down` first stops an `up` or `run` that is still working, waits for it to end, and then removes what is left, so it can be run at any moment. The commands find each other in the process table, by the path of `verify.mjs`: run them through `verify.sh`. With the database server stopped and Docker not answering, it says that Docker does not answer.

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

Stops only what this worktree started, drops its database and removes its logs. Evidence in `.audit/verify/` stays. The database container stays as it is: verify never stops or removes one. If it is there and stopped, verify starts it, says so in one line and leaves it running.

With no database server, `down` stops the processes and says which database is left. With a server that does not answer, for example with no free connection, it stops the processes and then fails. In both cases run `down` again once the server is back.

After a change to `verify.sh` or its scripts, run `node .claude/skills/verify-opencovers/scripts/lifecycle.mjs [other-checkout]`. It proves that a taken port, a failure, a Ctrl-C, a kill -9 and two folders at once leave nothing behind, that of two `up` in one folder only one goes on and, where there is a Docker daemon, that verify never stops a database container.

## Gotchas

- Sign in with a tap. A mouse click leaves the pointer over the next screen and hover marks a table, which looks like a bug.
- Do not run `docker compose up` from a worktree: it recreates the shared database container with that worktree's paths. `verify.sh` uses `docker start`. `VERIFY_DB_PORT=` and `VERIFY_DB_CONTAINER=` point it at another server.
- The service screen depends on the time of day. Late at night every booking of the night is settled but one, so the all-day seed adds a booking of 2 at 09:00 that nobody closes, tonight and tomorrow night. It is the first row of the list at any hour, also when the day changes after the seed. "Late" and "due soon" counts change, and the all-day service itself is open only from 09:00 to 23:45.
