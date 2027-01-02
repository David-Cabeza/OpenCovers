# The HTTP API with a key

## Sub-features

Availability, create, the repeated create, read, modify, a modify with an old version, cancel, a request with no key and one for an unknown venue.

## How to get to it (user POV)

An integration with a key of the venue. `verify.sh up` prints a write key and the venue id.

## Driving it

`node .claude/skills/verify-opencovers/scripts/journeys/http-api.mjs`. No browser page: each step's evidence is a text file with the status and body of every request.

## Gotchas

- Every write that books, modifies, cancels or changes the status of a reservation needs an `Idempotency-Key` header.
- Not covered: the other routes of `app.ts`. The contract tests in `apps/api/test` are what proves the API; this walk shows one booking working against a running server.
