# ADR-0003: A guest belongs to one venue

- Status: Accepted
- Date: 2026-11-12
- Deciders: David Cabeza

## Context

Phase 10 makes the guest a record of its own, with notes, allergies and diet, occasions, tags, and visit history. Today no guest record exists. The engine must decide what a guest is before any guest data accumulates.

A guest today is a few columns on one reservation. The `reservations` table in `apps/api/src/db/schema.ts` holds `guest_name`, `guest_contact`, `consent`, `consent_recorded_at`, `rating`, `rating_recorded_at`, and `erased`. The `waitlist` table holds its own `guest_name` and `guest_contact`. No `guests` table exists, and no column links two reservations by the same person.

The contact is stored exactly as the caller sent it. Nothing trims, lowercases, or parses it. The contract describes it as "an email or a phone with its country code", but the API does not check that. A modify cannot change the name or the contact. `ModifyReservationInput` carries only `partySize`, `tableIds`, `consent`, and `rating`.

Consent and rating live on the reservation. `consentColumns` in `apps/api/src/lib/consent.ts` records `unknown`, `granted`, or `denied` with a time. `ratingColumns` in `apps/api/src/lib/rating.ts` records an integer from 1 to 5 with a time. REQ-N4 and REQ-N5 define both per reservation.

Erasure already works, and Phase 10 must not break it. `erase` in `apps/api/src/lib/venue.ts` takes a venue and either a `guestId` or a `principal`. It reads `guestId` as a contact and compares it to `guest_contact` with exact string equality, so `Eva@example.com` and `eva@example.com` are two people to it. For each match it blanks the name and the contact, resets consent to `unknown` and rating to null, sets `erased`, writes a tombstone, and emits an `erased` event. The tombstone hash is the SHA-256 of the reservation id, not of any personal value. It returns `erasedReservations` and `erasedGuests`, and `erasedGuests` is always 1 when anything matched. Erasure does not touch `waitlist` rows.

The contract already expects a guest record. The `Guest` schema in `docs/contract/openapi.yaml` describes `guestId` as "the engine's own guest record id, when one exists. Used for erasure." The implementation has no such id and uses the contact in its place.

The requirements pull two ways. REQ-G1 says the engine "stores no guest profile beyond" name, contact, party size, notes, and a principal reference. REQ-G2 says a booking that matches an existing guest record updates it rather than duplicating it, by an explicit matching rule. Phase 10 needs REQ-G1 amended. REQ-G2 then describes the rule this ADR proposes.

Three rules from the README bind the design:

- A venue's data is isolated. A request for another venue returns not found.
- The engine stores the minimum guest data a booking needs.
- Erasure returns counts and keeps hashes, not personal values.

Phase 15 adds a group entity above venues and "shared guests across a group by opt-in, built on the Phase 10 decision." No group entity exists today. Every venue-scoped table carries a `venue_id`.

The project is pre-alpha and nothing is deployed, so the reservation data a migration must carry today is test data.

## Decision drivers

- **Minimum data.** Notes and tags are new personal data. Allergies and diet can reveal health information, which carries stricter legal rules than a name or a phone number.
- **Erasure.** One request must remove a person from every place the engine holds them, including the new guest record, its history, and any audit entry about it.
- **Venue isolation.** A venue must never read another venue's guest, even inside a future group, unless someone opted in.
- **Group venues in Phase 15.** The Phase 10 choice must not force a rewrite when groups arrive.
- **Matching quality.** Two bookings by the same person should land on one guest. Two people should never land on one guest by accident.
- **Reversible merges.** Staff will merge the wrong two guests. Undoing a merge must restore both guests and their visits.
- **Consent and rating already live on the reservation.** Moving them would change shipped behavior, the contract, and two requirements.

## Decision

The maintainer accepted this decision on 2026-11-12. The answers to the open questions are recorded at the end.

We choose option C. A guest belongs to exactly one venue now, and the shape leaves room for a group to share guests by opt-in later.

