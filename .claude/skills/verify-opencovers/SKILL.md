---
name: verify-opencovers
description: Drive the real OpenCovers app (staff app on a tablet, guest booking widget on a phone, public site) with touch events, and its HTTP API and MCP server, and write evidence a program can check (recorrido.json). Use after changing apps/web, apps/widget, apps/site, apps/mcp or an API behaviour someone sees or uses, before saying the change works, and in a pull request that needs evidence.
---

# Verify OpenCovers

Surfaces: the staff app (`apps/web`, the primary one, tablet first), the guest widget (`apps/widget`), the public site (`apps/site`), the HTTP API and the MCP server (`apps/mcp`). The functions, which are walked and which are not, are in [features/README.md](features/README.md). The API's rules are proved by its own tests (`pnpm --filter @opencovers/api test`), not here.

Needs, on macOS or Linux: Node from `.nvmrc`, `pnpm install` done in this worktree, Docker with the `opencovers-db-1` container created (`docker compose up -d` in the main checkout), and Google Chrome (or set `CHROME=` to another Chromium). Paths below are from the repository root.

## Run everything

```sh
.claude/skills/verify-opencovers/scripts/verify.sh run
```

Starts an instance, runs every journey, and takes the instance down, also when a journey fails or you stop it with Ctrl-C. Exit 0 means every journey passed. `verify.sh run export` runs that journey alone, with all its passes. CI runs on Linux (`.github/workflows/verify-screens.yml`) the journeys that are not `"local": true` in `journeys.json` and those local ones whose file the branch changes, and of those with `ci_passes` only the passes it names. It also runs the site's walk, by name, when a change touches the site or the package files it shares with the apps, and on every push to `main`.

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

