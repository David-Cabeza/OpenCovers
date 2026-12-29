# ADR-0050: Lint rules for the browser apps

- Status: Accepted
- Date: 2026-12-16
- Deciders: David Cabeza (owner)

## Context

The repository has no linter. CI runs the type check, the tests, the `check:*` scripts and a report of unused code. Nothing stops a change, written by a person or by an agent, from copying a pattern the project would rather not spread. An agent reads the code it works in and takes what it finds as the way things are done here, so each copy of a doubtful pattern makes the next copy more likely.

Two patterns in `apps/web` and `apps/widget` show the problem. On 2026-12-16 the code held 73 calls to `useEffect` or `useLayoutEffect` in 47 files, and 22 calls to `setTimeout`, `setInterval`, `requestAnimationFrame` or `requestIdleCallback`. An effect is easy to misuse: it can loop, show a stale value or run twice. A timer is often a quick fix over a timing problem that stays in place. Many of these calls may be right. The point is that nothing separates the right ones from the next wrong one.

A second rule is already true by habit and is not written down: the browser apps reach the API over HTTP and never import its source.

## Decision

1. Biome runs as the linter, from `pnpm lint` and in CI. Biome and not ESLint, because `typescript-eslint` does not support TypeScript 7, which the workspace uses. Only the rules below are on; Biome's recommended rules are off. This record does not add a formatter.
2. In `apps/web/src` and `apps/widget/src`, `useEffect`, `useLayoutEffect`, `setTimeout`, `setInterval`, `requestAnimationFrame` and `requestIdleCallback` are errors. Two places allow them: a `hooks/` folder and a `lib/` folder, and test files. The rules are two GritQL plugins in `tools/lint/`.
3. In the same two apps, importing from `apps/api` (`**/api/src/**`, `**/api/test/**`, `@opencovers/api`) is an error. Test files are not linted, so the widget's proof-of-work test may still import the API's verifier.
4. Every violation that existed on 2026-12-16 carries a `biome-ignore` comment with the reason "ADR-0050 baseline". These comments are the list of exceptions, and the list may only shrink. CI runs `biome lint --error-on-warnings`: a new violation is an error, and a comment that no longer suppresses anything is a warning that fails the run, so a fixed call forces its comment out.
5. A new violation is not fixed by adding a comment. It is fixed in the code, or the code moves to `hooks/` or `lib/` with a reason in the pull request.
6. Added on 2026-12-27: `alert`, `confirm` and `prompt` are errors (`suspicious/noAlert`). Reason: a double tap must not answer a question nobody has read, and the app cannot hold back an answer to the browser's own box.
7. Added on 2026-12-27: importing `DialogContent` from `ui/dialog`, or `Dialog` or `AlertDialog` from `radix-ui`, is an error. Reason: a double tap must not answer a question nobody has read, so a question goes through `ConfirmDialog`, which waits. `components/ui/`, `confirm-dialog.tsx` and the files that `biome.json` lists are exempt.
8. Two rules on the API have records of their own: no import cycles in `apps/api/src` ([ADR-0051](0051-no-import-cycles-in-the-api.md)), and `db/schema.ts` imports nothing from `lib` or `demo` ([ADR-0052](0052-the-schema-imports-nothing-from-lib.md)).
9. Added on 2026-12-28: in `apps/api/src`, an UPDATE or a DELETE that picks its rows with a limited subquery under `in` or `= any`, in SQL written by hand or through `inArray`, is an error (`tools/lint/no-limit-under-in.grit`). Reason: the mistake happened twice, and such a statement can write more rows than its limit.

## Consequences

Easier: a reviewer no longer decides, one pull request at a time, whether a new effect or timer is justified. An agent that adds one gets the message of the rule, which points at the cause to fix. The number of baseline comments is a figure that can be tracked and should go down.

Harder: about 80 comments sit in 54 files until they are reworked. Moving an effect into a hook is a small refactor each time. The two GritQL plugins are a newer Biome feature, so a Biome upgrade can change how they behave; CI would show it.

We accept that the rules do not judge whether an effect is right, only where it may live. The effects in `hooks/` and `lib/` are still the reviewer's call.

Not in this record: layering rules inside `apps/api/src/lib`, which need the import graph first, and the same rules for `apps/site`.

## Alternatives considered

- **ESLint with bulk suppressions.** One JSON file would hold the baseline instead of comments. Rejected for now because `typescript-eslint` refuses TypeScript 7. A parser that does not depend on TypeScript would work, at the cost of a less common setup.
- **Rules in `CLAUDE.md` only.** Text an agent can ignore or reinterpret, and a reviewer must remember. Rejected as the only measure; the file keeps one line pointing at the rule.
- **Fix all existing calls first.** The right end state, but a large change across 54 files with no safety net while it lands. The baseline stops the growth now and lets the cleanup go in small steps.
