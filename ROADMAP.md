# Roadmap

> **Dates and deadlines were removed on 2026-12-22.** We work continuously to finish the objectives, in order, as soon as possible. This change marks nothing as met and drops no commitment: each keeps its state and its evidence. The floors and the consequences that a date would trigger went with the dates. [The dated version](https://github.com/David-Cabeza/OpenCovers/blob/1e4f15304f2431a95e3915e6a951d9717ba4c56e/ROADMAP.md) is still available.

## Where the project stands

OpenCovers is pre-alpha and is not ready for a real venue's bookings yet.

What exists: the booking engine and its HTTP API, a staff app, a guest booking widget, an MCP server with 21 tools on npm, signed webhooks, a production Docker Compose stack, and a hosted demo with invented data. The database, not the application, refuses a double booking. 143 of the 147 conformance cases pass and 4 are partial. The API moves a booking to another date or time, checks a move before it is sent and keeps where the booking was ([ADR-0028](docs/adr/0028-move-a-reservation.md)), and the staff app moves one from its agenda. One of the partial ones is allergies and diets (C82): built in the API and the staff app behind a switch that is off by default, not yet in the MCP tools. The hosted demo turns the switch on, for invented data only. With real guests it will be on only in OpenCovers Cloud, with a consent text the owner approved on 2026-12-09 ([ADR-0046](docs/adr/0046-allergies-on-for-real-guests.md)). No lawyer has reviewed it, and the impact assessment, the controller and processor split and the retention period are still open.

OpenCovers Cloud is the service that runs it for a venue: hosting, backups, updates and support, on the same code. It is the first paid offer ([ADR-0020](docs/adr/0020-monetization-and-premium-floor-plan.md)). Sign-up is by request, with up to three founding places and assisted sign-up.

What is missing before a real venue can use it: notices to the guest written from the law and the data protection agency's guidance, a restore rehearsed and alerts turned on in its own installation (an outside service, which each installation sets up by hand, alerts when the site is down. The scripts for an encrypted copy every hour, for the rehearsal and for their alerts exist. They are not running yet. A rehearsal with invented data is scheduled every week), and someone to call when something breaks. The demo's terms and privacy notice were written without a lawyer's review.

This page is the plan. It does not list what is done.

- Works today, preview, not built: the [status table in the README](README.md#status).
- Every rule and its test: [conformance status](docs/contract/conformance-status.md).
- What changed and when: [CHANGELOG.md](CHANGELOG.md).
- Which guest emails exist and which do not: [guest emails](docs/guest-emails.md).

## What we are aiming for

**That a restaurant runs a full service on software it can read, host and leave, and that anyone can check it works.**

Two numbers measure progress. Both are zero today.

| Measure | Today | Goal |
| --- | --- | --- |
| Third parties that pass the conformance kit on their own deployment | 0 | 3 |
| Outside people credited in [CONTRIBUTORS.md](CONTRIBUTORS.md) | 0 | 25, of them 12 with a merged pull request |

The goal for venues in service is 10, at least 3 run by someone other than the maintainer. A venue is "in service" when a real restaurant has taken all its bookings on OpenCovers for four weeks in a row, under a signed agreement, on an instance whose restore has been rehearsed. The demo does not count.

One maintainer runs the project, and AI agents write most of the code under review. Code is rarely what holds an item back. A venue, a server and people from outside are, so every item below says which.

### Three milestones with a name

- **The Double-Booking Trial** (C3). For two months anyone may try to book the same table twice on a public instance with invented data. We publish the rules, the method and the result. If someone breaks it, we publish that too, with credit, and fix it.
- **First Service** (C5; depends on a venue). The first night a restaurant works on OpenCovers alone, with no parallel book.
- **Without the Author** (C8; depends on a third party). A venue runs for a month on an instance that someone other than the maintainer installed, upgraded and restored.

### Commitments

A commitment is "met" only with a link to a pull request, a tag, a report or a command's output. It is cut or withdrawn only here, in the open, with its cause. One that cannot move stays on the board and says what it depends on.

States: not started, in progress, waiting on someone, at risk, met, cut.

| Order | # | Done when | Depends on | State | Evidence |
| --- | --- | --- | --- | --- | --- |
| 1 | C1 | **The base holds real data.** A restore rehearsed every week, a nightly storm of 10,000 random writes with no overlap, three browsers in CI, releases that roll back, a non-root image, a stable instance deployed by tag. Amended 2026-12-03: the nightly storm, the three browsers and the rollback no longer keep real data out; they are [pilot goals](#pilot-goals). The commitment and its date do not change. Note of 2026-12-22: that sentence about its date was written before dates and deadlines were removed on 2026-12-22 | agents; owner (a server) | not started | |
| 2 | C3 | **The Double-Booking Trial**: open for two months, then results and a load measurement published | C1; owner (rules) | not started | |
| 3 | C5 | **First Service.** One restaurant, four weeks alone after two in parallel, no double booking, and a public incident report | a venue | waiting on someone | |
| 4 | C4 | **Remote MCP, complete** (#370, #371, #67), with venue isolation tested over `/mcp`. A client we do not own completes a booking | agents; a third party | in progress | part 1 is merged, off by default |
| 5 | C6 | **Contract 1.0 and the conformance kit.** A versioned contract with a changelog and a written policy on breaking changes, and one command that runs the cases against any URL. Done when a third party passes it without help | agents; a third party | not started | |
| 6 | C9 | **An outside security review** with a public report. Paid if there is budget, an open peer review if not. We will say which | a third party; owner | not started | |
| 7 | C8 | **Three venues, and Without the Author.** Also a public report on OpenCovers Cloud: the real costs of running the founding venues and the price that follows. If it fails, no further restaurant is admitted until why is published | venues; a third party | not started | |
| 8 | C10 | **Ten venues, and beta** only if every beta criterion below is true at once | all of the above | not started | |
| all along | C7 | **Outside people.** 25 credited and a second regular reviewer. Always: a first answer from a person within 48 hours, measured and published | contributors; owner | not started | |
| not queued | C2 | **The legal review stops being an open question.** It is commissioned, or this page says it will not be and what stays off; then the reviewed texts are applied. Amended 2026-12-03: no professional review will be commissioned, so there are no reviewed texts to apply. Notices are written from the law and the data protection agency's guidance. Off: review requests, marketing capture, the consent question, the link in the confirmation email and, for now, reminders. Amended 2026-12-09: allergies and diets with real guests are no longer off in OpenCovers Cloud, see [ADR-0046](docs/adr/0046-allergies-on-for-real-guests.md). Amended 2026-12-27: nobody signs the processor agreement until a lawyer has seen it. The link in the confirmation email is built since 2026-12-23 ([ADR-0017](docs/adr/0017-booking-widget-and-self-service-link.md)) | owner | cut | |

The board is updated each time a commitment changes state.

## Objectives, in order

The number is the order of work. If an objective waits on someone outside the code, we go on with the next one. C2 is cut, stays on the board and is not in the queue.

### 1. C1, the base holds real data

- **A server for the stable instance.** Done when a host apart from the demo is ready to run tagged releases. Blocked on: owner.
- **The Saturday Gate, technical part** (C1). See [the gate](#the-saturday-gate). Blocked on: owner, for a server.
- **An availability target for the stable instance:** 99.5% a month, measured from outside, with a public status page. Blocked on: nothing.
- **Continuous archiving of the database.** Blocked on: nothing.

### 2. C3, the Double-Booking Trial

No tasks beyond the commitment itself. It needs C1 and the rules from the owner.

### 3. C5, First Service

- **Guest notices written from the law.** Done when each notice a guest reads follows the Spanish agency's layered table and cites its source. Blocked on: nothing.
- **The guest is informed.** Done when the widget shows who the controller is, how to reach them and their privacy notice. The widget shows them before the guest sends a booking or joins the waitlist, the contact and the link when the venue has them ([ADR-0036](docs/adr/0036-the-guest-is-told-who-the-controller-is.md)). The link in the confirmation email (ADR-0017 stage 8) is built. The consent question (stage 11) is not being built. Blocked on: nothing.
- **A trust page.** The guest data model, retention, erasure, processors, known gaps and the legal status of each text, each with a link to its test or its date. Blocked on: nothing.
- **Move a booking to another date.** Done when staff and integrators change a booking's date and time without cancelling it, and C83 to C92 pass. The API moves a booking, checks a move before it is sent and keeps its history, and C83 to C92 pass ([ADR-0028](docs/adr/0028-move-a-reservation.md)). The staff app moves a booking from its agenda, and so do the MCP tools in this repository. Left: publishing those tools on npm. Blocked on: nothing.
- **A guest screen in the staff app** (#374). Staff search guests by name, email or phone and open a record with its booking history, and an admin merges two records of one person and undoes it. Blocked on: nothing.
- **A printable service sheet and a pre-shift check.** Blocked on: nothing.
- **The pilot agreement, the rehearsal, and First Service** (C5). Blocked on: a venue.
- **A CSV importer**, built from the pilot's real file. Blocked on: a venue.
- **Reminder and reconfirmation, built and off** (#375), with consent checks and STOP handling. Not being built now (2026-12-03). Blocked on: owner.
- **Reports, first version:** covers, no-shows, cancellations, source and lead time, with CSV export. Blocked on: nothing.
- **The public waitlist.** It is built, off by default for a venue and on in new trial restaurants of the hosted demo, and the widget informs the guest next to the join button, with no required box. What is left is the table-ready notice (#376). Blocked on: nothing.
- **The pilot report,** and the first time we speak to restaurants. Blocked on: C5.
- **Native review of the five machine-assisted widget catalogs** (ca, fr, de, it, pt) and an English email catalog. A faithful translation is enough to show a language; native review improves it. Catalan consumer law is an open risk. Blocked on: native reviewers for the review.

### 4. C4, remote MCP

- **Remote MCP, part 2: grants and the consent screen** (#370). Blocked on: nothing.
- **Remote MCP, part 3** (#371, #67). Blocked on: nothing.

### 5. C6, contract 1.0 and the conformance kit

- **Contract 1.0 and the conformance kit** (C6). Blocked on: nothing for the kit; an owner decision for the last partial cases.
- **A third party passes the conformance kit without help.** Blocked on: a third party.

### 6. C9, the outside security review

- **The outside security review** (C9). Blocked on: a third party.

### 7. C8, three venues and Without the Author

- **An install and a restore done by someone else,** with their reports. Blocked on: a third party.
- **Venues two and three, and Without the Author** (C8). Blocked on: venues, a third party.
- **OpenCovers Cloud costs and price,** published whatever they say. Blocked on: owner.
- **A deposit taken with the venue's own payment account,** only if a venue in service asks for it. Blocked on: owner, a venue.

### 8. C10, ten venues and beta

- **Venues four to ten** (C10). Blocked on: venues, and on support time staying inside the maintainer's published limit.
- **Two API processes,** with a rolling deploy that drops no write. Blocked on: nothing.
- **Beta.** Tagged only when all of this is true at once: three or more venues in service, one of them run without the author; no partial conformance case; a rehearsed restore on every instance; contract 1.0 and the kit published; no double booking on record; the outside review done; the managed cloud decision written; the availability target met over the last three months. Blocked on: all of it.
- **An open report and the next roadmap,** written from the pilots' reports.

### All along. C7, outside people

- **Tasks reserved for people.** Done when the [`brigada` label](https://github.com/David-Cabeza/OpenCovers/labels/brigada) marks tasks the project's own agents do not take, and [CONTRIBUTING.md](CONTRIBUTING.md) opens with a ten-minute route. Blocked on: owner.

### Decisions with no objective of their own

- **ADR-0021 and ADR-0022 accepted or amended.** Both are still proposals. Blocked on: owner.
- **A decision record on payments.** Blocked on: owner.
- **The project name.** It is provisional. The decision is pending. Blocked on: owner.

### After C1

- **The server moves to Rust, piece by piece** ([ADR-0054](docs/adr/0054-migrate-the-server-to-rust.md)). First the API tests are converted to run against a URL. No Rust is written until C1 is met, and the TypeScript of a piece is deleted only when Rust passes its tests. Blocked on: C1.

## The Saturday Gate

No real guest data enters any instance until all of this is true at once. It is a gate, not a date. It was narrowed on 2026-12-03 to what the law asks, what security needs and the venue's export; the rest became [pilot goals](#pilot-goals).

- **Security.** An encrypted off-site backup and a weekly automated restore; adversarial race tests for the no-overlap rule and the overbooking ceiling; tagged, non-root images with a migration step of its own and a graceful shutdown; lock and statement timeouts; a readiness check that reaches the database; logs with no personal data, and an alert; a rate limit on writes made with a key; a pilot instance apart from the demo; the [checklist before the first real venue](docs/hardening.md).
- **Legal.** The guest is told who the controller is, how to reach them and where the privacy notice is ([GDPR art. 13](https://www.boe.es/buscar/doc.php?id=DOUE-L-2016-80807)); when we host a venue's data, a signed processor agreement (art. 28.3) on the European Commission's [standard clauses](https://www.boe.es/doue/2021/199/L00018-00030.pdf), seen by a lawyer before anyone signs it; a written breach procedure (art. 33); deletion that blocks the data, as [Spanish law](https://www.boe.es/buscar/act.php?id=BOE-A-2018-16673) asks (LOPDGDD art. 32), built in the engine ([ADR-0045](docs/adr/0045-erased-data-is-blocked-before-it-is-destroyed.md), C129 to C136); allergies and diets, which are health data, only noted by staff with the guest's consent ([ADR-0046](docs/adr/0046-allergies-on-for-real-guests.md)). No professional has reviewed any of this, and we say so.
- **Where the data lives.** Each restaurant has its own server. Backups leave the server encrypted and go to a different provider. No proxy or tunnel sits in front of an instance that holds guest data. The name and country of both companies are written in the [subprocessor list](docs/legal/subencargados.md) before the agreement is signed.
- **Product.** A venue can export everything it holds. The law asks a processor to return or delete the data when the service ends (art. 28.3.g); making it a feature is our choice.

A guest-facing feature ships with its notice, written from the law and the agency's guidance, with the source.

### Pilot goals

Goals for First Service. They do not close the gate: Chromium, WebKit and Firefox in CI; a nightly storm of random writes; releases that roll back without restoring a dump; a printed service sheet before each shift; an outage drill run once with the staff; the breach procedure rehearsed; no deploys from Thursday to Sunday; written support hours; moving a booking to another date from every door (the MCP tools do it in this repository and are not on npm yet).

## Blocked on someone outside the code

- **A first venue.** Independent, one room, a paper book or a spreadsheet today, willing to keep two books for two weeks. The [founding-venues page](https://opencovers.dev/hoja-de-ruta/#locales-fundadores) explains how.
- **Native reviewers** for Catalan, French, German, Italian and Portuguese.
- **Someone to install it and restore it without us,** and to tell us where the guides fail.
- **Clients and integrators** that call the stable instance, and later run the conformance kit.
- **A security reviewer.**
- **Payment and messaging accounts.** They belong to the venue, never to the project.

## Not planned

For now:

- **Feature parity with mature platforms.** They have years of craft in deposits, guest marketing, point-of-sale integrations and support at scale. We match only what a floor uses in every service.
- **Self-service sign-up for OpenCovers Cloud.** Sign-up is assisted and only for up to three founding venues. Everyone else gets importers, seed data and documentation.
- **"Payments available."** We bring a decision record and, at most, one deposit with one willing venue.
- **Guest marketing:** segments, campaigns, win-back, birthdays, surveys that route to reviews, gift cards. It conflicts with the rule of storing the minimum.
- **Shared guests across venues, private dining, ticketed events.**
- **Wallet passes, a theme registry, a PWA, plugins that run code, free-form email templates.** A venue fills its own footer and notice fields.
- **Our own AI:** voice, no-show prediction, notes. The MCP door lets someone else's agent in.
- **Redis, queues, Kubernetes, a high-availability database, an availability guarantee in a contract.**

Not at all, because an engine that each restaurant can host cannot or should not own them:

- A consumer marketplace or demand network.
- Enrichment of guest profiles from third-party consumer data.
- Pulling bookings out of other platforms with a venue's login. It breaks their terms of service.
- Hardware cashless systems and hosted telephony.
- Security certifications. They belong to whoever runs the service, not to the code.

## How to pick up work

- Start with the ten-minute route in [CONTRIBUTING.md](CONTRIBUTING.md). You do not need to read anything else first.
- Tasks reserved for people from outside carry the [`brigada` label](https://github.com/David-Cabeza/OpenCovers/labels/brigada). The project's own agents do not take them.
- There are tracks for backend and concurrency, front end and accessibility, native speakers, testing on your own phone, guides, people who have run a dining room, and AI agents with a person who answers for them. Half of them need no code.
- Comment on a task to claim it. A person answers within 48 hours.
- If you run a restaurant, the [founding-venues page](https://opencovers.dev/hoja-de-ruta/#locales-fundadores) says how to join. If you practise data protection law, write to the maintainer before anything else.
- Credit goes in [CONTRIBUTORS.md](CONTRIBUTORS.md), with the name you choose, and only if you say yes.

Older decision records refer to numbered phases. That list ended on 2026-11-23 and stays in this file's history.