It creates the database `opencovers_verify_<folder number>`, migrates it, builds the widget, starts the API and the staff app, and seeds the demo restaurant with one service, which it opens at every hour. The folder number is the one the disk gives the worktree, so the path can be written in any way. Each worktree has its own ports, worked out from that number (16000–19999 for `up` and `run` themselves, 20000–23999 for the API, 24000–27999 for the staff app, 28000–31999 for the site's build), so two worktrees can verify at once. A taken port is an error that names it; `API_PORT=` and `WEB_PORT=` pick others. It never uses :3000, :5173 or the `opencovers` dev database, so it can run beside another session's `pnpm dev`. A launch that fails or is interrupted leaves no process, port or database, however many times you press Ctrl-C.

One `up` or `run` at a time in a worktree: the one that listens on the worktree's first port. A second one says in one line that another is running and touches nothing.

Sign in: `demo@opencovers.test` / `demo-password-123` (local values, public in the source). Every guest is invented.

## Doctor

```sh
.claude/skills/verify-opencovers/scripts/verify.sh doctor
```

Read-only. Run it first when anything looks wrong. All lines must say `ok`, and `head` must be the commit you mean to prove. The API does not reload on change: stop `up` and start it again after editing `apps/api`. The staff app reloads; the widget is served from its build, so rebuild it (`pnpm --filter @opencovers/widget build`) after editing `apps/widget`. That is for looking while you work: a walk after any edit says `limpio: false` until you commit and start `up` again.

## Drive

Journeys are in `scripts/journeys/`, one per function. See [features/README.md](features/README.md).

```sh
node .claude/skills/verify-opencovers/scripts/journeys/service.mjs
```

A journey needs the worktree's `up` or `run` to be there and ready, and fails without one.

For a new journey, copy one, name it in `journeys.json` under its function with its `min` (below), and use `scripts/harness.mjs`: `run(name, body, options)` signs in, gives `page`, `step(name, fn)`, `log`, `person()` (the page of someone else, with a session of their own; give it to a step with `{ on }`), `read(route)`, `answer(what, value)`, `finger(from, to, { hold })` and `twice(point, gap)` (real touch events, the second a double tap), `reply(button)` (answers a question that asks to confirm, which takes no touch in its first half second), `undo()` (the "Deshacer" of the last message) and `center(locator)`. The default is a 1180x820 touch tablet; pass `viewport`, `touch: false` or `signIn: false` to change it, and `builds` for a folder of built files that the journey serves itself. A journey that changes the settings of a restaurant makes one of its own with `scripts/own-venue.mjs`. Select by visible Spanish text, role and label, or by `data-object="table:<id>"` and `data-drag-reservation`, never by screen coordinates.

## A journey does not check less

`verify.sh run` is red when a walk is empty or checks less than on main (`scripts/kept.mjs`):

- **Before it starts anything**, it compares every journey with main: in CI with the first parent of the commit that is checked out (the tip of main that a pull request is merged with, or main before a merge to it), so the checkout needs `fetch-depth: 2`; elsewhere with the commit the branch left `origin/main` at. Fewer `step(` calls, fewer checks (`throw`, `need(`, `expect(`, `waitFor…`, and calls to a function of the journey that does one of those), a journey that is no longer walked, a lower `min` on a pass, or a pass that CI walked and no longer does, is red. A pass may be replaced, split or joined when the passes there are now do at least as many steps in all, in CI too, and the new ones at least as many as those that went. A function under a new name with the same journey is compared as before.
- **A computer with no main to compare with** is not red: `run` says at the start and at the end that the journeys were not compared, why, and the command that gets main, and holds each pass to its `min`. In CI it is red.
- **After each pass**, its `recorrido.json` has to say `pasa` and hold at least the steps that `min` in `journeys.json` asks of it, a number or one for each pass, whatever the exit code. More steps pass, with a note that says to raise `min`. A minimum is what the pass does at any time of day.
- **To check less on purpose**, write why in `"fewer"` on that function in `journeys.json`, in the same branch, and lower `min` if the walk now does fewer steps. For a function that is removed, whose entry goes, write why in `removed.json` beside `journeys.json`, as `{"<function>": "<why>"}`. A `fewer` that main already has allows nothing more.

CI runs this in the `screens` job (`.github/workflows/verify-screens.yml`): today its red does not stop a merge, and it will once `screens` is a required check on GitHub.

## Evidence

Each walk writes its own evidence; nobody writes any of it by hand. `verify.sh run` makes `.audit/verify/<time>-run/<function>/`, and a journey run alone `.audit/verify/<time>-<journey>/`. Both are git-ignored. A folder holds `recorrido.json`, one numbered file per step, `steps.log`, and `error.txt` if it failed.

```json
{"commit": "<40>", "limpio": true, "skill": "verify-opencovers", "funcion": "<name in mapa.json>", "empezado": "…", "acabado": "…",
 "resultado": "pasa|falla", "pasos": [{"paso": "…", "resultado": "pasa|falla", "captura": "01-….png", "sha256": "…"}], "no_probado": [], "limites": ["…"]}
```

- `commit` and `limpio` come from git. `limpio` is false with uncommitted or untracked files at `up`, at the start or at the end of the walk, or when the servers were started from another commit. It is also false when any file of the repository, or of the build that is served, was written after `up` read the commit, even if it was put back: the line that the walk prints names it. So do not edit, rebuild or change branch in this folder during a walk. Such evidence proves nothing: commit, `up` again, walk again.
- `captura` is a screenshot, or for what no screen shows a text file with what was answered. Each carries its sha256. API keys, invitations and private links are covered in every file, also when a step fails (`scripts/secrets.mjs` knows them by their shape: add one there if the product gets another). A step fails when its screenshot cannot be taken, or when the page has no styles (`scripts/step.mjs`).
- `no_probado` is what this walk was to do and did not, such as a pass that did not run. Whoever reads the evidence wants it empty. `limites` is what the walk never covers, from `limits` in `journeys.json`: only what it cannot do or what another function has, never something this walk should do.
- `resultado` is `falla` until every step passed, so a walk that is killed reads as failed. The passes of a function (tablet, phone) share one `recorrido.json`.
- The run prints a `recorrido <function>: … sha256 <hash>` line: that is the hash of `recorrido.json`.

Open the screenshots; a PASS line alone does not show that the screen looks right.

- Do what a user does (tap, type, drag). Do not call a write route to set up the state you are proving.
- Read the result back from the server (reload, or `read`), not from the toast.
- A change to what a screen shows needs the screenshot of that state in the pull request or the reply.
- If a journey fails, find out whether the app or the script is wrong before changing either. Never weaken a journey to make it pass.

## The map

`mapa.json` has `funciones` (a function and the paths that are it) and `no_se_ve` (paths nobody sees or uses). Paths take `**`, `*` and `{a,b}`; a function name takes no commas. A path in both is a function, so a test inside the folder of a screen asks for the walk of that screen. `journeys.json` gives each function either `journey` or `without` with the reason. `passes` are the arguments the journey runs with, once for each.

```sh
node .claude/skills/verify-opencovers/scripts/map.mjs                          # fails on a path the map does not know
node .claude/skills/verify-opencovers/scripts/map.mjs --changed origin/main    # the functions a branch touches
```

The first one runs before `pnpm test` (the root `pretest` script), with the tests of the evidence (`scripts/evidence.test.mjs`; the one of the styles needs Google Chrome and is skipped without it). The `checks` job of CI runs the map check too, so a pull request that forgets the map is red. The tests of the evidence run only on your machine. A path claimed by several functions is covered by walking one of them. The exception is `pnpm-lock.yaml` and the two files beside it: walk a function of each application whose libraries changed.

## In a pull request

Whoever did not write the change walks the functions it touches, on the exact commit of the pull request, and leaves this comment before the verdict:

```markdown
## Recorrido
- Commit: <40>
- Encargo: task_…
- Skill: verify-opencovers
- Funciones: a, b
- Resultado: pasa
- Evidencia: <sha256 of each recorrido.json>
- Qué se vio: <one sentence per function>
- No probado: ninguno, or what
```

The field names are Spanish because a program reads them. The repository is public: no paths of a computer, no machine names, no other projects. Keep the folders; whoever coordinates the work takes a copy.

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
