# The guest widget in real browsers

`apps/widget/e2e/` drives the booking widget in Chromium, Firefox and WebKit with Playwright, against the real API, a real PostgreSQL and the production build of the widget. `pnpm test` does not run it.

## What it runs

| Project | Window | Notes |
| --- | --- | --- |
| `desktop-chromium`, `desktop-firefox`, `desktop-webkit` | Playwright's desktop presets | |
| `mobile-chromium` | Pixel 7 preset | |
| `mobile-webkit` | iPhone SE preset, 320 by 568 | |
| `mobile-firefox` | 375 by 667 with touch | Playwright has no mobile mode for Firefox. This is desktop Firefox in a small window. |

In every project a guest books a table (day strip and date field), changes it from the private link, cancels it, joins the waitlist of a full day and leaves it. A guest asks for another link, once with an old link that works and once with a dead one, and opens the old and the new. That journey also holds the reviewed sentences of the lost-link form, in each language, and of the link emails, so a change of wording fails there until a person has checked it against what the links do. A guest also books inside a frame on another site, through `embed.js`, through the `<iframe>` snippet the staff app offers and through an `<iframe>` with no clipboard grant. The mobile projects tap. The journeys read each result back from the server. Every step checks that nothing is wider than the window and that there is no page error, console error or CSP violation, and saves a screenshot. The desktop projects also tab through the first step, check the pixels of the focus ring on each kind of control, and time the proof of work.

In every project a guest also pastes a 700 character note, on booking and on changing, and a name and emails that are too long. The page keeps every character, says that the text is too long and sends nothing until the guest shortens it.

In every project an answer also arrives while a guest presses the lost-link button, a day or a time, and just before they press **Continue**. The press does what the guest aimed at (`moving.spec.ts`).

In every project a guest also books with a NUL (U+0000) in the note, which the restaurant receives without it, and types a party of 12 where the maximum is 4. The page keeps the 12, says the maximum and sends nothing.

## Run it

It needs PostgreSQL and a database of its own. It refuses `opencovers` and `opencovers_test`.

```sh
docker compose exec db psql -U postgres -c "CREATE DATABASE opencovers_e2e"
pnpm --filter @opencovers/widget exec playwright install --with-deps chromium firefox webkit
pnpm --filter @opencovers/widget test:browsers
```

The test server listens on port 3475 (`E2E_PORT`). `E2E_DATABASE_URL` names another database. `--project=mobile-webkit` runs one project. Screenshots are in `apps/widget/test-results/`.

On a Linux machine that cannot launch WebKit, run the browsers in Playwright's image in one terminal, from the repository root, and point the tests at it from another:

```sh
docker run --rm --network host -v "$PWD":/work:ro -w /work/apps/widget mcr.microsoft.com/playwright:v1.66.0-noble node node_modules/@playwright/test/cli.js run-server --port 3175 --host 127.0.0.1
E2E_BROWSER_WS=ws://127.0.0.1:3175/ pnpm --filter @opencovers/widget test:browsers
```

No email leaves the machine. `e2e/fake-resend.mjs` answers for Resend inside the test API and refuses any other connection out. The browsers still make small requests of their own. With the network cut and logged, Firefox looked up the tests' made-up host names in DNS and Chromium probed for IPv6.

## When CI runs it

The `widget-browsers` workflow is separate from the required `test` check. It runs on a pull request and on a push to `main` that touch `apps/widget/` or the API code that serves the widget and its public routes (the list is in the workflow), each night, and by hand. A failed night opens or updates one issue labelled `nightly-widget-browsers`. A failed run keeps the report, traces and screenshots as the `widget-browsers-report` artifact.

## Results on 2026-12-23

Playwright 1.66.0 with Chromium 160.0.8195.19, Firefox 162.0 and WebKit 27.2. All 42 tests passed.

The suite found two faults in the widget, both fixed with it:

- In Chromium, **Copy link** did nothing when another site framed the widget. `embed.js` and the `<iframe>` snippet in the staff app now grant the frame `clipboard-write`. Without the grant, the widget selects the link for the guest to copy.
- The day strip cut off part of each day's focus ring in all three engines, and in Firefox it took a tab stop with no visible ring.

An `<iframe>` pasted before this change has no grant. In Chromium it still cannot copy, and the link is left selected, until the venue pastes the snippet again.

## Proof-of-work time

Each run solves 10 fixed challenges of difficulty 12, the default, in the widget's own worker. The figures are the median of 5 runs, alternating engines, with the range of the runs.

| Engine | Time per challenge | Hashes per second | First solve after the page loads |
| --- | --- | --- | --- |
| Chromium | 12 ms (10 to 21) | 282,000 (165,000 to 295,000) | 41 ms (25 to 92) |
| Firefox | 45 ms (36 to 46) | 49,000 (47,000 to 71,000) | 334 ms (125 to 399) |
| WebKit | 11 ms (11 to 19) | 226,000 (155,000 to 253,000) | 59 ms (25 to 128) |

The 10 fixed challenges needed about 2,200 hashes each. A challenge of difficulty 12 needs 4,096 on average, so expect about 15 ms in Chromium, 86 ms in Firefox and 19 ms in WebKit at these rates. The first solve uses a random challenge and includes starting the worker.

The limit is the cost of each `crypto.subtle.digest` call, not SHA-256. In a separate timing, 21,760 calls took 106 to 218 ms depending on the engine, and one call over the same number of blocks took 2 to 3 ms.

These runs used an AMD Ryzen 7 5800X (16 threads), a Linux container under WSL2 and a 1-minute load average of 2.5 to 5.3. At a load average above 15 the times were 2 to 3 times higher. The widget sends a booking no sooner than 3.5 seconds after it gets the challenge and solves it while the guest types, so here the proof of work added no wait.

## What it does not cover

### WebKit on Linux is not an iPhone or Safari

Playwright builds its WebKit from the WebKit main branch and [cannot drive the Safari that Apple ships](https://playwright.dev/docs/browsers#webkit). The build can be ahead of a guest's Safari, and some features depend on the operating system. The `iPhone SE` preset sets a small window, touch and an iPhone user agent on the Linux build. It runs no iOS.

None of this was checked on an iPhone or a Mac:

- The system date and time pickers. The tests write the value into the field.
- The on-screen keyboard, what it covers, how the page scrolls under it and autofill.
- Swiping the day strip. The tests tap.
- Safari's toolbars, the safe areas, pinch zoom and zoom on focusing a field.
- Whether iOS lets **Copy link** write the clipboard.
- VoiceOver.
- Safari's tab order. In this build, Tab reaches buttons and links.
- The browser inside an email or social app.
- Speed on a phone.

The fields also look different. In this WebKit build an empty time field shows 12:30 in grey and an empty date field shows today in grey. Chromium and Firefox show dashes in an empty time field. With the locale set to `es-ES`, their date fields still read month, day, year. What Safari draws was not checked.

### Also not covered

- Older browsers. The widget's styles use Tailwind CSS 4, which needs at least [Safari 16.4, Chrome 111 or Firefox 128](https://tailwindcss.com/docs/compatibility). The suite runs only current builds.
- Chrome, Edge, Samsung Internet and Firefox for Android as released. The runs use Playwright's headless builds.
- Languages other than Spanish, so longer text at 320 pixels is not checked.
- The dark theme.
- TLS, a slow or lost network and a phone that drops the page from memory.
- How the emails look.
