# The public site

## Sub-features

Home, the features page and its clips, the state of the product, the roadmap, the English page, the legal pages, every link of the header and footer, the menu of a phone.

## How to get to it (user POV)

The site's address. The journey builds `apps/site` and serves the build on this machine, and lets no request leave it.

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/site.mjs`. It needs a ready `up` like the others, though the site uses neither the API nor the database.

## Gotchas

- The header folds its links into a menu under 1361 px, so the desktop walk uses 1440 px.
- The pages reveal themselves on scroll. The walk asks for reduced motion, so a screenshot shows the whole page.
- The state page leaves out some areas of `status.json` on purpose (`scripts/story-html.mjs`).
- Not covered: whether the clips show what the product does today, the live site and its legal data, Safari and Firefox.
