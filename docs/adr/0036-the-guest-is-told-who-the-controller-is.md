# ADR-0036: The guest is told who the controller is

- Status: Proposed
- Date: 2026-12-03
- Deciders: David Cabeza (owner)

The owner approved that online booking cannot be switched on without the venue's privacy notice URL, and that the public config names the controller. The rules below those two are defaults chosen while building it. The owner can overrule any of them. No lawyer will be consulted (owner decision). Amended 2026-12-27: the processor agreement is the exception, and nobody signs it until a lawyer has seen it (`ROADMAP.md`, C2).

## Context

A guest booking through the widget types a name and a contact for the venue. The public config named the venue, and linked a privacy notice only when the venue had set `privacyNoticeUrl`, which was optional ([ADR-0021](0021-widget-day-status-zones-waitlist.md), section 5). It never said who the controller is or how to reach them.

Sources, read on 2026-12-03:

- [GDPR, article 13.1.a](https://www.boe.es/buscar/doc.php?id=DOUE-L-2016-80807) (BOE copy), for data collected from the person, requires "la identidad y los datos de contacto del responsable".
- [LOPDGDD, article 11](https://www.boe.es/buscar/act.php?id=BOE-A-2018-16673) lets a first layer give the identity of the controller, the purpose and the possibility of exercising rights, with a way to reach the rest.

## Decision

1. **Online booking cannot be turned on without `privacyNoticeUrl`** (C109), and a venue that is on with one cannot clear it. Both fail with `privacy_notice_required`, `409`, not retryable, like the other codes about a setting the venue still lacks.
2. **A venue already on without a URL stays on** and saves its other settings. No migration turns a venue off or writes a URL. Once turned off, it needs the URL to be turned on again.
3. **Two optional settings**, `controllerName` (200 characters) and `controllerContact` (300), one line of plain text each. A venue fills them when the controller is a company with another name, or when guests should write somewhere in particular.
4. **The public config names the controller** (C110): `controller.name` is `controllerName` or the venue's name. `controller.contact` is `controllerContact`, else the public address while the public profile is enabled, else the public phone, else null.
5. **A fallback publishes nothing new.** The address keeps the rule of C64. The public config already returns the phone whenever the profile holds one (ADR-0021, section 5). The notice address, the sender address and account emails are never used.
6. **A contact is not required.** The owner approved requiring the notice URL only. A venue with no `controllerContact`, no enabled profile address and no public phone reads `contact` null.
7. **The instance says so.** `capabilities.enforcesPrivacyNotice` in `venue.getConfig` (C97, [ADR-0029](0029-contract-rules-for-writes.md) rule (d)). An older engine turns online booking on with no notice and drops the two new fields from a save without saying so. `contractVersion` is `0.3.0`. ADR-0029 gives no numbering rule beyond `info.version` of the contract, so this follows ADR-0035, which raised the minor version for a new refusal and capability.

## Consequences

- An integrator that turns online booking on has to send `privacyNoticeUrl`. The staff app already has the field.
- **`contact` can be null.** There the venue's name and the link are all the first layer can show, which gives the identity and no contact details of article 13.1.a. The venue's own notice may hold them. The engine does not read it.
- A venue that was on without a notice keeps taking bookings with no link until someone sets it. Its `privacyNoticeUrl` reads null.
- The engine supplies the identity, the contact and the link. It does not state the purpose or the rights, and OpenCovers writes no notice (ADR-0021). What the widget says in its first layer is its own catalog text and is not built by this record.
- The engine checks the form of the URL, not what is behind it, and does not check `controllerContact` at all.
- The hosted demo template fills both fields with invented values. Sandboxes built before the upgrade keep them null and read the template venue's name and public address.

## Alternatives considered

- Requiring a contact to turn online booking on: not approved, and the engine cannot tell whether a line of text reaches anyone.
- Turning off venues that are on without a URL: it stops bookings of a running venue on upgrade.
- Falling back to `noticeAddress` or the admin's email: both are private, and publishing them is the venue's choice to make.
- Putting the controller fields in the public profile: the profile is a published listing with its own switch (ADR-0012), and the controller of a booking is needed with that switch off.
- Adding `controller` to `PublicVenue`: it would also reach the guest view of a booking already made, which nobody asked for.
- Putting a name or contact fallback in the widget: every other client of the public routes would have to repeat the rule.

## Amendment 2026-12-03: the widget's first layer

The widget shows a first layer on the booking details form and on the waitlist join, before the button that sends the data: the controller, the contact when there is one, the purpose, the rights of GDPR articles 15 to 22 and the venue's privacy notice link when there is one. It replaces the hint under the contact field, which said the contact was used for this booking only. The engine also keeps a guest record across bookings and checks the contact against the booking limits and the blocklist ([ADR-0018](0018-guest-blocklist.md)), so the purpose now says so.

- The widget names no legal basis and no recipients. Both depend on the venue, and OpenCovers writes no notice (ADR-0021, section 5). The AEPD's [guide on the duty to inform](https://www.aepd.es/guias/guia-modelo-clausula-informativa.pdf), read on 2026-12-03 and marked as under review, recommends both in a first layer. [LOPDGDD, article 11.2](https://www.boe.es/buscar/act.php?id=BOE-A-2018-16673) lists neither in its minimum.
- With `privacyNoticeUrl` null there is no way to the rest of the information, which article 11.1 asks for. With no `controller`, from an older engine, no controller is named.
- The layer is catalog text and is not a claim that a venue meets its duty to inform.

### The right to object, apart

[GDPR, article 21](https://www.boe.es/buscar/doc.php?id=DOUE-L-2016-80807) (BOE copy), read on 2026-12-03:

- 21.1: "El interesado tendrá derecho a oponerse en cualquier momento, por motivos relacionados con su situación particular, a que datos personales que le conciernan sean objeto de un tratamiento basado en lo dispuesto en el artículo 6, apartado 1, letras e) o f), incluida la elaboración de perfiles sobre la base de dichas disposiciones. El responsable del tratamiento dejará de tratar los datos personales, salvo que acredite motivos legítimos imperiosos para el tratamiento que prevalezcan sobre los intereses, los derechos y las libertades del interesado, o para la formulación, el ejercicio o la defensa de reclamaciones."
- 21.4: "A más tardar en el momento de la primera comunicación con el interesado, el derecho indicado en los apartados 1 y 2 será mencionado explícitamente al interesado y será presentado claramente y al margen de cualquier otra información."

The first layer named objection only inside the sentence on rights. Both forms now also state it in a box of its own, with its own heading and border, after the layer and before the send button. The sentence on rights keeps naming it ([LOPDGDD, article 11.2.c](https://www.boe.es/buscar/act.php?id=BOE-A-2018-16673)).

- The text is conditional, because the engine does not know the legal basis a venue relies on. [ADR-0018](0018-guest-blocklist.md) gives legitimate interest for the blocklist.
- It says "public interest or a legitimate interest" for article 6.1.e and 6.1.f, in plain words, and leaves out the exercise of official authority that 6.1.e also covers.
- It says nothing about direct marketing (21.2). In the code read on 2026-12-03, the guest emails are about a booking or a waitlist entry, the widget renders no marketing opt-in, and no route sends promotions. A venue or an integration that markets to guests, for example from the stored `consent` of a reservation, has to tell them itself. A feature that markets to guests has to add 21.2 here.
- It covers the two widget forms only. Bookings that staff or a key create, and the lost-link resend form, do not show it.
- It is not a claim that a venue meets article 21.4 or any other duty.

