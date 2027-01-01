# ADR-0071: An add that never replaces, and a deleted service that no longer blocks online booking

- Status: Accepted
- Date: 2026-12-29
- Deciders: David Cabeza (owner), 2026-12-30

## Context

`venue.upsertService` creates or updates a service by `name`, and `venue.upsertTable` creates or replaces a table by `id`. **Add** in Settings sent those calls, so adding a name or an `id` that existed wrote over the stored one and said it was added.

The online booking settings can name the services a guest may book. The contract promises that a service delete "is never refused because the service is in use" and that the `services` list "keeps the name" (`venue.deleteService`). Every save of those settings checked the stored list against the venue's services. After a chosen service was deleted, a save that did not send a new list failed with `invalid_request`, turning online booking off included.

## Decision

Adding:

- `POST /v1/venues/{venueId}/services` and `POST /v1/venues/{venueId}/tables` take an optional `createOnly`. With `true`, a name or `id` the venue already has fails with `already_exists` (`409`, not retryable) and nothing is written. The primary key decides between two adds sent at once.
- Without `createOnly`, or with `false`, both calls create or replace as before.
- **Add** in the staff app sends it. **Edit** does not.

Deleting a service that the online `services` list names:

- The staff app does not remove it. It says why and what to do first, and it reads the settings again when the person confirms. When the browser knows that there is no network, nothing is removed by that confirmation, then or later, and it says so. This sentence about the network is proposed: the owner has not decided it yet.
- `venue.deleteService` does not change. The contract promises the delete, and that the list keeps the name.
- A save of the online booking settings that does not send `services` no longer checks the stored list. A list that is sent is checked as before. Turning online booking on, or saving while it is on, still needs a bookable service (`online_booking_incomplete`).

## Consequences

- A caller that does not send `createOnly` adds, replaces and deletes as before. The one other change it can see is on a save of the online booking settings that does not send `services`, while the stored list names a deleted service: it was refused with `invalid_request`, and it is now checked like any other save, so online booking that stays on with nothing bookable gets `online_booking_incomplete`. No migration and no MCP tool.
- A repeat of an add that was saved gets `already_exists`, so a person whose first answer was lost is told that it exists.
- The refusal to delete lives in the staff app. Through the API, or if the service is chosen between the second read and the delete, the list keeps a deleted name. It opens no hour, and online booking can still be turned off.
- A service added later under that name is bookable online again while the list still holds it.

## Alternatives considered

- **The screen looks for the name before it saves.** Two adds sent at once both find nothing, and the second writes over the first. Rejected.
- **The `POST` routes only add, and replacing moves elsewhere.** A program that replaces with them today, and **Edit** in the staff app, would be refused. Rejected.
- **A route of its own for adding.** A second route for each resource, with the same body and checks, for one choice. Rejected.
- **The API refuses the delete of a chosen service.** It breaks the promise of `venue.deleteService`, and a program that deletes today would be refused. Rejected.
- **The delete takes the name out of the list.** It breaks the other promise and changes the settings without telling anyone. A list cannot be empty, so deleting the only chosen service would have to open every service online or turn online booking off. Rejected.
- **Only the screen changes.** A venue whose list already names a deleted service could still not save. Rejected.
