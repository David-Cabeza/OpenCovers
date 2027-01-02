# CLAUDE.md

Guidance for Claude Code (and any contributor) working in this repository.

## What this is
OpenCovers is a source-available reservation engine for restaurants: availability, bookings, tables and a signed event feed, exposed through an HTTP API and an MCP server. PostgreSQL enforces the no-double-booking rule. Status: pre-alpha. License: FSL-1.1-ALv2 for `apps/api` and `apps/web`, Apache-2.0 for the rest (`LICENSING.md`). Apache-2.0 code must not import or copy FSL code, and every text calls the project source-available (`pnpm check:publication`). The project name is provisional (brand review pending, see `docs/cmo-brief.md` §12).

## Setup and commands
Needs Node.js 22.13+ (`.nvmrc` pins 22; the jsdom of the web and site tests declares 22.22.2), pnpm (pinned by `packageManager`, enable with `corepack enable`) and Docker.

```sh
docker compose up -d     # PostgreSQL 16: `opencovers` (dev) on :5432, throwaway test server on :5433
pnpm install
pnpm db:migrate          # apply the schema to the dev database
pnpm dev                 # API :3000 · staff app :5173 · site :5174
pnpm test                # one package at a time; API integration tests use one database per worker
pnpm typecheck
pnpm build               # builds apps/web, apps/widget and apps/site (the API and MCP run from source)
```

Single package: `pnpm --filter @opencovers/api test`, `pnpm --filter @opencovers/web dev`.
Other root scripts: `db:up`, `db:down`, `db:generate` (new Drizzle migration), `check:publication`.
Environment variables are documented in `.env.example`; local development needs none.

## Architecture
pnpm workspace (`apps/*`, `packages/*`):

| Path | What | Stack |
| --- | --- | --- |
| `apps/api` | The engine and HTTP API (`/v1`, auth under `/api`) | Node, Hono, Drizzle, PostgreSQL, Better Auth |
| `apps/web` | Staff app (agenda, availability, floor plan, setup) | React, Tailwind, shadcn/ui, TanStack Query |
| `apps/widget` | Guest booking widget; the API writes its page at `/w/{bookingKey}` and serves the build | React, Tailwind, Vite |
| `apps/mcp` | MCP server, 21 tools over stdio, wraps the HTTP API | `@modelcontextprotocol/sdk` |
| `apps/site` | Public website at opencovers.dev | React, Vite, Tailwind, static build |
| `docs/` | Contract (`docs/contract`), ADRs, requirements, brand kit (`docs/brand`) | Markdown, OpenAPI |

The staff app dev server proxies `/api`, `/v1` and `/w` to the API on :3000, so the widget opens at `http://localhost:5173/w/{bookingKey}` (development only; production serves it from `WIDGET_ADDRESS`). Production runs through `compose.prod.yaml` (db + api + Caddy serving the web build); see `docs/deploy.md`.

## Design rules (do not weaken)
- One transaction decides which tables a booking takes and what limits it (overlap, overbooking ceiling, guest limits, sandbox caps), under locks. The venue's hours, party-size limits and table list are read before it opens, so a configuration change in that gap can confirm a booking the new configuration would refuse. Do not move more decisions out of the transaction.
- The database enforces no-overlap (a GiST exclusion constraint). Application code does not.
- Every write that books, modifies, cancels or changes the status of a reservation carries an idempotency key and produces a monotonic version. A new write that a retry could repeat with effect takes a key too.
- A venue's data is isolated: a request for another venue returns not found.
- Store the minimum guest data a booking needs. Erasure returns counts, keeps hashes, and seals the erased values in a blocked store that only an operator command reads, for the blocking period (ADR-0045).
- The contract and the conformance cases come before the implementation.

## Conventions
- Conventional Commits: `feat:`, `fix:`, `docs:`, `test:`, `chore:`. One flag (scoped task) per pull request, small diffs, tests with behavior changes.
- A changelog entry is a file of its own in `changes/` (`changes/README.md`), not a new line in `CHANGELOG.md`.
- A test of what the HTTP API answers goes in `apps/api/test/contract` and uses only its `kit.ts`, so it can judge any server at a URL (ADR-0054).
- After every API test, `apps/api/test/invariants.ts` checks the database for state the engine forbids and fails the test if it finds any. A test that seeds such a state on purpose (SQL writes) goes in its `EXCEPTIONS` with the reason. A test file that truncates `venues` also truncates `idempotency_keys`.
- The API tests also check the order of row locks: a transaction that locks rows out of the order in `apps/api/test/lock-order.ts` fails its test, even when no deadlock happens. A new lock goes into that table; an `ACCEPTED` or `UNWATCHED` entry needs a reason that says why no deadlock can close (`docs/lock-order-check.md`). CI runs the check in its own `lock-order` job; `LOCK_ORDER=off` skips it locally.
- Application code imports no test file (`scripts/test-imports.mjs`).
- A journey of the verify skill checks no less than on main unless the branch says why: `"fewer"` in `journeys.json`, or `removed.json` for a function that is gone.
- A test file of main that is removed, renamed or moved, or that leaves the `lock-order` job, says why in `scripts/removed-tests.json`, in the same branch (`scripts/test-files.mjs`).
- A change to the contract needs `docs/contract/openapi.yaml`, `docs/contract/conformance.md` and `conformance-status.md` updated together.
- Decisions that change architecture, contract or security go in `docs/adr/` (start from `TEMPLATE.md`).
- A feature that adds a screen or a setting also adds it to the demo template (`apps/api/src/demo/template.ts`), so the hosted demo shows it (ADR-0022).
- A feature that changes what the product does updates `apps/site/status.json` and then its card and clip on the site, following `apps/site/FEATURES.md`.
- `pnpm lint` (Biome, ADR-0050) keeps `useEffect`, timers and imports from `apps/api` out of `apps/web` and `apps/widget`, except in `hooks/` and `lib/`. It also rejects import cycles in `apps/api/src` (ADR-0051): move shared code to a module both sides import. `db/schema.ts` imports nothing from `lib` or `demo` (ADR-0052): put the shape of a column in `db/stored-types.ts`. Do not add a `biome-ignore` to get past it; fix the code. The existing `ADR-0050 baseline` comments may only be removed.
- Hosts use the staff app on tablets: nothing may depend on mouse hover alone.
- A test that depends on the venue's current day fixes the clock; otherwise it can fail only at night.
- Before you start, read `docs/known-gaps.md` for gaps and traps that no check covers.
- TypeScript strict, ESM (`"type": "module"`). LF line endings (`.gitattributes`), 2-space indent (`.editorconfig`).
- Public docs (README, CONTRIBUTING, contract) are in English. The website copy (`apps/site`) is in Spanish, except the English page `/en/` and `llms.txt`.

