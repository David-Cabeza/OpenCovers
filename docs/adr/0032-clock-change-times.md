# ADR-0032: Times on a clock-change day

- Status: Accepted (owner, 2026-11-30)
- Date: 2026-11-30
- Deciders: David Cabeza (owner)

## Context

A reservation is written as a `date` and a wall-clock `time` in the venue's time zone and stored as an instant. On the days a zone changes its clock, some wall-clock times do not exist and others happen twice, and the contract said nothing about them. The engine also read the zone offset at the wall-clock time taken as UTC, so for some hours around a change it stored times that exist an hour off (up to as many hours as the zone is away from UTC).

## Decision

A time that exists once is stored as exactly that time. We read the other two kinds with the "compatible" rule of Temporal and RFC 5545: a skipped time moves forward by the length of the gap, and a repeated time is the first of the two. A walk-in or floor plan that names no time uses the present instant, which a repeated wall-clock time cannot name. C8 states it.

## Consequences

- A booking made at a skipped time reads back with a later `time` than the one sent.
- The second pass of a repeated hour cannot be booked.
- A grid that crosses a skipped hour lists times that name the same instants as the hour after it.
- Stored instants are not rewritten. A booking stored an hour off keeps its instant and reads the `time` of that instant, as before.

## Alternatives considered

- Refuse skipped and repeated times. It adds an error code to every write for two nights a year, and a venue open through the night would lose bookable slots.
- Take the later instant of a repeated time. It differs from both Temporal and RFC 5545.
