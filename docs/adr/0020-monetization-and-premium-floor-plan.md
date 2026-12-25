# ADR-0020: Monetization and the premium floor plan

- Status: Accepted. The Apache-2.0 licence of the engine and the staff app is superseded by [ADR-0053](0053-licences-by-component.md). Amended on 2026-12-26 (a free "3D tenue" look, see [Amendment](#amendment-2026-12-26-a-free-3d-tenue-look))
- Date: 2026-11-18
- Deciders: David Cabeza

## Context

OpenCovers is Apache-2.0 and pre-alpha. No document records how the project might earn money (checked `docs/cmo-brief.md`, the README and `docs/requirements.md`).

The staff app is getting a richer floor plan: new room elements (sofa, column, stairs, rug, large plant, umbrella) and a second look, "Ambiente", with floor textures, shadows and illustrated furniture, next to the current line "Plano" look. The question is whether any of that should be paid.

Constraints:

- Anything in this repository is under Apache-2.0. A paid feature that ships here can be forked or unlocked by deleting a check, and we cannot relicense what contributors have given us.
- Staff need the floor plan to run a service. Charging for what the floor needs to work would hurt the project's credibility with the self-hosting and developer audience the launch targets.
- The design rules do not change: availability, no-overlap and data isolation stay in the open core. See CLAUDE.md.
- Visual assets from third parties (stock vector sites, AI-generated images) carry licences that cannot be redistributed under Apache-2.0. Every asset we ship is drawn in this repository or comes from a CC0 or public-domain source recorded in `docs/`.

## Decision

Accepted on 2026-11-18:

1. **The engine and the functional staff app stay free.** Availability, bookings, tables, the floor plan with its basic room elements, the "Plano" look, the widget, the MCP server and the API are Apache-2.0 and have no paid gates.
2. **The first paid offer is a managed cloud**, not a feature lock. It charges for hosting, backups, updates, support and a widget on the venue's own domain. The code is the same as the self-hosted code.
3. **A premium visual pack is optional and comes later.** The "Ambiente" look and themed furniture packs could be sold as a separate proprietary package loaded by the cloud, and installable on self-hosted setups with a licence key. It is not started until step 2 exists. If it happens, the open core exposes a small extension point (a floor "skin" registry) and does not contain the paid assets.
4. **The look is chosen per user, stored in the browser.** It is not a venue setting and not part of the API contract, so it needs no migration and no change to `openapi.yaml`.
5. **Nothing paid is built into the open core now.** The "Ambiente" look stays unpublished until the skin registry exists. New room elements are free.

## Consequences

- The project keeps the trust of self-hosters, and the cloud is the revenue path that does not depend on a licence check in open code.
- Selling a premium pack means designing the skin registry as a separable module from the start, and keeping licensed assets out of the repository and its history.
- A self-hoster can build their own look, since the registry is open. That is accepted.
- The cloud needs billing, tenancy and operations work that this repository does not have yet. This ADR does not schedule it.
- Pricing, plans and the brand name are open: the name is provisional (`docs/cmo-brief.md` §12).

## Alternatives considered

- **Everything free, charge only for services and support.** Simplest and best for the community. Rejected as the only plan because it leaves the design work unfunded, but it is the fallback if the cloud never launches.
- **Paid features inside the repository (open core with licence checks).** Rejected: forkable and removable under Apache-2.0, and it invites a contributor fight over what counts as premium.
- **Relicense to a source-available licence (BSL or similar).** Rejected for now: it breaks the open-source claim the launch is built on, and it needs a contributor agreement we do not have.
- **Use stock vectors or AI-generated floor images as the premium look.** Rejected: licences forbid redistributing the files, and the images would not follow the venue's real layout.

## Amendment 2026-12-26: a free "3D tenue" look

The staff app gets a third look for the floor plan, "3D tenue", free for everyone, next to "Plano", which stays the default.

The owner decided this on 2026-12-24 and confirmed it on 2026-12-25. It adds to decisions 1, 3 and 5, whose text stays as it was decided. It is not built yet.

### What changes

1. **It is free and lives in this repository**, under the licence of the staff app ([ADR-0053](0053-licences-by-component.md)) and with no paid gate. The hosted demo shows it too.
2. **Themed furniture is not part of it.** It goes in a paid pack, later (decision 3).
3. **On a phone, the whole room is always drawn in "Plano".** A single zone can be drawn in "3D tenue".
4. **It is only for seeing and running the room.** It has the table states of today: free, occupied, next booking, allergy, and a diet with no allergy. In this look, color alone must never tell them apart. Today only the Service screen draws the next booking. It has the same actions: open the booking's card, seat a walk-in, and move a booking by dragging it or with "Move to…". Decoration never blocks a tap on a table. The user can turn the view in steps of 90 degrees, which does not move the tables or change the saved plan.
5. **It is drawn with SVG**, with no 3D library and no new dependency. The API, the contract, the migrations and the server do not change. Every drawing is our own.

### Why

- Decision 1 names only "Plano" as a free look, and decision 3 puts the richer look in a pack that could be sold. This look needed a place. It shows what staff need to run a service, so it follows the rule of this record and is free. Themed furniture is decoration, so it can be sold without taking anything away from the floor.
- A room can be wider than a phone. Shrunk to fit, its tables can lose the party size and part of the name: "Mesa 3" can read "3". A single zone is drawn around its own tables, so it usually needs less space.

### What stays the same

- "Ambiente" does not change, and the hosted demo still does not offer it (decision 5).
- The look is chosen per user and stored in the browser (decision 4).
- The managed cloud is the first paid offer, and nothing paid is built into this repository (decisions 2 and 5).
- The editor in Settings and the Service screen do not get this look. For someone who chose it, both draw "Plano".
- Measurements in metres and a furniture catalogue are not part of this.
