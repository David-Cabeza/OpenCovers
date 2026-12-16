# ADR-0051: No import cycles in the API

- Status: Accepted
- Date: 2026-12-16
- Deciders: David Cabeza (owner)

## Context

ADR-0050 left layering rules inside `apps/api/src` for later, because they needed the import graph first. On 2026-12-16 the graph of `apps/api/src` was 90 files and 390 imports, of which 42 import only types. `apps/api/src/lib` holds 64 files in one flat folder, and 161 runtime imports go from one of them to another.

Three tools read the same graph: a script of ours, `dependency-cruiser` and Biome's `noImportCycles`. They agree on the runtime cycles: one group of six files, `dietary`, `guest-email`, `online-booking`, `public-booking`, `reservation-trace` and `reservations`, which `dependency-cruiser` reports as two simple cycles. Counting type-only imports as well, the same group grows to 20 files and 49 violations, because `db/schema.ts` imports ten types from `lib`. Type-only imports are erased at build time and cause no load-order problem, so this record leaves them out.

Both runtime cycles came from three small pieces of code in the wrong module: the constant `PUBLIC_KEY_PREFIX`, the function `storedKey` and the function `publicAddress`, each living in `public-booking.ts` and used by modules that `public-booking.ts` itself imports.

## Decision

1. Biome's `suspicious/noImportCycles` is an error for `apps/api/src`, run by `pnpm lint` and in CI. No baseline: the count is zero.
2. `PUBLIC_KEY_PREFIX` and `storedKey` move to `lib/idempotency.ts`, which owns the keys. `publicAddress` moves to `lib/contact.ts` and takes only the four venue fields it reads, so that module needs no database types.
3. A new cycle is fixed by moving the shared code to a module both sides import, as the rule's message says. It is not fixed with a `biome-ignore`.

## Consequences

Easier: a change that makes two modules depend on each other fails CI, with the file and line. Cycles are the usual route by which a large module grows even larger, so this slows the growth of `lib/reservations.ts` (2,529 lines, imports 20 other `lib` modules) without a rewrite.

Harder: some shared code needs a small module of its own.

Not in this record, and still open: `db/schema.ts` and `db/client.ts` import from `lib` and `demo` (ten type-only and two runtime imports); 25 runtime imports go from `lib` to `demo` (`demo/limits`, `demo/settings` and others), so the core depends on the hosted-demo code; and the flat `lib` folder has no layers. Each is a separate change.

## Alternatives considered

- **`dependency-cruiser`.** Handles cycles and layer rules in one tool. Rejected for now: it is a second tool and a second configuration for a result Biome already gives. We revisit it if Biome's import-restriction rules cannot express the layers.
- **Move the types out of `db/schema.ts` first.** Worth doing, but it does not cause a load-order problem, so it is a separate change with its own record.
- **Only document the rule in `CLAUDE.md`.** Text an agent can ignore; the check costs one second in CI.
