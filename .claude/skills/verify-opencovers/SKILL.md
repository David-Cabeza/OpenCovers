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

Starts an instance, runs every journey, and takes the instance down, also when a journey fails or you stop it with Ctrl-C. Exit 0 means every journey passed. `verify.sh run export` runs that journey alone. CI runs all of them on Linux (`.github/workflows/verify-screens.yml`).

## Launch

To keep an instance up while you work, give `up` a terminal of its own:

```sh
.claude/skills/verify-opencovers/scripts/verify.sh up
```

It does not return: it stays in front of the API and the staff app it started, and stops them on Ctrl-C, on SIGTERM, when `verify.sh down` asks, or when one of them dies. It is ready when it prints a line that starts with `ready.`, under a minute after you start it. An agent runs it in the background, with its output in a file, and waits for that line:

```sh
mkdir -p .audit && : > .audit/verify-up.log
.claude/skills/verify-opencovers/scripts/verify.sh up > .audit/verify-up.log 2>&1 &
until grep -q '^ready\.' .audit/verify-up.log; do kill -0 $! 2>/dev/null || break; sleep 1; done; cat .audit/verify-up.log
```

The log is inside the worktree, so no other worktree's `ready.` line can stand for yours.

It creates the database `opencovers_verify_<folder number>`, migrates it, builds the widget, starts the API and the staff app, and seeds the demo restaurant with one service, which it opens at every hour. The folder number is the one the disk gives the worktree, so the path can be written in any way. Each worktree has its own ports, worked out from that number (16000–19999 for `up` and `run` themselves, 20000–23999 for the API, 24000–27999 for the staff app), so two worktrees can verify at once. A taken port is an error that names it; `API_PORT=` and `WEB_PORT=` pick others. It never uses :3000, :5173 or the `opencovers` dev database, so it can run beside another session's `pnpm dev`. A launch that fails or is interrupted leaves no process, port or database, however many times you press Ctrl-C.

One `up` or `run` at a time in a worktree: the one that listens on the worktree's first port. A second one says in one line that another is running and touches nothing.

Sign in: `demo@opencovers.test` / `demo-password-123` (local values, public in the source). Every guest is invented.

## Doctor

```sh
.claude/skills/verify-opencovers/scripts/verify.sh doctor
```

Read-only. Run it first when anything looks wrong. All lines must say `ok`, and `head` must be the commit you mean to prove. The API does not reload on change: stop `up` and start it again after editing `apps/api`. The staff app reloads; the widget is served from its build, so rebuild it (`pnpm --filter @opencovers/widget build`) after editing `apps/widget`.

## Drive

Journeys are in `scripts/journeys/`, one per feature. See [features/README.md](features/README.md).

```sh
node .claude/skills/verify-opencovers/scripts/journeys/service.mjs
```

A journey needs the worktree's `up` or `run` to be there and ready, and fails without one.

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

Asks the `up` or `run` of this worktree to stop, and waits for it. Only that process stops anything: what it started, then its database and logs. `down` exits 0 only when it answers that all it started is stopped. In every other case it exits 1 and says why. Evidence in `.audit/verify/` stays. The database container stays as it is: verify never stops or removes one. If it is there and stopped, verify starts it, says so in one line and leaves it running.

With no `up` or `run` to ask, also after one that ended well, `down` stops nothing and exits 1: it cannot know whether servers are running. It prints the `lsof` command that shows them.

A `kill -9` of `up` or `run` cannot clean up. `down` then says that it cannot know, and the next `up` says which port is taken. Look with the `lsof` command that they print and end those processes yourself. The next `up` drops the database that was left. An `up` killed while it migrates or seeds leaves that step running, with no port to show it.

With no database server, the processes stop and `up` prints which database is left. With a server that does not answer, for example with no free connection, they stop and both `up` and `down` exit 1. The next `up` drops the database.

After a change to `verify.sh` or its scripts, run `node .claude/skills/verify-opencovers/scripts/lifecycle.mjs [other-checkout]`. It proves that a taken port, a failure, a Ctrl-C and two folders at once leave nothing behind, that `down` never says all is stopped unless it is, that it stops nothing of another folder or of a killed `up` and, where there is a Docker daemon, that verify never stops a database container.

## Gotchas

- Sign in with a tap. A mouse click leaves the pointer over the next screen and hover marks a table, which looks like a bug.
- Do not run `docker compose up` from a worktree: it recreates the shared database container with that worktree's paths. `verify.sh` uses `docker start`. `VERIFY_DB_PORT=` and `VERIFY_DB_CONTAINER=` point it at another server.
- The service screen depends on the time of day. Late at night every booking of the night is settled but one, so the all-day seed adds a booking of 2 at 09:00 that nobody closes, tonight and tomorrow night. It is the first row of the list at any hour, also when the day changes after the seed. "Late" and "due soon" counts change. The demo's all-day service closes from 23:45 to 09:00, so `verify.sh` opens it from one day change to the next: a journey can book and seat at any hour.
