# ADR-0020: Monetization and the premium floor plan

- Status: Accepted. The licence of the engine and the staff app is superseded by [ADR-0062](0062-the-engine-and-the-staff-app-under-the-fsl.md). Amended on 2026-12-26 (a free "3D tenue" look, see [Amendment](#amendment-2026-12-26-a-free-3d-tenue-look))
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
4. **The look is chosen per user, stored in the browser.** It is not a venue setting and not part of the API contract, so it needs no migration and no change to `openapi.yaml`. It is now per browser (see [Amendment](#amendment-2026-12-26-a-free-3d-tenue-look)).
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

The staff app gets a third look for the floor plan, "3D tenue", next to "Plano" and "Ambiente". It shows what staff need to run a service, so by the rule of this record it is free. It changes decisions 3 and 4 as said below. It is not built yet.

### Decided by the owner on 2026-12-24

- **It is free for everyone.** It lives in this repository, under the licence of the staff app, and the hosted demo shows it. "Plano" stays the default.
- **Themed furniture is paid, later,** in the separate pack of decision 3.
- **On a phone, the whole room is always drawn in "Plano".** A single zone can be drawn in "3D tenue".
- **It shows and does what "Plano" does today.** The states are free, occupied, next booking and allergy, never told apart by color alone. The actions are to open the booking's card, seat a walk-in, and move a booking by dragging it or with "Move to…".
- **Decoration is faded** and never blocks a tap on a table. The room turns in steps of 90 degrees. The view works with the keyboard.
- **The server, the API, the contract and the migrations do not change.**
- **Left out:** the editor in Settings, the Service screen, measurements in metres and a furniture catalogue.

### Decided by the owner on 2026-12-26

- **The look is stored in each browser.** Decision 4 said "per user".
- **The next booking is drawn on the floor plan, in every look.** A free table with a later booking shows its time and its seats, for example "21:00 · 4", because staff need both to seat a walk-in.
- **"Show all" on a phone held upright** shows only the name and the border of each table. The allergy and diet marks stay as in "Plano" today.
- **The rule for the phone is for one held upright.** Held sideways, it can draw the whole room in "3D tenue".
- **It is drawn with [Three.js](https://threejs.org).** This replaces the choice of 2026-12-24, which was SVG with no new dependency. The conditions are:
  - `three` is the only new dependency allowed.
  - It is loaded only when "3D tenue" is opened. Without WebGL, the current "Plano" stays.
  - The furniture is our own and is generated by code, with no external 3D files.
  - The labels are HTML and work with the keyboard.
  - The view is redrawn only when something changes, not all the time.
  - It goes behind C1, ["The base holds real data"](../../ROADMAP.md#1-c1-the-base-holds-real-data), a commitment of the roadmap.
- **The view does not wait for C5, ["First Service"](../../ROADMAP.md#3-c5-first-service), but it gives up its place.** It can go ahead before C5 is met. If any work for C5 needs the place that the view takes, the view stops until C5 has it.

### Left to the pull request of the view

The details are decided there, with the screen in front: the shapes of the borders, where the time and the seats go, loading, turning, dragging, slow WebGL and types. No solution may break these principles:

1. The time and the seats of a free table with a later booking are always seen, also when tables are joined. The only exception is when the person taps "Show all" on a phone held upright. A small room that opens already shrunk is not that exception.
2. The next booking of a table is the first one, still booked or seated, that starts at the time being looked at on the floor plan or later, on that same night, as the agenda counts nights. When that time is now, one of that night that is still booked and should already have arrived counts too and does not hide the first. When looking ahead to another time, the bookings before that time do not count.
3. In "3D tenue" and in "Show all", color alone never tells a state. The usual "Plano" is not redesigned for this.
4. Nothing that this work adds covers the name, the seats, the party size, the guest or the allergy or diet mark of any table, or takes from any table the place where it is tapped.
5. If it is not known whether a table has a later booking, the plan says so. The table is not drawn as if it had none.
6. Everything that can be done in "Plano" can be done in "3D tenue", with a finger, with the keyboard and with a screen reader.
7. Going back to "Plano" is always one tap, and the app never changes anyone's look in the middle of an action.

### When it is accepted

The owner tries it before merging the pull request of the view, with a room of 20 tables, on a phone held upright, on a phone held sideways and on a tablet.

### Why Three.js and not SVG

Checked on 2026-12-26.

- **What it gives.** The view turns and has volume. SVG [paints in document order](https://www.w3.org/TR/SVG2/render.html#RenderingOrder), so our code would have to work out the order, the faces and the shadows at each angle. The Three.js [renderer](https://threejs.org/docs/pages/WebGLRenderer.html) does that for solid objects. See-through ones are still [sorted one by one](https://threejs.org/manual/pages/transparency.html).
- **What SVG does better.** It needs no library, each shape gets its own taps, and the shapes are in the page. [A canvas is not exposed](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/canvas#accessibility) to a screen reader, so the HTML over it has to do that work and stay in step with it.
- **What it costs.** About 143 kB compressed, only for those who open the view. The staff app is 326 kB today. The [pull request of this amendment](https://github.com/David-Cabeza/OpenCovers/pull/843) says how to repeat the measure. [`three` 0.188.0](https://registry.npmjs.org/three/0.188.0) has the MIT licence and no dependencies, but it had six minor versions in 2026, and [some change how things look](https://github.com/mrdoob/three.js/wiki/Migration-Guide).
- **Not known yet.** How fast it is on an old tablet. The owner's test has to answer it.
