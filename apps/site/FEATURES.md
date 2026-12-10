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

## One recording per card

- The real application with the demo restaurant. Every name and address is invented.
- One action, ending on its result. Under 25 seconds, silent.
- Every video card has two takes of the same scene: wide (1024×640) and narrow, for phones (800×1200).
- A card with `"kind": "code"` has no video. `scripts/record/agents.mjs` runs a real MCP session and keeps what was
  asked and answered.
- Look at every recording before committing it: no invitation links, API keys or tokens on screen.
- Recordings are never edited by hand. Change the scene and record again.

Record everything (needs Docker, Chrome and ffmpeg). It starts the API itself on a fresh database:

```sh
docker compose up -d
pnpm --filter @opencovers/widget build
pnpm --filter @opencovers/web dev &     # leave port 3000 free
sh apps/site/scripts/record/all.sh
```

## When something new ships

1. Update `status.json` (as always).
2. The site tests now fail: `status.json` says something the cards have not been reviewed against.
3. Add or change the card and its scene in `scripts/record/scenes.mjs`, and run `all.sh`.
4. `node scripts/features.mjs --seen <area>`, then `pnpm --filter @opencovers/site test`.

An area with nothing to show keeps an `untold` reason in `features.json` instead of a card.
