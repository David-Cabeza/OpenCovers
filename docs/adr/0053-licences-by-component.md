# ADR-0053: Licences by component

- Status: Accepted. In force since `LICENSE` changed ([LICENSING.md](../../LICENSING.md)); the pending items stay Apache-2.0
- Date: 2026-12-22
- Deciders: David Cabeza

## Context

[ADR-0020](0020-monetization-and-premium-floor-plan.md) put the whole repository under Apache-2.0 and made a managed cloud the first paid offer. The project wants a second source of revenue, a commercial licence, and wants changes to the engine and the staff app offered as a service to stay open.

The repository was Apache-2.0 when this was decided.

## Decision

| Component | Licence |
| --- | --- |
| Engine and HTTP API (`apps/api`), staff app (`apps/web`) | AGPL-3.0-only |
| Booking widget (`apps/widget`), MCP server (`apps/mcp`), connectors | Apache-2.0 |
| Contract (`docs/contract`) and conformance kit | Apache-2.0 |
| Website (`apps/site`), `scripts/`, the rest of `docs/` | Pending |

1. We sell a paid commercial licence.
2. We sell OpenCovers Cloud, the managed service.
3. A contributor licence agreement (CLA) is required before we merge any more code from outside. Its drafts ([individual](../legal/cla-individual.md), [entity](../legal/cla-entity.md)) are pending legal review and not in use, so no outside code is merged yet.

This replaces, in ADR-0020, the Apache-2.0 licence of the engine and the staff app. The rest of ADR-0020 stands: no paid gates in the open code, the cloud runs the same code, and the premium visual pack stays optional and separate.

## Consequences

- Every version published under Apache-2.0 stays Apache-2.0. Anyone can fork from the last such commit. This includes commits merged between this record and the change of `LICENSE`.
- The history holds one commit from outside the project, `7cbad69`, contributed under Apache-2.0. Apache-2.0 lets us include it in AGPL and commercial distributions if its notices are kept.
- The Apache-2.0 components must not import code from the AGPL ones.
- Some companies do not accept AGPL software.
- The CLA adds a step for contributors and can slow commitment C7 of the roadmap.
- Much of the code is written by AI agents. How far copyright protects it is uncertain, which may weaken both the AGPL terms and the commercial licence. No lawyer has reviewed this.
- The change of `LICENSE` must also update the README, the website and its legal pages, `llms.txt`, the package metadata, `docs/cmo-brief.md`, the dependency rules in `docs/collaboration-security.md`, `.github/workflows/dependency-review.yml` and `CLAUDE.md`.

## Open

- The licence of the website, of `scripts/`, of `docs/` outside `docs/contract`, and of any other file the table does not name. Until decided, they stay Apache-2.0.
- The final text of the CLA. Before we accept outside contributions, the owner decides who may remove its draft mark.
- The terms and price of the commercial licence.

## Alternatives considered

- **Keep everything under Apache-2.0 (ADR-0020).** It leaves no commercial licence to sell.
