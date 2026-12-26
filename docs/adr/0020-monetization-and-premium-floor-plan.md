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
3. **A premium visual pack is optional and comes later.** The "Ambiente" look and themed furniture packs could be sold as a separate proprietary package loaded by the cloud, and installable on self-hosted setups with a licence key. It is not started until step 2 exists. If it happens, the open core exposes a small extension point (a floor "skin" registry) and does not contain the paid assets. Themed furniture is now decided as paid (see [Amendment](#amendment-2026-12-26-a-free-3d-tenue-look)).
4. **The look is chosen per user, stored in the browser.** It is not a venue setting and not part of the API contract, so it needs no migration and no change to `openapi.yaml`. In practice it is per browser (see [Amendment](#amendment-2026-12-26-a-free-3d-tenue-look)).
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

It adds to decision 1 and changes decisions 3 and 4 as said below. It is not built yet.

### Decided by the owner on 2026-12-24

1. **It is free.** It lives in this repository, under the licence of the staff app ([ADR-0053](0053-licences-by-component.md)), with no paid gate. The hosted demo shows it.
2. **Themed furniture is paid, later.** It goes in the separate pack of decision 3, which said only that it could be sold. When, and at what price, is not decided.
3. **The states and the actions are those of today.** The states are free, occupied, next booking (see the open question) and allergy, never told apart by color alone. The actions are to open the booking's card, seat a walk-in, and move a booking by dragging it or with "Move to…".
4. **Decoration is faded and never blocks a tap on a table.** The user can turn the view in steps of 90 degrees, which does not move the tables or change the saved plan.
5. **On a phone, the whole room is always drawn in "Plano".** A single zone can be drawn in "3D tenue".
6. **It works with the keyboard, in light and dark, and with reduced motion.**
7. **It is drawn with SVG and our own drawings**, with no 3D library and no new dependency. The API, the contract, the migrations and the server do not change.
8. **Left out:** the editor in Settings, the Service screen, measurements in metres and a furniture catalogue. "Ambiente" does not change, and the hosted demo still does not offer it.

### Proposed by the author

The owner accepts these by merging this amendment.

- **Phone.** It means a window narrower than 640 px, a limit the staff app already uses, so a phone held sideways usually does not count. In such a narrow window, "3D tenue" is drawn only once a zone is picked. A venue with one zone or none has no zone picker, so it sees "Plano". The choice is not lost: the switch still marks "3D tenue", and a short text says why "Plano" is drawn.
- **Room elements.** All those of today, such as the sofa and the rug, are drawn in "3D tenue" too, faded, and stay free. "Themed" means only what comes later in the separate pack.
- **Access.** It does at least what "Plano" does today: Enter or Space works on the table in focus, the focus is visible, and a screen reader hears the table's name and state. A diet with no allergy keeps its own mark. Nothing covers a table's text or marks, not even another table.
- **Turning.** The angle is kept when the zone changes, and is not stored between visits.
- **Other screens.** The editor in Settings and the Service screen draw "Plano" for someone who chose "3D tenue".
- **Per browser.** The look is stored in the browser, as today, so people who share a tablet share it. Decision 4 said "per user".

### Open question for the owner

Does the Floor plan screen draw the next booking? Today only the Service screen does. The proposal is yes, in every look, so that changing the look never changes the information. "Ambiente" would show it too, with its drawing unchanged. A free table would show the time of its next booking in place of its seats, with the dashed border of the Service screen if it is due within 60 minutes of the time on screen. Until the owner answers, no look draws it there.

### Why

- "3D tenue" shows what staff need to run a service, so by the rule of this record it is free. Selling themed furniture takes nothing they need.
- A room can be wider than a phone. Shrunk to fit, its tables can lose the party size and part of the name: "Mesa 3" can read "3". A single zone usually needs less space.