1. **Scope.** A `guests` row carries a `venue_id` and is readable only through that venue, like every other row. Its id is a random UUID, never derived from the contact. No query joins guests across venues.
2. **Matching.** A booking links to a guest by an exact match on a normalized email or a normalized phone, within the venue. The name never takes part in matching. A booking whose contact does not normalize creates no guest and still succeeds.
3. **Normalization.** An email is trimmed, Unicode-normalized to NFC, and lowercased. Dots and `+` tags stay, because their meaning differs between mail providers and removing them can join two people. A phone is parsed to E.164. A number without a country code uses a per-venue default country. A contact with `@` is treated as an email. Anything else is treated as a phone.
4. **Booking path.** The booking transaction normalizes the contact and links `reservations.guest_id` to the matching guest. If none matches, it inserts one. A per-venue unique index on each normalized key, with insert-on-conflict, keeps two concurrent bookings from creating two guests. A matching failure never fails the booking.
5. **Merge.** Staff merge guest B into guest A. B's reservations move to A, and A takes B's notes and tags once they exist. B keeps its own email and phone, because the unique key per venue allows one email and one phone on each guest, and moving a key would make unmerge harder. A new booking with B's contact links to A, because linking follows `merged_into` to the root guest. B is kept with `merged_into` set to A, so nothing is lost. Merge never runs automatically.
6. **Audit trail.** Every create, edit, merge, unmerge, and erasure on a guest writes a `guest_audit` row with the venue, the guest, the action, the acting principal, and the time. A merge entry also stores B's prior state and the ids of the reservations it moved. The prior state is personal data, so erasure and retention clear it, and unmerge is unavailable once it is cleared.
7. **Unmerge.** Unmerge reads the merge entry, restores B, and moves the listed reservations back. A reservation booked after the merge stays with A, and staff can move it by hand. Amended on 2026-12-15: a reservation booked after the merge with B's contact moves back to B. See the amendment at the end.
8. **Erasure.** Erasing a guest blanks every linked reservation, and every reservation that guest had moved to another guest at merge, as `erase` does today, with the same tombstones and events. It then deletes the guest row, every guest it absorbed by merge, and the personal fields of every audit entry about them. It also blanks `waitlist` rows with the same normalized key. Each erased reservation keeps its date, party size, and status, with `guest_id` set to null, so cover counts survive and the visit history does not. `erasedGuests` reports the real number of guest rows removed.
9. **Erasure input.** `guestId` takes its contract meaning, the guest record id. A guest id that does not exist falls back to today's behavior, read as a contact and normalized first. Erasure by `principal` is unchanged.
10. **Consent and rating stay on the reservation.** Each is a statement about one visit, recorded at one time, and REQ-N4 and REQ-N5 define them that way. The guest view shows the latest consent and the rating history, derived from reservations and never stored on the guest.
11. **The reservation keeps its own name and contact.** A guest can book under another name, and a booking must work with no guest record. Erasure already clears both columns.

## Consequences

**Easier.** Phase 10 builds notes, tags, allergies, and history on one record per person per venue. Erasure gets a real guest id and stops depending on an exact string. Isolation needs no new rule, because a guest is one more row with a `venue_id`.

**Harder.** Every write path that takes a contact now normalizes it, including create, walk-in, the waitlist, and the CSV import. Phone parsing needs a library and a per-venue default country. Erasure today writes to `reservations`, `tombstones`, and `events`. It now also writes to `guests`, `guest_audit`, and `waitlist`. The audit trail is a second copy of personal data, and erasure must clear it.

**Accepted.** A guest who visits two venues of the same group exists twice until Phase 15 links the two records. Two people who share one email or phone become one guest, and staff split them with unmerge. A wrong contact typed on a booking links that booking to the wrong guest until staff move it.

## Migration

The engine stores no contact hash today, so a backfill cannot work from hashes. The tombstone hash is a hash of the reservation id. The backfill reads `guest_contact` directly.

1. Add `guests`, `guest_audit`, `reservations.guest_id` (nullable), and the per-venue unique indexes on the normalized keys.
2. Run a backfill script per venue. For each reservation with `erased` false and a non-empty `guest_contact`, normalize the contact. Group by venue and key. Create one guest per group, named after its most recent reservation. Link each reservation. Write one `created` audit entry per guest with the backfill as the actor.
3. Leave reservations with an empty or unparsable contact unlinked. Leave erased reservations alone.
4. Skip waitlist rows. A seated waitlist entry already points at a reservation through `waitlist.reservation_id`.
5. Switch the booking path to link on write, then change `erase` to the new rules in the same release.

The script is idempotent. A second run finds every key already present and creates nothing. Because nothing is deployed, the first real backfill runs on test data. Each fork that deploys before Phase 10 ships runs the same script.

## Deferred

- Sharing guests across a group. Phase 15 adds a link from a group to per-venue guest records, created by opt-in. It never moves or copies a record across venues.
- Suggesting duplicates by name or by fuzzy match. Phase 10 matches exact keys only.
- Identity across channels. REQ-G2 assigns it to the memory platform, not the engine.
- Guest events in the event feed and in webhooks.
- STOP per contact under REQ-N3. The engine has no STOP handling today. It belongs to the normalized contact key, not to the guest record, because it must work for a booking with no guest.
- Rule-based tags and segment queries. Both read the guest record this ADR defines and need no further identity decision.

## Options considered

### A. A guest per venue

Each venue has its own guests, and nothing more is planned. This is the smallest change and fits isolation as it stands. Phase 15 would then need to decide how two venues' records of one person relate, with no design to build on. Option C is option A plus three rules that keep Phase 15 additive. Ids are random. Normalized keys are stored. No guest field has a meaning that depends on the venue.

