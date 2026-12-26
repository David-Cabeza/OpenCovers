# ADR-0062: The engine and the staff app under the FSL

- Status: Accepted. In force from the commit that puts the FSL text in [`LICENSE`](../../LICENSE). It supersedes [ADR-0053](0053-licences-by-component.md)
- Date: 2026-12-26
- Deciders: David Cabeza

## Context

[ADR-0053](0053-licences-by-component.md) put the engine and the staff app under AGPL-3.0-only. The AGPL asks whoever offers a modified copy over a network to publish its source. It does not stop anyone from selling the same product as a hosted service.

The project wants something else. Restaurants use OpenCovers free of charge, everyone can read the code, and nobody else sells it as a product that competes with it.

## Decision

| Component | Licence |
| --- | --- |
| Engine and HTTP API (`apps/api`), staff app (`apps/web`) | [FSL-1.1-ALv2](../../LICENSE), the Functional Source License 1.1 with Apache-2.0 as its future licence |
| Booking widget (`apps/widget`), MCP server (`apps/mcp`), contract (`docs/contract`), connectors | Apache-2.0, as before |
| Website (`apps/site`), `scripts/`, the rest of `docs/` and every other file | Apache-2.0, as before |

1. We use the official text of the licence and fill in only its copyright line. We add no clause of our own. [LICENSING.md](../../LICENSING.md) records where the text comes from, and `pnpm check:publication` fails if it changes.
2. The whole program is free for every restaurant, also for one that hosts it itself. This is a commitment of the owner of the project, not a term of the licence. The FSL lists "your internal use and access" among the purposes it permits, and says nothing about restaurants or about our prices.
3. The FSL does not allow what it calls a Competing Use: making the engine or the staff app available to others in a commercial product or service that substitutes for them, that substitutes for another product or service we offer using them and that exists on the day we make that version available, or that offers the same or substantially similar functionality.
4. A use that the FSL does not allow needs the owner's written permission first. [LICENSING.md](../../LICENSING.md#other-uses) says where to ask.
5. Every version published before keeps the licence it came out with.
6. We do not call OpenCovers open source. We say that it is source-available, in Spanish "con el código a la vista": anyone can read the code, run it and change it, within the terms of its licence.
7. No code from outside is merged until a contributor licence agreement is in force. This does not change.

This also replaces what [ADR-0020](0020-monetization-and-premium-floor-plan.md) says about the licence, including its rejection of a source-available one. The rest of ADR-0020 stands: no paid gates in this repository, and the cloud runs the same code.

## What changes for whoever runs an AGPL copy

Only source code in this repository was ever under the AGPL, in the commits of `main` after `f1130db` and before this change, and in the public branches that hold any of those commits. No release and no npm package carried it, and the project publishes no image.

- That copy stays under AGPL-3.0-only. Its rights and its duties do not change, and nobody has to update.
- An update brings the FSL for `apps/api` and `apps/web`. The duty to offer the source to network users no longer applies to the new version, and the limit on competing products does.
- Someone who wants to sell a hosted service can still start from the AGPL copy, and comply with the AGPL, or from an Apache-2.0 release.

## Consequences

- The limit on competing lasts two years for each version. On the second anniversary of the day we make a version available, it can also be used under Apache-2.0. The authors of the licence count a pushed commit as making a version available, so each commit of `main` has its own date.
- That future grant is irrevocable. We can stop publishing under the FSL, but not withdraw what a published version already promises.
- The README and the website said that the engine and the apps were open source and would stay so. This decision ends that. They stay free for restaurants.
- The Open Source Initiative has not approved the FSL. Some directories, distributions, companies and contributors will not take it.
- The first release that carries the FSL is numbered 0.4.0 or later. Every text says that versions 0.3 and earlier stay under Apache-2.0, so a 0.3.x can only be cut from a commit that is still under Apache-2.0.
- The history holds one commit from outside the project, `7cbad69`, contributed under Apache-2.0. We keep its notice in [`NOTICE`](../../NOTICE).
- The Apache-2.0 components must not import FSL code or hold a copy of it. `pnpm check:publication` looks for both.
- The drafts of the contributor agreement promise that every contribution will also be offered under a licence approved by the Open Source Initiative. The FSL is not one, so the drafts have to change before they are used.
- Much of the code is written by AI agents. How far copyright protects it is uncertain, which may weaken the limit of the FSL.
- No lawyer has reviewed this decision.

## Open

- The terms of the contributor agreement.
- The licence of the conformance kit when it is published on its own ([ADR-0054](0054-migrate-the-server-to-rust.md)). Its cases are under `apps/api` today, so they follow that folder.

## Alternatives considered

- **Stay with the AGPL (ADR-0053).** It lets a competitor sell the same service if it publishes its changes, and some companies do not accept it.
- **Go back to Apache-2.0 (ADR-0020).** It puts no limit on a competitor.
- **Business Source License 1.1.** Each project writes its own usage grant and picks a date up to four years away, so every reader has to study ours. The FSL has nothing to choose except the future licence.
- **Elastic License 2.0 or PolyForm Shield.** They also limit competing services, but they never turn into Apache-2.0.
- **Server Side Public License.** It allows a competing service to anyone who publishes the whole stack that runs it. That is not the limit we want, and it is harder to comply with.
- **FSL-1.1-MIT.** The same licence with MIT at the end. We prefer Apache-2.0 because the rest of the repository has it and it includes a patent grant.

## What would undo it

- A lawyer finds that the FSL does not hold where we need it, or that what we publish cannot be licensed this way.
- Restaurants, or the people who install OpenCovers for them, stay away because of the licence.
- The limit stops being worth its cost, for example because nobody tries to sell a competing copy and contributors ask for a permissive licence.

Going back is possible for new versions at any time: the owner can publish them under Apache-2.0. Going the other way is not possible for what is already published.
