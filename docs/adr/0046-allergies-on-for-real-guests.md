# ADR-0046: Allergies and diets stay on for real guests

- Status: Accepted, with the three open points below (see [Open](#open))
- Date: 2026-12-09
- Deciders: David Cabeza (owner)

Decided by the owner on 2026-12-09 from public sources, with no lawyer review. This record does not claim legal compliance. It amends [ADR-0027](0027-allergies-and-dietary-needs.md): it replaces the rule that the legal review gates real use (ADR-0027 decision 1 and later step 6), and it answers or narrows that record's questions for the legal reviewer. The three open points are listed under [Open](#open). This record changes the docs only. The field `consentVersion` is specified in the contract change that follows.

## Context

[ADR-0027](0027-allergies-and-dietary-needs.md) built `dietary`, a per-reservation value of allergens, diets and a short note, behind the instance switch `DIETARY`, off by default. It said no instance may turn the switch on for real guests before a legal review answers eleven questions. The hosted demo turns it on with invented data only.

OpenCovers Cloud will run an instance for a real restaurant. The owner decided on 2026-12-09 that allergies stay on there, and approved a consent text. The project has no lawyer and decides from public sources: the norm first, then the product, then the texts.

What the engine does today, unchanged by this record:

- Only staff, and keys with `write` or `admin`, write `dietary`. The public create and the self-service modify refuse a body that names it, whatever the switch says (C82). The widget has no such field.
- Every write carries `consented: true`, the writer's attestation. The engine stores `recordedAt` and `recordedBy`. It does not store which text the guest was shown.
- Every staff role and every key that reads the venue sees the value. There is no kitchen role.
- The value lived as long as the reservation's guest data when this was decided. Since [ADR-0067](0067-allergies-go-seven-days-after-the-visit.md) it goes on a cancel and seven days after the visit. Erasure, retention and a change or a clear seal the previous value under [ADR-0045](0045-erased-data-is-blocked-before-it-is-destroyed.md) (C131).
- Through MCP the value can reach the AI provider behind the MCP client.

## Decision

1. **Allergies and diets stay on for real guests.** `DIETARY` stays a per-instance switch, off by default. An instance of OpenCovers Cloud may set it to `on` for real guests. The tunnel stack takes `DIETARY` per instance since its amendment of 2026-12-09 ([ADR-0034](0034-own-instance-behind-a-tunnel.md)). The hosted demo keeps its rule: invented data only.
2. **One approved consent text, versioned.** The reference text is [docs/contract/dietary-consent-text.md](../contract/dietary-consent-text.md), in English, with the version id `2026-12-a`. It has a text for the assistant channel and a sentence for staff to read by phone or in person. Both keep the placeholders `{item}` and `{restaurant}`. The text names the data as health data. `halal` and `kosher` stay in the diet list, and the text adds "This can reveal a religious belief" when one of them is noted. The NO branch ends with "Tell the staff when you arrive", so a guest who says no still knows what to do. The text says that the staff who manage bookings see the value, not "floor and kitchen". The staff app's own wording lives in its message catalog and is not part of this record.
3. **Evidence of consent (GDPR art. 7(1)).** The stored value gains an optional `consentVersion`, next to `recordedAt` and `recordedBy`: a string of 1 to 32 characters from `[A-Za-z0-9._-]`, the id of the text the writer showed or read, or null when the writer sent none. The engine checks its shape only, not that the id names a published text. It is part of the stored value:
   - A read returns it with the value.
   - ADR-0045 seals it with the value.
   - It is part of the equality check. A modify that sends the same codes, the same trimmed note and the same `consentVersion` changes nothing and keeps `recordedAt` and `recordedBy`. A different `consentVersion` replaces the value.
   - Like the value, it never goes into events, webhooks, emails or logs.

   The contract change that follows specifies the field in `openapi.yaml`, C82 and `conformance-status.md` together.
4. **Technical conditions.**
   - **Guests do not enter allergies in the widget.** The public create and the self-service modify keep refusing `dietary`. Only staff and keys write it, after asking the guest with the reference text.
   - **The venue admin accepts a warning before use.** A venue setting that an admin accepts in the staff app before the venue records allergies. It is not built: it is a follow-up small pull request (see Consequences).
   - **Short retention for allergy values.** An option, not decided (see [Open](#open)).
   - **The value never leaves through a side channel.** Tests already cover C82's "never carried" list. `apps/api/test/dietary.test.ts`, "where the value never goes": the value is not in the list, search, event feed, trace, guest reads, webhooks, emails (attachments included) or logs, after create, modify, status changes, cancel and erasure. It is not in a waitlist seat answer. It is not taken or shown by the public channel, whatever the switch says. It is not logged when the database refuses the write or when the body is not valid JSON. `apps/api/test/dietary-startup.test.ts` checks that the startup count logs a number and never a value. For C131, `apps/api/test/rectification-seals.test.ts` checks that a sealed value is left in clear nowhere and is written to no event. The C82 gap is MCP: its write tools refuse a `dietary` argument, and no automated test covers what an MCP read returns (`conformance-status.md` says it was checked by hand). Closing it is a follow-up task.
   - **Withdrawal.** In the assistant channel, "delete my allergy" makes the integrator send a modify with `dietary: null`, accepted on every status. By phone or in person, staff use the clear button of the staff app. The engine has no direct guest withdrawal, and the reference text does not promise one.
5. **Roles, as an assumption.** The restaurant is the controller and OpenCovers Cloud is its processor. This is an assumption, not verified and not reviewed by a lawyer. The text names `{restaurant}` as the one who notes and uses the value.

### ADR-0027's questions

| Question | After this record |
| --- | --- |
| 1. Basis | Explicit consent (art. 9(2)(a)), asked with the reference text by whoever takes the booking. Evidence: the attestation plus `consentVersion`. The controller is an assumption (decision 5). |
| 2. Visibility | Unchanged: every staff role and every key that reads the venue. The text says so. No kitchen role. |
| 3. Retention | Unchanged. A shorter period is open. |
| 4. Encryption | Not answered. The engine keeps no field-level encryption. |
| 5. Read logging | Not answered. Reads are still not logged. |
| 6. Public channel | No: the widget does not collect it. |
| 7. Hosting | Open (decision 5). |
| 8. Closed lists | Kept, with the short note. The diet list is confirmed: `vegetarian`, `vegan`, `halal`, `kosher`. |
| 9. AI provider | The text has an optional sentence for a channel that uses an AI assistant. MCP keeps carrying the field. |
| 10. Diet codes and religion | `halal` and `kosher` stay, with the belief sentence. |
| 11. Withdrawal | Decision 4. |

## Open

These are not decided here.

1. **Impact assessment.** Whether an art. 35 data protection impact assessment is needed. To be checked against the supervisory authority's published lists.
2. **Controller and processor.** The exact split between the restaurant and OpenCovers Cloud. Decision 5 is an assumption until then.
3. **Retention of allergy values.** Whether allergy values get a retention period shorter than the reservation's guest data, for example a month after the booking, and how long. *Decided on 2026-12-27 in [ADR-0067](0067-allergies-go-seven-days-after-the-visit.md): it goes on a cancel and seven days after the visit.*

## Consequences

**Easier.** A real restaurant on OpenCovers Cloud gets the kitchen's safety information in the reservation. An integrator has one approved text and one id to send with it. A venue can show which text a guest was asked with.

**Harder.** The engine holds health data, and possibly religious data, of real guests. Each change to the text needs a new id and a new version of the reference file. The value reaches every staff role and every key that reads the venue.

**Follow-up work.**

- The contract change that adds `consentVersion` to `openapi.yaml`, C82 and `conformance-status.md`, then its engine change.
- A small pull request: a venue setting that an admin accepts, with a warning, before the venue uses allergies, and its dialog in the staff app.
- The staff app sends `2026-12-a` as `consentVersion` with its checkbox, and shows the read-aloud sentence from its catalog.
- The C82 gap: MCP write tools that take `dietary` (ADR-0027 step 3) and an automated test of what MCP reads return. Until then an MCP client cannot send the withdrawal `dietary: null`, and an integrator withdraws over HTTP.
- The venue's privacy notice says that allergies are noted only by staff, with the guest's consent.

**Accepted.** A withdrawal or a change clears the value from the booking, and ADR-0045 seals the previous value, `consentVersion` included, for the venue's blocking period. The reference text says the detail is deleted from the booking, which is true of the booking. The engine does not check that `consentVersion` names a published text. A value written before `consentVersion` exists reads null and keeps it until it is replaced. Real use starts with the three points under [Open](#open) unanswered.

## Alternatives considered

- **Keep allergies off for real guests until a lawyer reviews.** The recommendation in the planning notes. Rejected by the owner: the project has no lawyer and decides from public sources, and without the field a restaurant notes allergies in a second place or not at all.
- **Store the full text shown, not an id.** Rejected. It repeats the same text on every reservation and adds stored text to seal and erase. The id plus a versioned file in the repository give the same evidence.
- **Let the widget collect allergies.** Rejected for now. The public routes refuse `dietary`, and the approved text is written for a conversation, not a form.
- **Drop `halal` and `kosher`.** Rejected. Guests would write them in the free note, which is worse: no structure and the same sensitivity.
- **End the NO branch without an instruction.** Rejected. A guest who says no would be left with no way to reach the kitchen.
