# ADR-0039: The MCP server explains why a time is or is not bookable

- Status: Accepted (owner, 2026-12-03: the tool; C113)
- Date: 2026-12-03
- Deciders: David Cabeza (owner)

## Context

`reservation.availability` lists times as free or not free and never says why. The HTTP API already answers why: `GET /venues/{venueId}/availability/explain` (C20, C21, C92, C108) returns every blocking rule with a code and details, and up to 3 nearest bookable times. The MCP catalog left it out, so an assistant asked for a table at a closed time could only say that it is not there, or guess a reason.

The rules that bind the answer:

- A read never mutates, and availability is a snapshot, not a hold (C3).
- A venue's data is isolated (C10). The HTTP answer holds no guest data and no table ids.
- The read does not know who the guest is. Rules that depend on the guest are applied by the create.
- `reservation.modify` takes no `date`, `time` or `zone` yet, so the tools cannot move a booking (ADR-0028).

## Decision

1. **One new MCP tool, 21 in all: `reservation.availability_explain`.** It is the `operationId` of the HTTP route, as every tool id is. It is a read, readable by a `read` key.
2. **It takes `venueId`, `date`, `time`, `partySize` and an optional `zone`, and returns the API's answer unchanged** (C113). It refuses any other argument before it calls the API, because an argument dropped in silence would answer a different question.
3. **It takes no `reservationId`.** With it the HTTP route answers about moving a booking, which no tool can do yet. It arrives with the move through MCP. The move through MCP is built (C141), and the tool takes it.
4. **The description states the limits.** The answer holds nothing: the time can be taken before the create. The answer does not depend on who the guest is, so a create with a guest can still fail, and its error is the one to act on. The description names no rule that is private to a venue or about a person.

## Consequences

- An assistant can say why a time cannot be booked and offer other times in one call.
- `available: true` is not a promise. The create still decides, in one transaction.
- The npm package has 21 tools from the release after this change; 0.5.0 has 20.

## Alternatives considered

- **Add the reasons to `reservation.availability`.** Rejected: that answer lists every slot of a day, and a reason for each would make a large answer for a question about one time.
- **Take `reservationId` now.** Rejected: it would describe a move that the tools cannot make.
- **Return a shorter answer than the API's.** Rejected: the answer already holds no guest data or table ids, and one shape for HTTP and MCP is less to learn.
