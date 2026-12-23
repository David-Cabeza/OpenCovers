# Guests

## Sub-features

Search by name, email or phone; the record with its booking history; admin merge and undo; a record erased elsewhere
leaving the screen.

## How to get to it (user POV)

Sidebar "Clientes" (`?view=guests`). Every role sees it. Merge and undo are for admins.

## Driving it with Playwright

`node .claude/skills/verify-opencovers/scripts/journeys/guests.mjs tablet`, then `phone` and `keyboard`. Each checks
that nothing scrolls sideways or, on touch, that targets are at least 44 px. `tablet` erases one invented guest, so
run `down` and `up` before running it again.

## Gotchas

- A dialog zooms in from 95%. Measure targets after its animations finish.
- Not covered: "Cargar más" (the seed holds fewer guests than a page), the `read` and `write` roles, English. They have
  component tests.