### B. A guest per group from day one

One guest record serves every venue in a group. Staff at one venue see notes typed at another, which is the point of a group and also a break in "a venue's data is isolated". No group entity exists yet, so every venue would start as a group of one, and Phase 10 would design the group early. Erasure becomes ambiguous. A guest who asks one venue to forget them may still expect another venue in the group to remember a booking. Whether one venue may see another's guests depends on who the legal controller is, and nobody has answered that. Going from B back to per-venue later means splitting records. Going from C to shared later means adding a link. We reject B for now.

### C. A guest per venue, shareable by opt-in later

This is the decision above.

### Matching alternatives

- Match on name and contact together. Rejected because one person types their name several ways, and the contact alone is the stronger signal.
- Strip dots and `+` tags from email. Rejected because the rule holds for some mail providers and not others, and a wrong join is harder to fix than a missed one.
- Store only a hash of the normalized key. Rejected for Phase 10 because the reservation already stores the contact in clear and staff read it. A hash would protect nothing. A shared group index in Phase 15 may need one.

### Merge alternatives

- Merge by deleting B. Rejected because unmerge would have nothing to restore.
- Keep reservations on B and resolve `merged_into` on every read. Rejected because every guest query would follow a chain. Moving reservations and recording the move in the audit entry costs one write at merge time.

### Consent and rating alternatives

- Move consent to the guest. Rejected because consent is recorded per visit with a time, and REQ-N4 and the contract define it there. A guest-level "latest consent" is a read over reservations.
- Move rating to the guest. Rejected because a rating is about one visit.

## Resolved questions

The maintainer settled these on 2026-11-12.

- Allergies and diet. Phase 10 does not store them as a structured field on the guest record. A guest has a free-text note, with an on-screen warning not to record health details. Allergies stay as a note on each reservation. A structured field waits for the legal review of Phase 7, because allergies can reveal health information. That reading is general knowledge and a lawyer must confirm it. Amended on 2026-11-26: the structured field is per reservation, in [ADR-0027](0027-allergies-and-dietary-needs.md). See the amendment at the end.
- Guest record lifetime. A guest record reuses `venues.retention_days` (default 400). That many days after the last visit, the guest's personal fields are cleared and the visits stay as anonymous rows. The default is a starting value, and the legal review may change it. [ADR-0064](0064-a-cancelled-booking-is-not-a-visit.md) says what counts as a visit.
- `guestId` in erasure. It becomes the guest record id, which is what the contract already says. The contact match stays as a fallback for one version and is documented as deprecated. No contract version bump, because the project is pre-alpha with no stable version. Known consumers are told when the change ships.
- A walk-in with no contact does not create a guest.
- Only an admin can merge and unmerge. Opening it to `write` keys can come later.
- Guest changes stay out of the event feed until a consumer needs them.
- The default country for phone numbers is a venue setting. The time zone only supplies its initial value.

## Still open

- Who is the data controller in a group, each venue or the group. This is decided in Phase 15, before any sharing.
- The legal review of retention periods and of health-related notes.

## Amendment 2026-11-26: allergies and diet go on the reservation

The owner decided on 2026-11-26 that an allergy told when booking must be visible on the reservation, as a safety matter. [ADR-0027](0027-allergies-and-dietary-needs.md) records the design. It changes the resolved question on allergies and diet above in two ways:

- Allergies and diet get a structured field, `dietary`, on each reservation: closed lists of allergens and diets, a short note, and an attestation that the guest consented. It is not a note any more.
- The guest record still holds none of it. Nothing about health or diet accumulates across visits, and the guest's free-text note keeps its warning not to record health details.

The field sits behind the instance switch `DIETARY`, off by default. The legal review of health data is still pending and still gates any use with real guests. Erasure and retention of a reservation clear the field, as they clear `commentary`, so decision 8 above needs no new rule.

## Amendment 2026-12-15: unmerge moves back the bookings made with B's contact

The nightly erased-value property found that decision 7 leaked erased data (ADR-0045). B is merged into A, the guest books again with B's contact, the booking links to A, and staff unmerge B. The booking stays with A. Erasing B then deleted B and its listed reservations, but not that booking, which kept B's name, contact, note and dietary note in clear.

Decision 7 changes in one way. Unmerge also moves back every reservation of A whose contact normalizes to B's email or phone. A normalized contact belongs to one guest record per venue (decision 5 and the unique keys), so such a booking is B's whatever guest it links to. A booking made after the merge with A's contact, or with any other contact, stays with A.

Erasure by guest id also blanks every live reservation whose contact normalizes to the erased guests' keys, whichever guest it links to. This covers the bookings that an unmerge made before this amendment left with A, so existing data needs no repair. Two people who share one email or phone are one guest record, as the consequences above already accept, so this reaches no booking of another guest record.

