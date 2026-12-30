# ADR-0045: Erased guest data is blocked before it is destroyed

- Status: Accepted
- Date: 2026-12-08
- Deciders: David Cabeza (owner)

Decided by the maintainer on 2026-12-08 from public sources, with no professional review. Each of the fourteen decisions below took the option the design recommended. This record was first merged as contract and docs only. The six steps of the Rollout are now built and merged, and C129 to C136 are PASS in [conformance-status.md](../contract/conformance-status.md).

## Context

Spain's data protection law (LOPDGDD, [art. 32](https://www.boe.es/buscar/act.php?id=BOE-A-2018-16673)) says a controller that erases or rectifies personal data must block it first. Blocking keeps the data apart, with technical and organisational measures that stop anyone from processing it, viewing it included. Blocked data may be made available only to courts, the public prosecutor and the competent authorities, the AEPD among them, and only to answer for liabilities that arise from the processing. It lasts while those liabilities can be claimed, and then the data is destroyed (art. 32.2 and 32.3). Where a system cannot block, a secure copy kept with digital evidence of its integrity is allowed (art. 32.4).

The AEPD's legal service read the rule in report [0148/2019](https://www.aepd.es/documento/2019-0148.pdf). Blocking applies to erasure and rectification on request and also to deletion the controller does on its own, such as at the end of a retention period. Access is for the person with the highest responsibility, on a judicial or administrative request. The controller sets the period for each processing in its record of processing activities, and the report gives five years for personal actions under the Civil Code ([art. 1964.2](https://www.boe.es/buscar/act.php?id=BOE-A-1889-4763)) as an example. Report [0067/2023](https://www.aepd.es/documento/2023-0067.pdf) adds that blocking lasts no longer than the limitation period. The GDPR ([text in the BOE](https://www.boe.es/buscar/doc.php?id=DOUE-L-2016-80807)) fits around it: art. 4.3 defines restriction as marking data to limit its future processing, art. 17.3.e keeps data needed for legal claims, and recital 67 asks that restriction in automated systems be done by technical means.

Today the engine destroys. Erasure (`POST /v1/venues/{venueId}/erasure`, C5) and the hourly retention (C18, C78, C57) blank reservations, delete guest records, waitlist entries and expired blocklist entries, and clear the prior state of merges, in the transaction that decides them. Nothing is kept. A modify that changes the booking note (`commentary`) or `dietary` overwrites the old value. The contract says erasure is irreversible, C5 says no personal value remains, and the design rule of `CLAUDE.md` said "Erasure returns counts and keeps hashes, not personal values". A venue in Spain that runs the engine cannot comply: retention runs every hour, so the venue has no moment to take the secure copy of art. 32.4 itself.

What no source settles, and this record decides: how many years to block, which deletions count, whether health data (allergies) is blocked like the rest, and how a backup is treated.

## Decision

The owner chose on 2026-12-08:

