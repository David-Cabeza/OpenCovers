# Feature map

The functions of the product that someone sees or uses. [`../mapa.json`](../mapa.json) says which paths are which function, and [`../journeys.json`](../journeys.json) how each one is walked and what its walk leaves out.

## Walked

| Function | Guide | Journey | Device | In CI |
| --- | --- | --- | --- | --- |
| `navigation`: sign in and out, every screen of the sidebar, dark theme, English, a server that does not answer, the phone menu | [navigation.md](navigation.md) | `navigation.mjs` | Tablet, phone | No |
| `service-screen`: plan, zones, swipe, drag to a table, seat, no-show, undo, walk-in | [service-screen.md](service-screen.md) | `service.mjs` | Tablet | Yes |
| `new-reservation`: new reservation and walk-in when the answer is lost | [lost-answer.md](lost-answer.md) | `lost-answer.mjs` | Tablet, phone | Tablet |
| `offline-marks`: the Service screen with no network | [offline-marks.md](offline-marks.md) | `offline-marks.mjs` | Tablet and phone, Spanish and English | Tablet in Spanish |
| `agenda`: note, move, change table, history, seat, no-show, undo, cancel | [agenda.md](agenda.md) | `agenda.mjs` | Tablet | No |
| `live-agenda`: agenda and floor plan kept current by the event feed | [live-agenda.md](live-agenda.md) | `live-agenda.mjs` | Two tablets | Yes |
| `waitlist`: add, filter by day, seat, take off | [waitlist.md](waitlist.md) | `waitlist.mjs` | Tablet | No |
| `guests`: search, record, merge and undo, erasure | [guests.md](guests.md) | `guests.mjs` | Tablet, phone, keyboard | Yes |
| `removing-a-table`: removing a table or a service | [removing-a-table.md](removing-a-table.md) | `removal.mjs` | Tablet, phone at 320 px, Spanish and English | Tablet in Spanish |
| `venue-export`: venue data export | [venue-export.md](venue-export.md) | `export.mjs` | Tablet | Yes |
| `room-setup`: tables, services and the editor of the plan | [room-setup.md](room-setup.md) | `room-setup.mjs` | Tablet, phone | No |
| `venue-settings`: booking rules, guest data, policy, mail account, public profile, booking page, logo | [venue-settings.md](venue-settings.md) | `venue-settings.mjs` | Tablet | No |
| `developers`: make, copy and revoke an API key, setup for Claude | [developers.md](developers.md) | `developers.mjs` | Tablet | No |
| `team`: invite, change a role, remove, audit log | [team.md](team.md) | `team.mjs` | Two tablets | No |
| `accounts`: sign up, first restaurant, join from an invitation | [accounts.md](accounts.md) | `accounts.mjs` | Tablet | No |
| `widget-booking`: guest booking widget, and a connection cut while it sends | [guest-booking.md](guest-booking.md) | `widget.mjs` | Phone | Booking |
| `guest-link`: the guest changes and cancels from the private link | [guest-link.md](guest-link.md) | `guest-link.mjs` | Phone | No |
| `blocklist`: a blocked guest cannot book online | [blocklist.md](blocklist.md) | `blocklist.mjs` | API, seen on tablet | No |
| `http-api`: availability and the life of one booking, with a key | [http-api.md](http-api.md) | `http-api.mjs` | No screen | No |
| `mcp`: one booking and its refusals | [mcp.md](mcp.md) | `mcp.mjs` | Script, checked on tablet | Yes |
| `site`: every page of the public website | [site.md](site.md) | `site.mjs` | Desktop, phone | No |

A journey marked "No" has `"local": true` in `journeys.json`: when `CI` is set, `verify.sh run` walks it only in a branch that changes its file, and then it adds runner minutes; if not, it runs on a contributor's machine. The site's walk is the exception: the `screens` job also runs it by name, when a change touches the site or the package files it shares with the apps, and on every push to `main`. Where the column names a pass, `ci_passes` leaves out the others when `CI` is set.

## Visible and not walked

| Function | Why |
| --- | --- |
| `late-notice` | a guest running late is reported by an integration; no journey reports one and marks it seen |
| `unclosed-reservations` | needs bookings of an earlier night left open |
| `dietary` | health data: covered by component and contract tests, no journey records it on screen |
| `floor-plan` | live-agenda sees a booking take its table; no journey taps or moves a party on the plan |
| `availability` | a read-only screen used less than the ones walked |
| `pre-shift` | a read-only summary used less than the ones walked |
| `pacing` | a read-only report used less than the ones walked |
| `demo-sandbox` | needs DEMO_MODE, which the verification instance does not set |
| `widget-embed` | the script a restaurant pastes in its own page; the widget browser tests cover it |
| `public-waitlist` | offered only on a full day; the widget browser tests join and leave it |
| `lost-link` | answers by email, which the verification instance does not send |
| `guest-emails` | needs a mail key; apps/api/scripts/email-samples.ts writes them out for a person to read |
| `mcp-remote` | off by default and only partly built |
| `webhooks` | needs a receiver; contract tests cover delivery and signatures |
| `reconfirmation` | a state set through the API only; contract tests cover it |
| `rate-limits` | the verification instance runs with RATE_LIMIT=off |
| `production-pages` | what Caddy serves in production: its pages for an address with nothing, and the headers that decide which pictures load. The verification instance has no Caddy; scripts/check-caddy-widget.sh and apps/api/test/caddyfile.test.ts read it |
| `server-start` | how the server starts and stops; API tests cover it |
| `operator-commands` | commands an operator runs on the server; API tests cover them |

A change to one of these has no walk to run. Write one first, or say in the pull request what was not tested.
