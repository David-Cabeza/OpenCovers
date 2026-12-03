# ADR-0037: A venue sets how long it keeps guest data

- Status: Proposed
- Date: 2026-12-03
- Deciders: David Cabeza (owner)

The owner confirmed on 2026-12-03 that a venue admin can set how long the venue keeps guest data. The rules below are defaults chosen while building it. The owner can overrule any of them.

## Context

`venues.retention_days` has existed since the first migration, with 400 days as its default, and retention and the blocklist read it. No route wrote it, so changing it took SQL.

A shorter value is not like other settings. The next hourly retention run deletes guest data that nothing brings back. The same value also bounds the event feed, and the membership audit log, which records who was given access to the venue and who lost it.

## Decision

1. **`retentionDays` is part of the venue configuration**, read by `venue.getConfig` and written by `venue.setConfig`, an integer from 30 to 1095, 400 unless set (C111). No number in the range is stated as a legal requirement.
2. **Only a staff session of a venue admin changes it.** An API key, an `admin` key included, that sends another value than the stored one gets `forbidden` and the whole save is refused. A key that sends the stored value back succeeds, so a client that reads the configuration and writes it back keeps working. The comparison runs under the venue row lock of the save. No MCP tool takes the field.
3. **The audit log keeps at least 400 days.** Its pruning uses the longer of `retentionDays` and 400, so a venue cannot shorten the record of who changed what, the change of the period included. Everything else follows `retentionDays`: guests and their reservations, reservations with no guest record, waitlist entries, events and with them webhook backlogs and the reservation history, and blocklist entries.
4. **A change is audited.** `retention_changed` in the membership audit log of [ADR-0010](0010-membership-audit.md) holds the admin's account id, the old value and the new one, in two new nullable columns. It holds no personal value.
5. **A save binds a run that is under way.** Retention reads the venue's value inside the transaction of each step, under a lock on the venue row (`FOR SHARE`, and `FOR NO KEY UPDATE` for the event prune, which writes the row). A save takes the row `FOR NO KEY UPDATE`, so it waits for the step in flight, and no step that starts after the save committed reads the old value. Bookings take only `FOR KEY SHARE` on the row. A value written with SQL is bound the same way.
6. **No database check on the range.** Until now SQL was the only way to set the column, so an instance may hold a value outside the range. A check would stop its upgrade, or the migration would have to rewrite the value, and lowering one deletes data. A `NOT VALID` check would still refuse every later update of such a row. The engine checks every value that changes, and accepts a stored one sent back.
7. **The instance says so.** `capabilities.acceptsRetentionDays` in `venue.getConfig` (C97, [ADR-0029](0029-contract-rules-for-writes.md) rule (d)), because an older engine drops the field from a save without saying so. `contractVersion` is `0.4.0`, as [ADR-0035](0035-a-venue-that-does-not-accept-bookings.md) and [ADR-0036](0036-the-guest-is-told-who-the-controller-is.md) raised the minor version for a new capability.

## Consequences

- An admin can delete years of guest data with one save and the next run. The engine asks for no confirmation. A screen that offers the setting has to warn before it lowers the value.
- A save does not delete anything itself. An admin who lowered the value by mistake can raise it again before the next run. There is no other undo.
- A lower value also ends older blocklist entries, drops older events, so an old feed cursor gets `expired_cursor` and a webhook endpoint that is behind skips what was dropped, and removes the placement history those events held.
- A save of any venue setting, of the public profile or of online booking now waits for a retention step of that venue that is running. A step handles one batch of at most 200 guests or rows, except the event prune, which deletes every old event at once and takes longer on the first run after a large cut.
- A venue that had a value below 400 set with SQL now keeps its audit log for 400 days.
- The privacy notice of a venue may state a period. The engine neither reads the notice nor keeps the two in step.

## Alternatives considered

- Letting `admin` keys change it: a key is held by integrations and assistants, and one mistaken call would delete data for good.
- A separate route for the setting: the configuration already holds the venue's policies, and a client reads it there.
- Ignoring the field from a key: a save would answer success for a change it did not make ([ADR-0029](0029-contract-rules-for-writes.md)).
- A grace period before a lower value applies: it needs a second stored value and a way to show it. The next run is at most an hour away, and the audit row says who did it.
- Reading the value once at the start of a run, as before: a raise saved during a long run would be overridden by the old value.
- An advisory lock between the save and retention: it would spare the other saves the wait, but the save would have to remember to take it, and a change made with SQL would not.
- A separate setting for the audit log: nobody asked for one. A floor is enough to stop the guest setting from shortening it.