1. **The engine blocks.** Before it clears a value, it writes a sealed copy of it. The design rule changes: erasure returns counts and keeps hashes, and the values it clears are sealed in a blocked store that only an operator command reads, for the blocking period. No route returns a sealed value. The secure copy of art. 32.4 done by the venue, and waiting for an AEPD exception under art. 32.5, were rejected: hourly retention leaves the venue no time to copy, and no exception is published.
2. **A separate table, sealed with a public key.** The server holds only the public half (`BLOCKING_PUBLIC_KEY`). The private half lives off the server, in the operator's password manager. Each row is sealed with an ephemeral X25519 key and AES-256-GCM from `node:crypto`, with no new dependency. A database dump or a compromised server shows no blocked value. The live tables keep their shape. Marking live rows as blocked and filtering every read was rejected: one read that forgets the filter leaks erased data. A symmetric key in the environment was rejected: whoever runs the server could read everything blocked.
3. **Only an operator command reads it.** `pnpm --filter @opencovers/api blocked:export` takes the private key, a venue id and a mandatory reason (the reference of the request it answers), and writes one audit row with no value. There is no API route and no MCP tool, so a leaked admin key opens nothing blocked. This follows `logo:remove` of [ADR-0042](0042-venue-logo-upload.md). On a hosted instance the operator runs it for the venue, which is the controller.
4. **Three years by default**, counted from the moment of blocking. It covers the limitation of the most serious infringements of the LOPDGDD ([arts. 72 to 74](https://www.boe.es/buscar/act.php?id=BOE-A-2018-16673)), health data included. A booking is a short contract, and the risk that weighs most on a venue is a data protection sanction. Five years would cover civil claims under art. 1964.2 for longer and keep more data longer.
5. **Each venue sets its own period**, `blockingYears` in the venue configuration, an integer from 1 to 6, 3 unless set. Only the staff session of a venue admin changes it, on the same path and with the same rules as `retentionDays` ([ADR-0037](0037-a-venue-sets-how-long-it-keeps-guest-data.md), C111). The controller sets the period, as the AEPD says, and an instance-wide value would let a hosted operator decide it for the venue. A change applies to data blocked after the save. Rows already sealed keep their date. A change writes no audit row, unlike `retentionDays`: it destroys nothing that is already sealed.
6. **What triggers blocking:** erasure, retention, and a change or removal of the booking note or of `dietary`. (Since [ADR-0067](0067-allergies-go-seven-days-after-the-visit.md), retention clears `dietary` seven days after the visit and a cancel clears it at once. Both seal it as this point says.) Retention covers guest records, reservations, waitlist entries (the public ones of the next day too), blocklist entries and the prior state of merges. The late notice, consent and rating are not sealed when they change alone. They are inside the copy when the whole reservation is sealed. Sealing every overwrite of every field would keep years of data with no value as evidence, such as minutes of delay.
7. **Retention blocks the same as erasure on request**, as report 0148/2019 says.
8. **Allergies are sealed like the rest.** The law does not set them apart, and the record of what a guest declared protects the guest and the venue if a reaction happens. Nobody reads it without the private key.
9. **Hashes stay as they are.** The tombstone is a hash of the reservation id, not guest data, and stays in events and webhooks. A blocklist entry stays live after the guest is erased ([ADR-0018](0018-guest-blocklist.md)), and is sealed when retention or an admin removes it.
10. **Backups: a short rotation, documented.** Encrypted dumps kept 30 days, and after a restore the operator applies again the erasures made since the dump. Blocked data is already sealed inside a dump. A command that replays erasures from a journal kept outside the dump waits until a venue asks for it.
11. **The demo is exempt.** With `DEMO_MODE=1` nothing is sealed, and the 14-day purge of sandboxes stays as it is. The demo terms already say its data is invented, and sealing it would need a private key kept for invented data.
12. **An instance switch, on by default.** `BLOCKING` is `on` unless set to `off`. Any other value stops the API at startup. With it on and `NODE_ENV=production`, the API refuses to start without a valid `BLOCKING_PUBLIC_KEY`. Outside production, a development key pair whose private half is in the source stands in, as `BLOCKLIST_KEY` does. An operator outside Spain may turn it off, because blocking keeps data that its law may not ask for.
13. **The erasure answer says until when.** `ErasureResult` gains `blockedUntil`, the date the sealed copy will be destroyed, or null when nothing was sealed. The counts do not change. The contract stops saying "irreversible". The engine announces it in `capabilities.acceptsBlockingYears` (C97), because an older engine sends no `blockedUntil` and drops `blockingYears` from a save.
14. **A venue that leaves a hosted instance gets its blocked data, opened, and the instance destroys its copy.** Nothing removes a venue today, so this is built with that removal.

### The store

One table, `blocked_data`: `id`, `venue_id`, `subject_kind` (`reservation`, `guest`, `waitlist`, `blocklist`, `merge_state`), `subject_id`, `reason` (`erasure`, `retention`, `rectification`, `withdrawal`), `blocked_at`, `destroy_after`, `key_id` and `sealed` (`bytea`). No column holds a value in clear. `destroy_after` is `blocked_at` plus the venue's `blockingYears` at that moment. An index on `(venue_id, destroy_after)` serves the destruction step.

A sealed row holds the personal fields of its subject as they were: for a reservation its name, contact, language, consent and its time, rating and its time, note, dietary value, reconfirmation and late notice; for a guest record its email, phone and name; for a waitlist entry its name, contact and consent time; for a blocklist entry its kind, keyed hash, reason, author and dates; for a merge the stored prior state. A rectification or withdrawal is a `reservation` row that holds only the previous note or dietary value.

### Sealing and destruction

One function seals, inside the transaction that clears. If sealing fails, the transaction rolls back and nothing is cleared: an erasure answers an error, and a retention step is reported and tried again on the next run, as C18 says for any failed step. A repeat of an erasure seals only what it erases: nothing by guest record id, and by principal or contact what was written since.

The retention job gains a step that deletes each sealed row on its first run after `destroy_after`, per venue, in bounded batches, once, without touching other venues. Rows of a venue that turned blocking off keep their date and are destroyed on it.

### The export

`blocked:export` reads the private key from a file or standard input, never from the instance environment. It needs `--venue` and `--reason`, and may narrow to one subject id. It writes the opened rows of that venue as JSON to standard output and nothing to the log. It writes one row in `blocked_data_access` with the venue id, the reason, the time, the subject filter and the number of rows opened. It never reads another venue's rows. The access log is not in the venue's membership audit read (C32). It is read by the operator, who answers for the access.

## Rollout

Each step is one pull request on `main`. Steps 3 and 5 make the engine meet the rule. Steps 4 and 6 refine it.

1. This record, the contract and the conformance cases (C129 to C136). No code, no migration.
2. The store: the migration of `blocked_data` and `blocked_data_access` with `pnpm db:generate`, `venues.blocking_years` (3 by default), `lib/blocking.ts` that seals with the public key, `BLOCKING` and `BLOCKING_PUBLIC_KEY` with their startup checks and `.env.example`, and `blockingYears` in the configuration with its capability (C133, C136).
3. Erasure and retention seal: erasure, guest deletion, waitlist deletion, the merge prior state, blocklist removal and every retention step seal in the transaction that clears, the erasure answer returns `blockedUntil`, the destruction step, the demo exemption, and the description of the MCP `reservation.erasure` (C129, C130, C132, C134). The contract version moves to `0.12.0` here.
4. Rectification seals: a modify, the guest's included, that changes the note or `dietary` seals the old value (C131).
5. The operator command `blocked:export` and its access log (C135), and `docs/hardening.md`: keeping the private key, the 30-day rotation of dumps, and the steps after a restore.
6. The period in the staff app: a field in Settings with a warning, in the demo template (ADR-0022), and the privacy texts of the site and the notice template for venues: the blocking period and why.

Order: 1, 2, 3, 5, 4, 6.

`info.version` of `openapi.yaml` stays `0.11.0` in step 1, as for ADR-0041, ADR-0042 and ADR-0043: the additions are `x-planned` entries, and `contractVersion` in the code must equal `info.version`. The step that builds `blockedUntil` and the capability raises both to `0.12.0`, as ADR-0037 raised the minor version for a new capability.

## Consequences

Easier: a venue in Spain can meet art. 32 without doing anything by hand, and can give a guest the date their data will be destroyed. A court or the AEPD can get what a guest booked, declared and was told, through the operator.

Harder: the engine keeps a store of personal data that it must protect and destroy on time. Losing the private key makes the blocked data unreadable for good, which ends the evidence but leaks nothing. On a hosted instance the venue depends on the operator to answer a request. The public waitlist, deleted the day after today, is now sealed for three years: that is the cost of the rule. Restoring an old dump brings back erased data until the operator applies the later erasures again.

We accept that a literal reading of art. 32 might also want the late notice, consent and rating sealed when they change alone, and that no AEPD guidance covers blocking inside backups.

Out of scope: rectifying a guest's name or contact, which no route did when this was decided ([ADR-0065](0065-staff-correct-the-name-and-contact-of-a-booking.md) adds it, and seals the replaced values); staff accounts and sessions, which fall under the same law with another design; and what the mail provider keeps of each email it sends.

## Alternatives considered

- **The venue takes the secure copy itself (art. 32.4).** Retention runs every hour, so in practice no venue would copy in time.
- **Do nothing and wait for an exception under art. 32.5.** None is published.
- **An admin route to read blocked data.** A leaked admin key would open everything erased, against "not even viewing it".
- **No reader in the engine, only a dump and the key.** No procedure and no record of who opened it.
- **Five years by default.** Longer than the infringements need, against data minimisation. A venue can choose up to six.
- **A period for the whole instance.** The operator of a hosted instance would decide it for the venue, which is the controller's choice (LOPDGDD art. 33.2).
- **Seal every overwrite of any field.** Years of data with no value as evidence.
- **Block only the fact that an allergy existed.** Breaks the letter of art. 32 and loses the evidence of what the guest declared.
- **Seal the blocklist entry when its guest is erased and stop applying it.** A blocked guest would unblock themselves by asking for erasure, which ADR-0018 rejected.
- **Block in the demo.** It would need a private key kept for invented data.
- **Always on.** An instance outside Spain would keep data its law may not ask for.
