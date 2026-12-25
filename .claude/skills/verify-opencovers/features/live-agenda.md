# Agenda and floor plan kept current by the event feed

## Sub-features

A booking of another device on the agenda and on the floor plan, no read of either while nothing happens, a hidden tab, a half-written reservation, an expired cursor, a booking moved elsewhere while it is being dragged.

## How to get to it (user POV)

Two devices signed in to the same venue. Leave "Agenda", "Servicio" or "Plano de sala" open on one and book on the other.

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/live-agenda.mjs`. It opens a second browser, books from its screen and prints how long each change took to show. It books three days ahead, so it runs at any hour, and cancels what it made. It takes about two minutes, because the feed is asked every 5 seconds and starts over after 30.

## Gotchas

- The hidden tab is simulated: headless Chrome never hides one, so the journey changes `document.visibilityState` and sends its event.
- The expired cursor is an answer the journey makes up. The engine's own needs events pruned by retention.
- The drag step moves the first booking of tonight's list to another table and leaves it there.
- Not covered: the drag of the floor plan, which is the browser's own and needs a mouse (`event-feed.test.tsx` has it).
