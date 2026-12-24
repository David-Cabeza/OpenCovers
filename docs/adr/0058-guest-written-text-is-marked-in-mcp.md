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
- **Free text loses the hidden characters.** A name, a note and a dietary note are read and never used to find anybody. What changes what a person sees stays: compound emoji, the three subdivision flags, one variation selector after an emoji, an ideograph or a Mongolian letter, and one joiner outside Latin text. A selector or a joiner that follows another one goes, because a run can carry a message. Of the selectors with many values a string keeps four.
- **Every other string keeps them, written out.** A contact, a zone, a principal and an id are sent back to change or erase something, and one with a hidden character taken out can be another person's: a guest can book with somebody's address and a zero-width space. Each is written as `[U+XXXX]` and every tool reads the marks back in its arguments, where the path, the query and the body are built. The mark is printable ASCII, so it survives a client that sends an argument as raw text, where a JSON escape would not. A `[` before `U+` is written out too, so the reading has one answer. This is the rule for any string not listed as free text, so that a new field is exact by default.
- **Every tool returns through one function.** `apps/api/test/mcp-guest-text.test.ts` calls every tool the server lists with guest text in the database, and fails when an answer carries it in a field it does not name.

## Consequences

- A mark is advice to a model, not a barrier. A model can still obey a note. What stops an action is the key's role and, where it exists, a person's approval. No test here measures how a model behaves.
- A field of guest text that a later tool returns under another name, such as the `name` of a guest record, has to be added to the list. The test fails until it is. Until then it is shown exact, not cleaned.
- A contact with a hidden character reads oddly, as `berta[U+200B]@example.com`, and the person has to be told. A value sent with the marks taken out is another value. A client of the HTTP API sees and sends the stored one.
- Hidden text is not gone from what is not free text: a model could read the code points of a written-out contact. It is visible, flagged and marked as guest data.
- What is kept can still carry some data: whether a joiner or an emoji selector is there after each visible character of Arabic, Indic or emoji text, and four selectors of a string. A message that way needs a long visible text around it. Closing it would break Persian words and compound emoji.
- The kinds of space that Unicode has are not made one, and they carry more than what is above. With sixteen of them for sixteen values, a sentence of 55 characters fits in 111 characters of whitespace, and all that is seen is a blank stretch. Making them plain spaces in names and notes would close this without touching a word. This change does not.
- The limit of four selectors has a cost: a Japanese or Mongolian note with more variants than that loses them from the fifth on, and shows the common shape of the same character. The stored value keeps them.
- Staff's own notes are marked too, because nothing in a stored note says who typed it.

## Alternatives considered

- **Wrap each value in delimiters.** Rejected above.
- **Clean on write, in the API.** It would change stored data and miss what is already there.
- **Clean every string, and refuse a contact in the erasure.** A guest who is only on the waitlist has no record id, so their contact is the only way to erase them through MCP.
- **Leave the text out of answers.** A host needs the name and the note to do the job.
