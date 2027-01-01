# ADR-0040: A public waitlist join no longer requires the email consent flag

- Status: Accepted (owner, 2026-12-03: the box stops being required; 2026-12-04: this engine change; C70)
- Date: 2026-12-04
- Deciders: David Cabeza (owner)

## Context

A public waitlist join sends one email to the contact, with the venue, the date, the window, the party size and the link to leave the list. [ADR-0021](0021-widget-day-status-zones-waitlist.md) (section 3, Q9) made the join require `emailConsent: true`, shown as an unticked box, and stored the time in `consent_at`. Its Q11 left the wording to a legal review. No professional review will be commissioned (`ROADMAP.md`, C2, amended 2026-12-03). Amended 2026-12-27: the processor agreement is the exception, and nobody signs it until a lawyer has seen it (`ROADMAP.md`, C2).

Texts read in the primary sources on 2026-12-04:

- [GDPR](https://www.boe.es/buscar/doc.php?id=DOUE-L-2016-80807) (BOE copy), article 6(1)(b): "el tratamiento es necesario para la ejecución de un contrato en el que el interesado es parte o para la aplicación a petición de este de medidas precontractuales".
- The same, article 7(4): "Al evaluar si el consentimiento se ha dado libremente, se tendrá en cuenta en la mayor medida posible el hecho de si, entre otras cosas, la ejecución de un contrato, incluida la prestación de un servicio, se supedita al consentimiento al tratamiento de datos personales que no son necesarios para la ejecución de dicho contrato."
- [EDPB Guidelines 05/2020 on consent](https://www.edpb.europa.eu/system/files/documents/files/file1/edpb_guidelines_202005_consent_en.pdf), version 1.1, paragraph 31: "If a controller seeks to process personal data that are in fact necessary for the performance of a contract, then consent is not the appropriate lawful basis."
- The same, paragraph 32: "Article 7(4) is only relevant where the requested data are not necessary for the performance of the contract, (including the provision of a service), and the performance of that contract is made conditional on the obtaining of these data on the basis of consent. Conversely, if processing is necessary to perform the contract (including to provide a service), then Article 7(4) does not apply."

## The project's reading

This is the project's own reading. No lawyer was consulted.

The one email about the entry is a step before a contract that the diner asks for by joining, under article 6(1)(b). Consent is then not the basis the join should ask for, and article 7(4) is about data the contract does not need.

The risk that stays:

- Paragraphs 31 and 32 speak of performing a contract. Applying them to a step taken before one is our inference. A waitlist entry books nothing, and no contract may follow. A supervisory authority or a court could hold that article 6(1)(b) does not cover the email, or that the email is not necessary, since the join answer already carries the leave link. The engine would then have sent mail with no consent stored.
- The address is not verified. Someone can type another person's address, and that person asked for nothing. The challenge, the caps (C71) and the one email per entry limit this and do not remove it.

## Decision

1. **`emailConsent` is optional on `public.joinWaitlist`.** Absent or `true`, the join goes ahead and sends its one email.
2. **Any other value still fails with `invalid_request`,** writes nothing and sends nothing: `false`, `null`, `"true"`, `1` and the rest. The join sends email, so a client that sends `false` is refusing it.
3. **`consent_at` holds a time only when `true` arrived,** by the database clock, and is null otherwise. The check `waitlist_widget_entry` still requires a date on a widget entry and no longer a consent time (migration `0056_waitlist_optional_email_consent`). Entries already stored keep theirs.
4. **No marketing consent is recorded through the waitlist,** as before. **Never pre-tick** (ADR-0021, section 5) stays.
5. **The contract version is `0.6.0`.** No new field, code or capability. An older engine refuses a join without the flag with `invalid_request`, so the failure is not silent.

This amends ADR-0021: section 3 (the body and what the entry stores), Q9 (the box is no longer required by the engine) and Q11 (the join no longer waits on a consent wording). The text of the join email stays provisional.

## Consequences

- A client that sends `true` keeps working. The widget still renders the required box and sends `true`; it changes in a later pull request, which also covers the information of article 13 and the objection.
- A widget entry without `consent_at` is read, listed, seated, left, erased and deleted by retention as any other.
- An entry no longer proves by itself that anyone ticked a box.
- The hosted demo still refuses to turn the waitlist on. A later pull request changes that.
- Going back to a required flag needs a new migration, and its constraint cannot be added while an entry without `consent_at` exists.

## Alternatives considered

- **Keep requiring the flag.** Rejected under the reading above: it asks for consent as the price of a step the diner asked for.
- **Accept `false` and join anyway.** Rejected: the join sends email, and the client said no to it.
- **Remove the field.** Rejected: the current widget and any client built against `0.5.0` send it, and an unlisted field is refused.
- **Store the join time in `consent_at`.** Rejected: it would record a consent nobody gave. `created_at` already holds the join time.

## Note, 2026-12-04: the widget and the hosted demo

Both later changes named under Consequences are made. The widget shows no box and sends no `emailConsent`. The hosted demo takes the waitlist, and a new sandbox has it on ([ADR-0022](0022-hosted-demo-sandbox.md), amendment of 2026-12-04). The join email's `es` text no longer says the restaurant will call, since the join takes no phone number. It stays provisional.