## How agents work here
Trust comes from the environment, not from this file: a rule that a check can enforce belongs in a check.
- Run `pnpm typecheck`, `pnpm lint` and the tests of the package you touched before you say a change is done. A Claude Code hook (`.claude/settings.json`) already lints each edit in `apps/web` and `apps/widget`.
- Copy the patterns of the code you read, so copy only good ones: do not imitate a file that carries an `ADR-0050 baseline` comment.
- Do not write comments that restate the code. Write one only for a reason the code cannot show.
- If you fix the same kind of mistake twice, or the owner corrects you, propose a lint rule, a test or a redesign in the same pull request. Do not only add a line here.
- Put evidence in the pull request: the commands you ran and their output, not a summary of the diff.
- Several agents can work at once, so each session works in its own worktree and branch, never on `main`: `git worktree add ../opencovers-<task> -b <branch> origin/main`, then `pnpm install` there.
- Each worktree gets its own test databases by default. Two runs in the same checkout, or with the same `TEST_DATABASE_URL`, wipe each other's data.
- `pnpm test` waits while another copy of the repository on the machine runs it (`CONTRIBUTING.md`). Let it wait; `OPENCOVERS_TEST_TURN=off` is for a person who decides to load the machine twice.
- Do not touch files or branches that are not yours; tell the owner.
- Never merge or enable auto-merge: the owner merges. The one exception is off until the owner turns it on, and the owner turns it off before the first real restaurant: the agent in charge of merging merges a pull request with every check green and a "yes" on that exact commit from two different agents that did not write it, one that tested it and one that tried to break it. No folder gets by with one. A pull request that touches a file of `.github/CODEOWNERS`, or that carries code written outside the project, always waits for the owner. A change to allergies, erasure, access, double bookings or venue isolation waits only if it does one of those two things. The rule and whether it is on: `docs/collaboration-security.md`, "Who merges".
- No release ships without the owner. Before each one, every sensitive change merged since the previous one is reviewed again, in full.

## External services
- GitHub: source of truth, CI (`.github/workflows/ci.yml`: typecheck + tests against the runner's PostgreSQL 16, `scripts/ci-postgres.sh`) and the site deploy.
- GitHub Pages serves `apps/site` at opencovers.dev (`.github/workflows/publish-site.yml`). A push to `main` builds the site and lists the texts that would change; publishing is a separate run on one commit, started from the owner's account, that waits for the owner's approval (ADR-0061, `docs/deploy.md#public-site`). Agents never approve it. `apps/site/public/CNAME` must stay `opencovers.dev`. The privacy page and the terms carry `{{LEGAL_NAME}}`, `{{LEGAL_TAX_ID}}` and `{{LEGAL_ADDRESS}}` tokens that the deploy fills from the secrets of the `site-legal` environment (`docs/deploy.md#legal-details`); never write the real values in the repository.
- Resend sends confirmation emails (optional; off until `RESEND_API_KEY` is set).

## Do not touch / be careful
- Never commit `.env*` (only `*.example`), keys, tokens or guest data.
- `apps/api/migrations/` is generated by Drizzle (`pnpm db:generate`). Do not hand-edit applied migrations.
- `docs/contract/` is the source of truth; change it deliberately, not as a side effect.
- `apps/site/public/CNAME` and `.github/workflows/publish-site.yml` control the live site.
- `pnpm test` wipes its test databases. Never point `TEST_DATABASE_URL` at data you care about.
- Local-only, git-ignored tooling lives in `.opencode/`, `opencode.json`, `.audit/` and `.taste-skill/`. Do not commit them.

## Brand assets
`node docs/brand/build.mjs` regenerates the logo, favicons and social images in `docs/brand/` (needs Chrome or Chromium; set `CHROME=` if it is not found). Edit the script, not the generated files.
