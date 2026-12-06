# Public waitlist: what the guest is told, and what stays open

This is a record, not legal advice and not approved text. It began as a brief for a lawyer (ADR-0021 Q11). No lawyer was consulted and none will be (owner decision, `ROADMAP.md` C2, amended 2026-12-03). The file keeps its name because other records link to it.

The waitlist is off by default (`waitlistEnabled` is false). The hosted demo turns it on in the new trial restaurants it creates, where the join email reaches only the owner's verified address.

## What the feature does

A guest who finds a date fully booked can leave their name, an email address, the party size, the date and an optional time window. The venue's staff see the entry. The product makes no booking and no automatic offer.

| Item | Behaviour |
| --- | --- |
| Data collected | Name (1 to 100 characters), one email address, party size, date, optional time window. No note, no phone, no marketing field. |
| Consent | No box. The widget sends no `emailConsent`, so its entries store no consent time ([ADR-0040](adr/0040-the-waitlist-join-no-longer-requires-email-consent.md)). Another client may still send `true`, and then the time is stored. `false` is refused. |
| Email sent | At the join, at most one automatic email per entry: venue name, date, window, party size and a link to leave the list. It carries no guest name. An instance with no way to send mail does not open the waitlist (C68). Delivery is still not certain: a hosted demo sandbox mails only its owner's verified address, a send can fail, and a replay of the join sends nothing. |
| Leaving | Through the link, on screen or in the email. It works until the end of the entry's service night. |
| Seating | A seated entry becomes a walk-in reservation with the guest's name and contact, kept like any other reservation. Seating asks for that reservation's confirmation email, under the venue's email settings, and later changes to the reservation can send its other emails. |
| Retention | A public entry is deleted on the first retention run after the end of its service night, in any status. A venue retention period that ends sooner deletes it sooner. Erasure by the venue deletes it too. |
| Where it is stored | The venue's database. The email goes through the venue's email provider (Resend). |
| Blocklist | A venue can block a contact. The join then fails with the same answer as a blocked booking. |

## What the widget shows on the join form

1. The first layer of data protection information: controller, contact when there is one, purpose, rights and the venue's privacy notice link when there is one ([ADR-0036](adr/0036-the-guest-is-told-who-the-controller-is.md)).
2. The right to object, in a box of its own (same record, amendment).
3. Next to the send button, in Spanish (`waitlist.notice` in `apps/widget/src/messages.ts`):
   > Si te apuntas, {venue} usa tu email para escribirte sobre esta solicitud, sin publicidad. Al apuntarte te llega como mucho un email automático, con el enlace para salir de la lista; si te dan mesa, pueden llegarte además los emails de esa reserva, como su confirmación. La solicitud se borra una vez pasado el día pedido.

The widget names no legal basis on screen. After the join it shows the leave link and says the link may also arrive by email, because delivery is not certain (see "Email sent"). With no link in the answer, it makes no claim that an email was sent.

## The project's own reading

This is the reading of [ADR-0040](adr/0040-the-waitlist-join-no-longer-requires-email-consent.md), where the quoted sources are. It is the project's own, and no lawyer was consulted.

The one email about the entry is a step before a contract that the diner asks for by joining, under GDPR article 6(1)(b). Consent is then not the basis the join should ask for.

The risk that stays, as that record states it:

- Applying the consent guidance on performing a contract to a step taken before one is our inference. A waitlist entry books nothing, and no contract may follow. A supervisory authority or a court could hold that article 6(1)(b) does not cover the email, or that the email is not necessary, since the join answer already carries the leave link. The engine would then have sent mail with no consent stored.
- The address is not verified. Someone can type another person's address, and that person asked for nothing. The challenge, the caps and the single join email per entry limit this and do not remove it.

## Open points

1. Who the controller is, and what the venue's privacy notice must say about the waitlist, stays with the venue. The product writes no notice (ADR-0021).
2. A venue that had online booking on without a privacy notice URL stays on ([ADR-0036](adr/0036-the-guest-is-told-who-the-controller-is.md)). Its join form then shows no link to the rest of the information.
3. The email to an address typed by someone else rests on the "if you did not make this request, ignore this message" line and the limits above.
4. No Spanish or English text here has had a legal review. The `ca`, `fr`, `de`, `it` and `pt` texts are machine-assisted and have had no native review. They ship once they pass the parity test and a faithful translation is checked, and a native review improves them (ADR-0024, amendment of 2026-12-06). Consumer law in Catalonia expects the information in Catalan, and the `ca` text is machine-assisted, so that expectation is not yet met with a reviewed text.
5. The hosted demo's privacy page gives GDPR article 6(1)(b), steps taken at the guest's request, as the basis for a booking or a join made in a trial restaurant's widget. That is the project's own reading, and no lawyer was consulted. Who the controller is for what a third person writes there stays open, as does the basis for the venue's booking rules, such as blocks.
