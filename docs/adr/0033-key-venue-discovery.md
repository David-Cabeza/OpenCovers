# ADR-0033: A key lists its venues, and the MCP server reads the floor

- Status: Proposed. The owner approved the goal on 2026-12-01 and approves these decisions by merging the pull request that builds them (C106, C107).
- Date: 2026-12-01
- Deciders: David Cabeza (owner)

## Context

An assistant that runs the MCP server holds one API key and nothing else. On 2026-12-01 the owner asked one with a key of the demo: "list Friday's agenda of La Taberna del Faro and tell me which tables exist and which are free". With version 0.4.0 it could not answer.

- Every tool takes a `venueId`, and no tool returns one. `GET /v1/venues` answers only a staff session, and a key fails there with `unauthorized`. The assistant guessed ids from the venue's name, got `404 venue_not_found` for each, and then searched the user's disk for an id.
- No tool lists tables or says which are taken. `GET /v1/venues/{venueId}/tables` and `GET /v1/venues/{venueId}/floor` exist, any role may read them, `read` included, and the MCP catalog left both out.

The rules that bind the answer:

- A venue's data is isolated. A request for a venue the caller cannot see returns `venue_not_found`, the same as an unknown venue (C10).
- A key holds grants. A grant names one venue, or `*`, all venues of the instance, present and future. `POST /v1/venues/{venueId}/keys` grants one venue and is how the staff app and the hosted demo make keys (`read` or `write`, at most 10 per sandbox). `POST /v1/auth/keys` grants `*` by default and takes an `admin` key that already holds `*`, so only the instance operator makes such keys.
- `GET` routes are not rate limited (ADR-0007), and an unknown key costs one hash and one indexed read on every route.
- The floor read returns, for each table a reservation holds at the moment asked, that reservation's id, party size and `guestName`.

## Decision

1. **`GET /v1/venues` answers a key.** With an `apikey` header it returns the venues the key holds a grant for, in the shape a session gets: `id`, `name`, `timezone`, `enabled` and `role`, ordered by name. `role` is the key's own role, the same in every venue, so the assistant knows before a write whether it may make one. A request with both a key and a session cookie is answered for the key, as every venue route already does.
2. **A key granted `*` lists every venue of the instance.** It can already read and write each of them by id, so the list shows the reach the key has and adds none. A self-hosted restaurant's usual key is a `*` key made with `POST /v1/auth/keys`, and it should find its one venue. On an instance with many tenants, the hosted demo above all, a `*` key enumerates every tenant's venue, names included. Such a key is the operator's credential and must not be given to an assistant. The MCP README and this record say so.
3. **Nothing outside the key's grants shows.** An unknown or revoked key fails with `401 unauthorized`, the answer every route gives it. A key whose grants name no venue that exists answers `200` with `venues: []`, so a grant to a deleted or never-created venue is not listed and is not told apart from no grant. The answer reads the key's row, its grants and the granted venues, so neither its content nor its work depends on the venues the key is not granted, except for a `*` key, which may see them all.
4. **Two new MCP tools, 20 in all.**
   - `venue.list` wraps `GET /venues`. It is the operation's `operationId`, as every tool id is. The assistant calls it first.
   - `venue.floor` wraps `GET /venues/{venueId}/floor`. It answers both halves of the question: every table of the venue, and whether each is free at one moment. A separate `venue.listTables` would return the same tables without their state, so it is left out.
5. **The floor tool returns the minimum.** For each table: `id`, `name`, `seats`, `zone` and `occupied`, and for an occupied table the `reservationId` and `partySize` of the reservation that holds it. It drops `guestName` and the layout (`shape`, `posX`, `posY`, `rotation`) before the answer reaches the assistant. The guest of a table is one `reservation.get` or `reservation.agenda` away for a key that may read it, so the floor need not copy names into every answer. The HTTP route is unchanged, because the staff app draws the plan with the layout and the name.
6. **"Free" means one thing.** A table is free at a moment when no `booked` or `seated` reservation holds it then, by that reservation's start and planned end. It is not the same as bookable: a booking needs the table free for its whole turn, inside a service's hours and the venue's rules, and `reservation.availability` answers that. A seated party still at the table after its planned end reads as free. A booking accepted under the overbooking ceiling holds no table, so it makes no table occupied. The tool description says all of this.
7. **No tool guesses an id.** Every `venueId` argument says to take the id from `venue.list` and never to guess it from a venue's name, and the server's MCP `instructions` say to call `venue.list` first. A venue the user names that is not in the list is one the key does not reach.

## Consequences

- The owner's question is answered with a key alone: `venue.list`, then `reservation.agenda` with `night`, then `venue.floor` with the same night and a time.
- The staff app's MCP setup text, which tells the user to give the assistant the venue id, still works and is no longer needed. It is not changed here.
- An assistant receives venue names and time zones, and table names, seats and zones. It receives no guest name from the floor tool.
- A `*` key handed to an assistant on a shared instance would list every tenant. Until now it would only reach those it could guess an id for. We accept this: the grant already allows every one of them, and the alternative hides the key's reach instead of limiting it.
- The npm package keeps 18 tools until the next release, which comes after this change is deployed.

## Alternatives considered

- **A new route, such as `GET /v1/auth/key`.** It would describe the key itself. Rejected: the question the assistant asks is "which venues may I act on", which `GET /venues` already answers for a person, and one route with one shape is less to learn.
- **A `*` key lists nothing, or only its named grants.** Rejected: the most common self-hosted key would find nothing, and the assistant would go back to guessing ids.
- **A `*` key needs an extra flag to list.** Rejected: it adds a setting that protects nothing the key cannot already reach by id.
- **Strip `guestName` in the HTTP floor for keys.** Rejected for now: it would give one route two shapes by credential. The MCP tool is where data reaches an AI provider, so the minimum is applied there.
- **A `venue.listTables` tool next to `venue.floor`.** Rejected: the floor returns every table, so the second tool adds a choice and no answer.
