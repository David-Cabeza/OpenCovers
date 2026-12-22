# ADR-0054: Migrate the server to Rust, piece by piece

- Status: Accepted. Work starts after commitment C1
- Date: 2026-12-22
- Deciders: David Cabeza

## Context

The server (`apps/api`) is TypeScript. We will rewrite it in Rust without losing the behavior its tests hold today.

The tests cannot run against another implementation yet. On 2026-12-22, 197 of the 198 test files in `apps/api/test` imported `src/` directly, and 44 used mocks, spies or fake timers.

## Decision

1. Commitment C1 of the [roadmap](../../ROADMAP.md) comes first. No Rust is written until C1 is met.
2. The first step is to convert the tests so they run against a URL, so the same tests judge TypeScript and Rust.
3. We migrate the server one piece at a time.
4. We delete the TypeScript of a piece only when Rust passes the tests of that piece. Until then it stays.

## Consequences

- A test that reaches into TypeScript internals has to be rewritten, or given an equivalent, before it can judge Rust.
- Two implementations share one database for a while. They must agree on lock order, idempotency and event versions. The lock-order check watches only TypeScript today.
- Authentication and OAuth rest on Better Auth. Replacing it is likely the hardest piece.
- A change to the contract may have to be made twice while a piece exists in both languages.

## Open

- How the server is split into pieces, and their order.
- How a test sets up state and controls time through a URL.

## Alternatives considered

- **Rewrite the whole server and switch at once.** Nothing is checked until the end.
- **Start now, alongside C1.** One maintainer cannot give both the attention they need.
