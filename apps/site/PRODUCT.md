# Product

<!-- impeccable:product-schema 1 -->

Scope: the public website `apps/site` (opencovers.dev). The product it describes is OpenCovers, a source-available reservation engine for restaurants.

## Platform

web

## Users

The home speaks to a restaurant first and leaves the code to the end (confirmed 2026-12-10). The developer or integrator who evaluates the engine (API, contract, MCP server, code, conformance) is still who the site must convince, and finds that block at the end of the home.

OpenCovers Cloud has its own block on the home and its page, `/restaurantes/` (up to three founding venues). Later audiences: contributors (`/brigada/`), and agents and crawlers (`llms.txt`, `/en/`).

## Product Purpose

OpenCovers is a source-available reservation engine: availability, bookings, tables and a signed event feed, exposed through an HTTP API and an MCP server (21 tools). PostgreSQL enforces no double booking. The goal: a restaurant runs a full service on software it can read, host and leave, and anyone can check that it works.

The site's job in the coming months (confirmed 2026-12-09): get visitors to open the hosted demo and get developers to try the MCP server (`npx -y @opencovers/mcp`). Success is measured in demo opens, installs of `@opencovers/mcp` and GitHub stars. Founding venues and contributors matter, but they are second.

## Positioning

A reservation engine whose claims anyone can check: code anyone can read, a public contract (141 of the 145 conformance cases pass and 4 are partial, with the reasons), a database constraint rather than application code deciding no-overlap, and an agent interface (MCP) as a first-class door. A closed competitor cannot truthfully copy "read it, host it, leave it, and verify it".

## Operating Context

Static site (Vite, React, Tailwind), prerendered, served by GitHub Pages. A push to `main` only builds it; the owner publishes one commit at a time ([how](../../docs/deploy.md#public-site)). Spanish copy, except `/en/` and `llms.txt`. Status data lives in `apps/site/status.json` and feeds the roadmap, `/en/` and `llms.txt`; `pnpm check:status` and `pnpm check:docs` keep them true. Legal pages take their identifiers from build secrets and never from the repository.

## Capabilities and Constraints

- The site states status honestly and visibly, always (confirmed 2026-12-09), on the state page, the restaurants page, the roadmap and `/en/`, not on the home (2026-12-26): what works today, what is in testing, what is not built. The roadmap carries no target dates or deadlines: objectives in order, each with its done criterion (2026-12-22). The status is pre-alfa and not ready for real bookings, and those pages say so. The site does not say that no restaurant uses OpenCovers, nor how many do (2026-12-26), and never implies that one does.
- Nothing may be claimed that the repository does not show. Counts come from sources (`check:docs`).
- No price exists; do not invent one. OpenCovers Cloud is not open to everyone.
- The site says that the code is "a la vista", in English "source-available" ([LICENSING.md](../../LICENSING.md)). `pnpm check:publication` refuses the words used before.
- Brand name is provisional (brand review pending).
- Legal texts of the demo are unreviewed by a lawyer by decision; the site must say so where it matters.
- The demo is a sandbox with invented data; never invite real guest data.

## Brand Commitments

Keep the existing brand (user, 2026-12-09): League Spartan for display, Figtree for text, green `#0e7c5a`, the table and circle mark, the pastel fields. The brand kit in `docs/brand` governs: pastels are for campaign pieces, no shadows.

## Evidence on Hand

- Hosted demo at demo.opencovers.dev (invented data).
- `@opencovers/mcp` published on npm and in the official MCP registry.
- Public OpenAPI contract and conformance status in `docs/contract/`.
- Real product screens (staff agenda, floor plan) in `apps/site/public/media`.
- Absent, and not to be fabricated: customers, testimonials, case studies, press, prices, restaurants in service, outside contributors (the count is zero).

## Product Principles

1. Say what is true, in the open, including what is missing.
2. Show the product and the real code, not metaphors for them.
3. A developer finds the next command or the demo link without scrolling past decoration.
4. Every claim sits next to its evidence (a test, a contract line, a link).
5. The agent interface is as visible as the human one.

## Accessibility & Inclusion

No product-specific requirement established. Treat WCAG 2.2 AA as the floor, honor `prefers-reduced-motion`, keep touch targets at 44 px.
