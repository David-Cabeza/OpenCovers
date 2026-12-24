# ADR-0058: Guest-written text is marked in MCP

- Status: Proposed
- Date: 2026-12-24
- Deciders: repository owner (review of the pull request)

## Context

Anyone who opens the booking widget writes a name and a note, and the MCP tools hand them to a model together with everything else. A note can read as an order, and it can carry characters that a model reads and the staff never see: tag characters spell whole sentences that way. The model holds a key that books, cancels and erases.

The HTTP API stores and returns what was typed. Changing that would change a venue's data and every client of the API.

## Decision

The MCP server, and only it, changes what the agent is given (C144).

- **A second content block names the fields.** An answer with `guest.name`, `guest.contact`, `commentary`, `dietary.note`, `guestName` or `guestContact` filled says so beside its JSON, and that they are data. The block holds field names from a fixed list and no value, so a guest cannot write into it, close it or take its place. The server's instructions say the same, for a client that drops the block.
- **The values are not wrapped.** A value in the JSON is already inside a string it cannot leave. A delimiter around it could be typed by a guest, and an agent that copies a name into another booking would store the delimiter.
- **Hidden characters go, from every string.** Cleaning every string covers a field nobody listed. What changes what a person sees stays: compound emoji, the three subdivision flags, ideographic variation selectors, and joiners outside Latin text. A run of selectors or joiners is cut to one, because a run can carry data.
- **Every tool returns through one function.** `apps/api/test/mcp-guest-text.test.ts` calls every tool the server lists with guest text in the database, and fails when an answer carries it in a field it does not name.

## Consequences

- A mark is advice to a model, not a barrier. A model can still obey a note. What stops an action is the key's role and, where it exists, a person's approval. No test here measures how a model behaves.
- A field a later tool returns under another name, such as the `email` of a guest record, has to be added to the list. The test fails until it is.
- A contact stored with a hidden character is shown without it, so passing it back does not match the stored one. Erasure by guest record id does not depend on the contact.
- Staff's own notes are marked too, because nothing in a stored note says who typed it.

## Alternatives considered

- **Wrap each value in delimiters.** Rejected above.
- **Clean on write, in the API.** It would change stored data and miss what is already there.
- **Leave the text out of answers.** A host needs the name and the note to do the job.
