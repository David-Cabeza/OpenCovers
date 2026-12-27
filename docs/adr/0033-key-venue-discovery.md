# ADR-0033: A key lists its venues, and the MCP server reads the floor

- Status: Accepted (owner, 2026-12-01: the goal, and these decisions by merging the pull request that built them, #530; C106, C107).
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
6. **"Free" means one thing.** A table is free at a moment when no `booked` or `seated` reservation holds it then. It is not the same as bookable: a booking needs the table free for its whole turn, inside a service's hours and the venue's rules, and `reservation.availability` answers that. ~~A seated party still at the table after its planned end reads as free.~~ A seated party holds its table until somebody marks it (amendment of 2026-12-26). A booking accepted under the overbooking ceiling holds no table, so it makes no table occupied. The tool description says all of this.
7. **No tool guesses an id.** Every `venueId` argument says to take the id from `venue.list` and never to guess it from a venue's name, and the server's MCP `instructions` say to call `venue.list` first. A venue the user names that is not in the list is one the key does not reach.

## Consequences

- The owner's question is answered with a key alone: `venue.list`, then `reservation.agenda` with `night`, then `venue.floor` with the same night and a time.
- The staff app's MCP setup text, which tells the user to give the assistant the venue id, still works and is no longer needed. It is not changed here.
- An assistant receives venue names and time zones, and table names, seats and zones. It receives no guest name from the floor tool.
- A `*` key handed to an assistant on a shared instance would list every tenant. Until now it would only reach those it could guess an id for. We accept this: the grant already allows every one of them, and the alternative hides the key's reach instead of limiting it.
- The npm package has 20 tools from 0.5.0, released after this change was deployed.

## Alternatives considered

- **A new route, such as `GET /v1/auth/key`.** It would describe the key itself. Rejected: the question the assistant asks is "which venues may I act on", which `GET /venues` already answers for a person, and one route with one shape is less to learn.
- **A `*` key lists nothing, or only its named grants.** Rejected: the most common self-hosted key would find nothing, and the assistant would go back to guessing ids.
- **A `*` key needs an extra flag to list.** Rejected: it adds a setting that protects nothing the key cannot already reach by id.
- **Strip `guestName` in the HTTP floor for keys.** Rejected for now: it would give one route two shapes by credential. The MCP tool is where data reaches an AI provider, so the minimum is applied there.
- **A `venue.listTables` tool next to `venue.floor`.** Rejected: the floor returns every table, so the second tool adds a choice and no answer.

## Amendment, 2026-12-26: a seated party holds its table until somebody marks it

- Status: Accepted (owner, 2026-12-26: a table with people at it stays taken "until it is marked"). Specified as C159. That the table is let go when the day ends was told to the owner, not put as a decision of its own.

Decision 6 said that a party still at its table after its planned end reads as free. The floor, availability and the assignment of tables all worked from the planned hours, so at that minute the engine gave a table with people at it to a walk-in, to a web booking or to the next booking without a table chosen, and a second party could be moved to `seated` on top of the first. A party seated before its hour had the same problem until its hour came.

1. **What a seated party holds.** While the venue's night (ADR-0031) is the one of its booking, a `seated` reservation holds its tables from the start of that night if its start has not come, and once its planned end has come, until it is marked or the night changes. Within its time it holds the planned hours, so its table can still be booked from the planned end on. Holding it for the whole night from the start would take dinner off the web as soon as lunch sat down.
2. **The reservation's hours do not change.** The hold is worked out from the status, the planned hours and the clock, in one function (`seatedHold` in `apps/api/src/lib/seated-hold.ts`) that the floor, availability and the writes share. The migration that makes an allocation repeat the window of its reservation stays as it is, and there is no new column.
3. **The bookings that wait are not moved.** They keep their table. Moving one of them to `seated` while the other party is there fails with the new code `table_occupied`, so the host decides: mark the party that left, or give the booking another table.
4. **`overdueMinutes`** says for how long a party has run over, on the reservation and on the floor. The staff app writes it on the plan and in the lists. The Service screen also says how many tables the web leaves out because of it, only when a guest could still book them online that night. It works that out from the venue's settings, services and bookings (`apps/web/src/lib/off-the-web.ts`), which repeats the rules of the public availability: a change to those rules has to reach it.

**What the database guarantees, and what it does not.** `table_allocations_no_overlap` still makes it impossible for two active reservations to hold one table at overlapping planned hours. It compares planned hours only, so it accepts two seated parties whose hours follow one another. That case is refused by a check inside the transaction that writes, under the per-venue planner lock. Every write that takes a table took that lock already, and the move to `seated` now takes it too, so two requests at once are decided one after the other. It is a guarantee of the application and not of the database: SQL written by hand can still seat two parties.

**Seating happens now.** What a party holds is judged at the moment it sits and not by the date of its booking. A booking of a later night is not seated, nor is a walk-in dated on one: both fail with the new code `not_today` (owner, 2026-12-26). Seated ahead of its day, it would leave tonight's table free for a second party and shut its own day from the morning. The exception is a start at most 30 minutes away, for a venue whose day changes in the middle of the service: at 23:55 the party of 00:15 sits and holds its table from then on, across the change. Those 30 minutes are what the staff app already counts as about to arrive (`SOON_MINUTES`). A booking of an earlier night can still be moved to `seated` and `attended`: that closes the list, and nobody is at the table for it. In one rare case it has to wait, with `table_occupied`: its planned hours run past the change of the day, and a party of the new day sits at its table before its own hour (C159). A walk-in of an earlier night is refused as one of a later night is (owner, 2026-12-26): it says that a guest is here now, and it left the table free for a second one. An hour alone or the date of the wrong side of midnight asked for it by mistake.

**Limit: changing `dayChangeTime` with people seated.** The hold follows the day change that is stored now. An admin who moves it earlier than the present hour frees the tables of the parties of the night that this ends, and a second party can sit there. One who moves it later brings back, until the new hour, a party of the night before that nobody marked. Change it with the room empty. A booking that an earlier version seated ahead of its day holds its table on that day until somebody marks or cancels it.

Alternatives considered:

- **Let a booking of a later night sit, as a party of tonight.** Rejected by the owner: its hours would still be tomorrow's. Moving it to today first says what happened, and the engine then checks tonight's tables.
- **Lengthen the stored hours as the party stays.** Rejected: something would have to write on every minute, or invent an end. The hours of the reservation would change too, and the longer window would collide with the next booking, which must keep its table.
- **A unique index on the table of a seated reservation.** Rejected for now: the allocation does not know the status, so it needs a migration and a trigger, and a party nobody marked would block its table on every later night.
- **Store when the party sat.** Rejected for now: it needs a migration, and it changes only what the plan says of an earlier hour of the same night.
- **Hold the table for good, until it is marked.** Rejected: a party forgotten at closing would block the next day.
