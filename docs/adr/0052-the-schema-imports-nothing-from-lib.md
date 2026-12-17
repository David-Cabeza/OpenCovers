# ADR-0052: The schema imports nothing from lib

- Status: Proposed
- Date: 2026-12-17
- Deciders: David Cabeza (owner)

## Context

`apps/api/src/db/schema.ts` is the lowest layer: every other module reads it. On 2026-12-16 it imported ten types from `lib` (`Consent`, `StoredDietary`, `PlacementChange` and seven more), so the bottom layer depended on the code above it. These were imports of types only, erased at build, so nothing failed at run time. The cost is the direction: a change to a `lib` module could reach the schema, and a tool that counts cycles with types included reported 49 violations (ADR-0051 leaves them out on purpose).

Three of the ten types are derived from a list of values that also runs at run time (`CONSENTS`, `RECONFIRMATIONS`, `BLOCKLIST_REASONS`), and `StoredDietary` and `PlacementChange` need `Origin`, `Placement` and the allergen and diet lists. Moving only the type names would not work.

## Decision

1. The closed sets and the shapes of the json columns live in `apps/api/src/db/stored-types.ts`: the three lists above, `CHANNELS`, `ALLERGENS` and `DIETS`, and the types built on them. The values and types are the same text as before, in another file.
2. Each `lib` module that defined one re-exports it from there, so no caller changed an import.
3. Biome's `noRestrictedImports` is an error for `db/schema.ts` when it imports from `lib` or `demo`, type-only imports included.

## Consequences

Easier: the dependency between schema and code runs one way, and the rule says so with the file and line. A new column shape goes in `stored-types.ts`.

Harder: `lib/consent.ts` and nine other files now end up with an import and a re-export for names defined elsewhere. A reader looking for `CONSENTS` finds it by the import.

Not in this record, and still open: `db/client.ts` imports `loggable` and `demo/settings`; the commands in `db/` (`run-migrate`, `seed-demo`, `venue-export`, `logo-remove`, `blocked-export`) import `lib` and may belong outside the data layer; 25 runtime imports go from `lib` to `demo`; the `lib` folder is flat.

## Alternatives considered

- **Move the types and keep the lists in `lib`.** Rejected: three of the types are the lists' own element types.
- **Let `lib` import the schema's types, not the reverse, by defining the shapes next to the columns in `schema.ts`.** Possible, but it makes `schema.ts` the home of domain constants such as the allergen list. A separate file keeps the schema about columns.
- **`dependency-cruiser` for the layer rule.** As in ADR-0051, Biome already gives this result without a second tool.
