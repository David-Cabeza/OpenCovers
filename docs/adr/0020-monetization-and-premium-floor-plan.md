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

The staff app gets a third look for the floor plan, "3D tenue", free for everyone, next to "Plano", which stays the default.

It adds to decision 1 and changes decisions 3 and 4 as said below. It is not built yet.

### Decided by the owner on 2026-12-24

1. **It is free.** It lives in this repository, under the licence of the staff app, with no paid gate. The hosted demo shows it.
2. **Themed furniture is paid, later.** It goes in the separate pack of decision 3, which said only that it could be sold. When, and at what price, is not decided.
3. **States and actions.** The owner named four states: free, occupied, next booking and allergy. Color alone never tells them apart in "3D tenue", nor in "Show all" on a phone held upright. The usual "Plano" is not redrawn for this rule. The actions are those of "Plano" today: open the booking's card, seat a walk-in, and move a booking by dragging it or with "Move to…".
4. **Decoration is faded and never blocks a tap on a table.** The user can turn the view in steps of 90 degrees, which does not move the tables or change the saved plan.
5. **On a phone, the whole room is always drawn in "Plano".** A single zone can be drawn in "3D tenue".
6. **It works with the keyboard, in light and dark, and with reduced motion.**
7. **The server does not change**, nor do the API, the contract and the migrations. That day the owner also chose to draw it with SVG and no new dependency. The owner replaced that choice on 2026-12-26 with [Three.js](#changed-by-the-owner-on-2026-12-26-threejs-instead-of-svg).
8. **Left out:** the editor in Settings, the Service screen, measurements in metres and a furniture catalogue. "Ambiente" keeps its drawing, gains only the tag and the "Show all" rule (both below), and stays out of the hosted demo.

### Changed by the owner on 2026-12-26: Three.js instead of SVG

"3D tenue" is drawn with [Three.js](https://threejs.org), on these conditions:

- `three` is the only new dependency allowed.
- It is loaded only when "3D tenue" is opened. Without WebGL, the current "Plano" stays.
- The furniture is our own and is generated by code, with no external 3D files.
- The labels are HTML and work with the keyboard.
- The view is redrawn only when something changes, not all the time.
- It goes behind two commitments of the roadmap: C1, ["The base holds real data"](../../ROADMAP.md#1-c1-the-base-holds-real-data), and C5, ["First Service"](../../ROADMAP.md#3-c5-first-service). They are not the conformance cases with the same numbers. How long it waits for C5 is the [open question](#open-question-for-the-owner) below.
- The API does not change. The owner tries the pull request of the view before merging it.

### Decided by the owner on 2026-12-26

Earlier drafts had some of these as proposals of the author. The owner accepted them that day.

- **Next booking.** The Floor plan screen draws it in every look, "Ambiente" included. A free table with a later booking has a tag on its edge with the time and the seats, for example "21:00 · 4", because staff need both to seat a walk-in. Both are always seen, also when tables are joined. The only exception is "Show all" on a phone held upright, below. The table's name stays inside. If the booking is due within 60 minutes of the time on screen, the borders of the table and of its tag are dashed. A free table with no later booking shows its seats and has no tag.
- **"Show all" on a phone held upright.** With the whole room shrunk to fit, every table, free or occupied, has only its name and its border, in "Plano" and in "Ambiente". The guest, the party size, the time and the seats come back when a zone is picked or the plan is at its real size. The allergy and diet marks are always drawn.
- **Phone.** It means a window narrower than 640 px. A phone held sideways is usually wider, so it can draw the whole room in "3D tenue". A narrower window draws "3D tenue" only while one zone is picked, and the tables with no zone count as one when they can be picked. A venue whose tables are all in one zone, or all in none, sees "Plano" there, because its only zone is the whole room. The choice is not lost: the switch still marks "3D tenue", and a short text says why "Plano" is drawn. That text asks to pick a zone only when there is one to pick.
- **Room elements.** All those that "Plano" draws, such as the sofa and the rug, are drawn in "3D tenue" too, faded, and stay free. "Themed" means only what comes later in the separate pack.
- **Access.** It is never less accessible than "Plano". Enter or Space works on the table in focus, the focus is visible, and a screen reader hears the table's name and state. Nothing that the view adds, such as volume, furniture or a tag, covers a table's text or marks.
- **A fifth state.** A diet with no allergy has its own mark in "Plano", so "3D tenue" shows it too, under the same rule on color.
- **Other screens.** The editor in Settings and the Service screen draw "Plano" for someone who chose "3D tenue". The Service screen does not get the tag in this work: on a free table it still shows the time in place of the seats. Giving it the tag is a separate change, not decided here.
- **What is kept.** The angle is kept when the zone changes, and is not stored between visits. The look is stored in the browser, so people who share a tablet share it. Decision 4 said "per user".

### Proposed by the author

The owner accepts these by merging.

- **Borders.** In "3D tenue" and in "Show all" on a phone held upright, the shape of the border tells the state:

  | State | Border |
  | --- | --- |
  | Free, with no later booking | One thin line |
  | Free, booking due in more than 60 minutes | Double line |
  | Free, booking due within 60 minutes, or late | Dashed line |
  | Free, later bookings not known | Dotted line |
  | Occupied | One thick line |
  | Allergy, or a diet with no allergy | The border of its table, plus the triangle or the fork and knife of "Plano" |

  Borders keep their thickness on screen when the plan is shrunk, and the two marks can still be told apart.

- **Which booking.** The next booking is the one that the Service screen shows today: the first one of the day, by booked time, that is still to arrive. One whose time has passed counts until it is seated or closed. The 60 minutes run from the time on screen to the booked time. As in Service, a delay that the guest announced does not move them.
- **Where the tag goes.** The rule is the same in every look and at every angle. The tag is always whole, and its text keeps the size that the plan's text has on screen today, 11 px. These are the steps:

  1. It goes on the edge of its table nearest the bottom of the screen.
  2. If it would cover the name, the mark or the tag of any table, or lie on another table, it slides along that edge.
  3. If that is not enough, it tries the top edge, then the right one, then the left one, and slides along each.
  4. If no edge is clear, it goes on the nearest clear spot, with a line of at least 8 px to its table.

  The tag with the fewest clear places is placed first. A tag or its line can cover chairs and decoration. The line can also cross another table, but never a name, a mark or a tag. In the author's sketches every tag found a place, up to a block of 16 joined tables.
- **Names over chairs.** The chairs of a joined table can cover part of the next table's name in "Plano" today. Names are drawn above all chairs, in every look.
- **What a tap does.** On a free table it seats a walk-in, with or without a tag. The tag does not open or drag the next booking. The allergy mark is for the booking at the table, not for the next one.
- **While the agenda is missing.** The next booking comes from the agenda, which is a separate request. Until it loads, or if it fails, the plan says that later bookings are not known. No free table is drawn as if it had none: its tag reads "? · 4", and where there is no tag its border is dotted.
- **Without WebGL**, the person sees "Plano", with every table and action. The switch still marks "3D tenue", a short text says why "Plano" is drawn, and the stored choice is not touched. The same happens if the library cannot be downloaded, or if WebGL is lost while the view is open. The app tries "3D tenue" again when the Floor plan screen is next opened, never in the middle of a visit.
- **If WebGL is slow**, one tap on the switch goes back to "Plano". That is then the stored choice, and the app does not turn "3D tenue" on again by itself.
- **Loading.** The library is downloaded the first time that "3D tenue" has to be drawn, and "Plano" is on screen until it is ready. Someone who chose "Plano" or "Ambiente" never downloads it.
- **Access.** A screen reader cannot read what is drawn on a canvas. So each table is an HTML element over the drawing, which takes the focus, the tap and the drop. The name that a screen reader hears always has the state and, on a free table, the seats and the time of the next booking. That holds in "Show all" too, which does not draw them.
- **Size.** "3D tenue" opens like "Plano": whole if it fits, or at its real size with "Show all" and sideways scroll.
- **Turning.** Names and tags stay upright. The angle is lost on leaving the Floor plan screen. The order of the Tab key does not change with the angle. With reduced motion, the view goes to the new angle with no animation. The staff app's rule for reduced motion only covers CSS, so the view has to check the setting itself.
- **Dragging.** It has to work with a finger in "3D tenue". The Floor plan screen uses the browser's own drag and drop today, and the Service screen has one made for touch. The booking goes to the table seen under the finger, at any angle. The look never changes in the middle of a drag.
- **Names.** In English the look is "Soft 3D". The texts that say why "Plano" is drawn are written with the view, in Spanish and English.
- **Demo.** `apps/web/src/components/floor/skin-gate.ts` is changed, not deleted: the hosted demo offers "3D tenue" and still not "Ambiente".
- **Types.** `three` ships no TypeScript types. `@types/three` is another package, with six dependencies of its own, so the permission for `three` does not cover it. The view declares the types it uses, or the owner is asked first.

### Open question for the owner

Does the view wait until C5 is met, or is it enough that it takes no time from C5? C5 waits for a venue, and the [roadmap](../../ROADMAP.md#objectives-in-order) goes on with the next objective when one waits on someone outside. Until the owner answers, the view is not started.

### When it is accepted

The owner tries it before merging the pull request of the view, with a room of 20 tables in more than one zone:

- on a phone held upright, the whole room in "Plano" with "Show all", and one of its zones in "3D tenue";
- on a phone held sideways and on a tablet, the whole room in "3D tenue".

The owner picks the tablet and judges if it is smooth enough. No figure is set.

### Why Three.js and not SVG

Checked on 2026-12-26 against the sources linked here.

| | SVG | Three.js |
| --- | --- | --- |
| What is in front after a turn | Shapes are [painted in document order](https://www.w3.org/TR/SVG2/render.html#RenderingOrder), so our code has to sort them for each angle | The [renderer](https://threejs.org/docs/pages/WebGLRenderer.html) has a depth buffer, which settles it for each pixel of a solid object. See-through objects are still [sorted one by one](https://threejs.org/manual/pages/transparency.html), so faded decoration has to be checked at each angle |
| Volume and shadows | Our code works out each visible face and each shadow, for each angle | Shapes have volume, and lights cast the shadows |
| Tapping and dragging | Better: each shape gets its own events | The canvas is one element, so the HTML over it takes them |
| Labels | Text in the same drawing | HTML placed over the canvas, which has to follow each table |
| Access | Better: the shapes are in the page | [A canvas is not exposed](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/canvas#accessibility) to a screen reader, so the HTML has to do it |
| Download | No library | About 143 kB compressed, only for those who open the view |
| Without WebGL | Works | "Plano" is drawn |

SVG is better on access, on taps and on weight. Three.js is chosen because the view turns and has volume: with SVG, the order, the faces and the shadows would be our own code to write and keep right at four angles. The conditions above are there to cover what SVG does better.

**The library.** [`three` 0.188.0](https://registry.npmjs.org/three/0.188.0), published on 2026-12-21, has the MIT licence and no dependencies.

**Its weight.** The parts that a view like this would use are 579 kB minified and 143 kB with gzip, built with this repository's bundler. The [pull request of this amendment](https://github.com/David-Cabeza/OpenCovers/pull/843) lists them, to repeat the measure. All the JavaScript of the staff app is 326 kB with gzip today. The final figure depends on what the view uses.

**Old tablets.** Three.js needs WebGL 2, which [Safari has since version 15, Chrome since 56 and Firefox since 51](https://github.com/mdn/browser-compat-data/blob/main/api/WebGL2RenderingContext.json). The staff app is already built for newer ones (Safari 16.4, Chrome 111, Firefox 114). So a browser that the app is built for has WebGL 2, unless it is turned off or fails on that device. How fast the view is on an old tablet is not measured. The owner's test on a tablet has to answer it.

**What it costs.**

- A library to keep up to date. It had six minor versions in 2026, from 0.183 to 0.188, and its [migration guide](https://github.com/mrdoob/three.js/wiki/Migration-Guide) lists changes for each one. Some change how things look, so the view has to be looked at again after an update.
- Two layers to keep in step, the canvas and the HTML. The library's own [label add-on](https://threejs.org/docs/pages/CSS2DRenderer.html) says that it "only supports 100% browser and display zoom". So the labels have to be tested at other levels of both.
- Many examples redraw all the time. This view must [draw on demand](https://threejs.org/manual/pages/rendering-on-demand.html), which saves battery on a tablet.

### Why it is free, and why a phone draws one zone

- "3D tenue" shows what staff need to run a service, so by the rule of this record it is free. Selling themed furniture takes nothing they need.
- A whole room shrunk to a phone leaves little space for the text on each table. A single zone usually needs less shrinking.
