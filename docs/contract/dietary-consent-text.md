# Reference text for allergy and diet consent

- Version id: `2026-12-a`
- Approved by the owner on 2026-12-09, in [ADR-0046](../adr/0046-allergies-on-for-real-guests.md)
- Built from public sources (GDPR arts. 4(11), 7, 9(2)(a) and 13, EDPB Guidelines 05/2020 on consent, Regulation (EU) No 1169/2011 Annex II), with no lawyer review. It does not claim legal compliance.

This is the text a venue's channel shows or reads to a guest before it writes `dietary` on a reservation ([C82](conformance.md#c82-allergies-and-diets-on-a-reservation)). The version id names both texts below. A writer that shows one of them sends its id as `consentVersion`, a field specified in the contract change that follows. A change to either text gets a new id and a new version of this file, and the old id keeps its old text in the history.

The source was written in Spanish. This English text is the reference. A channel translates it into the guest's language and keeps its meaning.

Placeholders:

- `{item}`: the value exactly as it will be recorded, not a summary.
- `{restaurant}`: the venue's name, the controller the guest deals with.
- `{privacy notice link}`: the venue's privacy notice.

## 1. Assistant channel (messages)

For an integrator whose assistant takes bookings through a messaging app.

> To look after you safely I need your permission to use this detail: "{item}".
>
> {if it is an allergy or an intolerance} This is health data.
> {if it is a halal or kosher diet} This can reveal a religious belief.
>
> If you say YES, {restaurant} will note it on your booking. The restaurant staff who manage bookings will see it. {restaurant} will use it only for this booking and will delete it when it deletes the rest of your booking data.
> {only if the channel uses an AI assistant} While you talk to me, the detail also passes through the provider of this assistant.
>
> You can withdraw your permission at any time by writing "delete my allergy". What was done with the detail until then does not change, but the detail is deleted from your booking.
> If you say NO, I will not note it and your booking stays as it is. Tell the staff when you arrive.
>
> More information: {privacy notice link}.
> Do you give me your permission? Reply YES or NO.

Rules of use:

- Both conditional sentences appear when both apply, for example a nut allergy and a halal diet.
- Only a clear YES counts. Silence, an "ok" given to another question, or a lone emoji is not a YES.
- The assistant does not insist after a NO.
- When `GET /v1/venues/{venueId}/config` does not read `dietaryEnabled: true`, the assistant asks nothing and tells the venue by another channel ([ADR-0027](../adr/0027-allergies-and-dietary-needs.md), decision 3).
- "Delete my allergy" makes the integrator send a modify with `dietary: null`. It is accepted on every status.

## 2. Phone or in person (venue staff)

The sentence staff read to the guest:

> Would you like me to note "{item}" on your booking so the team knows? {This is health data. / This can reveal a religious belief.} The staff who manage bookings will see it, it is used only for this booking, and it is deleted with the rest of your data. You can ask us to delete it at any time. If you prefer that I do not note it, the booking stays as it is and you can tell us when you arrive.

The staff app's checkbox, which sends `consented: true`, attests that the staff member read or said this sentence and that the guest agreed. It does not replace the sentence. The checkbox wording lives in the staff app's message catalog. Its approved English meaning is "The guest told me they want this noted and agreed to its use."

A withdrawal by phone or in person is done by staff with the clear button of the staff app, which sends `dietary: null` with the version of the booking that the person saw. If the booking has changed since, it is refused, nothing is deleted, and staff look again and repeat it ([ADR-0027](../adr/0027-allergies-and-dietary-needs.md), decision 14).