## Amendment 2026-12-27: the contact a booking holds now decides where an unmerge leaves it

Staff can correct the contact of a booking ([ADR-0065](0065-staff-correct-the-name-and-contact-of-a-booking.md)), so the list of what a merge moved no longer says whose each booking is. B is merged into A, a booking the merge moved is corrected to A's contact, and an unmerge by the list gave it to B.

Unmerge moves back every booking of A stored with a contact of B, or of a guest that was merged into B before. Of the bookings the merge moved, it leaves with A those stored with a contact of A, or of another guest merged into A. A moved booking whose stored contact is nobody's there, or that has none stored, goes back as before.

The guests merged into B are new here for any booking, corrected or not. X is merged into B, B into A, X books again, and an unmerge of B left that booking with A, although X was B's again.

## Amendment 2026-12-26: a booking stores the contact as it was read

A reservation and a waitlist entry store their contact normalized, in the same insert, in `contact_key`. Every comparison uses that value. It is empty when the text reads as no contact, and such a row is never read again, whatever country the venue has later. A waitlist entry gives its value to the booking it becomes. Null marks a row older than the column.

**Rows that already exist.** Migration 0072 fills the column only where the stored data already gives the answer: a booking whose guest was never in a merge takes that guest's contact, and one whose guest was takes the only contact of those merges that its text can be, if all those guests still exist. Every other row stays null, waitlist entries included, and nothing fills them later. An erasure and an unmerge read a null row with the country the venue has now, which is the right one where it never changed. There is one exception. If the venue also holds another phone that the same text is, whole, in that phone's country, nobody can tell whose the row is: it goes only with the guest it links to, and never if a guest of the same merges can be its owner. Otherwise it stays and is counted.

**Limit.** A null row does not say which country it was written in. In a venue that changed country, staff check the rows from before the change. A null waitlist entry seated after it becomes a booking of the number it reads as that day. This ends when retention removes the last row older than the column.

**When a phone is in doubt.** A text is in doubt between two phones when each country reads all of it as its own phone: `612 34 56 78` is one in Spain and another in France. Phones are compared whole and never by their ending, so `(212) 555-0123` and `(415) 555-0123` are two people's. A doubt holds the row back. The owner decided on 2026-12-26 that the engine never erases what can be two people's: it says so, and a person of the restaurant decides.

**What an erasure answers.** `possibleMatchesKept` counts the rows and guest records left that can be the person's. `possibleMatches` gives the type, id and date of the first 100, and never a name or a contact, because they can be another person's. A row nobody could read also counts when its text holds the person's whole number, as someone there would dial it: without the country code, without the area code in the few places that allow it, and in Argentina with the 15 or without it. That comparison only counts, and never holds back or erases. It does not look for an email inside a longer text.

**What it costs.** An erasure compares every row of the venue inside its transaction, so an instance runs at most two at once and the rest wait without a connection. The work on each row depends only on its length, and between rows the engine lets other requests in. A text longer than the 254 characters a booking accepts can only be in an old row. It is erased by the exact text, and it is never parsed.

**The same erasure again** counts what is still there. By contact the count comes from the contact's own digits. By guest record id the record is gone, so its `erased` entry in `guest_audit` keeps in `left_ids` the ids of what the erasure left, and no contact. Those ids tie one person to another, so none outlives the contact of its row or record for long. An erasure ends by removing the ids whose contact is gone, the ones it has just cleared included. Two erasures at the same moment do not see each other's changes, so an id can stay after them. Each retention run removes what is left, in a step after the ones that expire contacts. The export leaves the column out.

**A phone given without its prefix** erases only when the venue holds no other number it can be. If the venue's country cannot read it, one number it can be is enough to hold it back. Otherwise nothing is erased, because erasing another person's booking cannot be undone from the product.

**`unreadContact`** is a third target of an erasure. A row whose contact nobody could read has no guest record and no stored contact, so no guest record leads to it. It takes every row with that text, no stored contact and no guest, whoever wrote it, and never a booking that links to a guest: that one is counted. A null row has no stored contact either, so it goes too, even if the venue's country reads its phone. That is how a person erases an old row in doubt once they have decided whose it is. An email or a phone with its prefix names no row this way.

**The release before this one** empties a booking's contact when it erases it and does not know `contact_key`. A trigger, `reservations_contact_key_follows`, empties the value of a booking with no contact, so going back to that release leaves nothing behind. A check constraint would refuse that release's erasure instead. Waitlist entries need no trigger, because every release deletes them.

Considered and not done: storing the country beside the text. It needs the same column and the same rule for old rows, and every reader would still have to parse the text, with a library whose rules change between versions.
