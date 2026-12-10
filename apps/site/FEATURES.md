# How the site tells a feature

Every feature is told the same way, so that adding the next one is routine.

## One card per feature, in `features.json`

| Field | Rule |
| --- | --- |
| `id` | Names the card, its scene and its two media files. |
| `chapter` | The moment of the restaurant's day it belongs to (`chapters`). |
| `area` | The area of `status.json` it comes from. |
| `state` | `works` or `preview`, and `status.json` must have text under the same state. |
| `title` | What the restaurant gets, in its words. No feature or technical names. |
| `text` | What happens, in one or two sentences. Only what the clip or the status supports. |
| `note` | The limit worth knowing, if there is one. |
| `alt` | What the clip shows, for someone who cannot see it. |

The site's copy is in Spanish.

## One clip per card

- The real application with the demo restaurant. Every name and address is invented.
- One action, ending on its result. Under 25 seconds, silent, 1024×640.
- Look at every clip before committing it: no invitation links, API keys or tokens on screen.
- Clips are never edited by hand. Change the scene and record again.

Record them with the app running on a fresh database (needs Chrome and ffmpeg):

```sh
docker compose up -d
# stop the API if it is running
sh apps/site/scripts/record/reset.sh
export DATABASE_URL=postgres://postgres:postgres@localhost:5432/opencovers_proto
pnpm --filter @opencovers/widget build
pnpm --filter @opencovers/api dev &
pnpm --filter @opencovers/web dev &
ALLDAY=1 pnpm demo:seed
cd apps/site && node scripts/record/record.mjs   # or: record.mjs walk-in team
```

## When something new ships

1. Update `status.json` (as always).
2. The site tests now fail: `status.json` says something the cards have not been reviewed against.
3. Add or change the card and its scene in `scripts/record/scenes.mjs`, and record it.
4. `node scripts/features.mjs --seen <area>`, then `pnpm --filter @opencovers/site test`.

An area with nothing to show keeps an `untold` reason in `features.json` instead of a card.
