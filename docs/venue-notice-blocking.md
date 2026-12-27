# Venue privacy notice: the blocking period

A venue that runs OpenCovers in Spain is the controller of its guests' data. The engine blocks erased data before it destroys it ([ADR-0045](adr/0045-erased-data-is-blocked-before-it-is-destroyed.md), LOPDGDD art. 32). Say so in your own privacy notice, which you write and host and whose address you give in **Settings → Online booking**. The engine puts that address in the footer of every guest email ([C116](contract/conformance.md)).

This page is a starting text for one section of that notice, in Spanish because the guests are. It is provisional. It was written from the law and the AEPD guidance, with no professional review, and it is not legal advice. Read it against your own record of processing activities and change what does not fit.

## What to set first

- **The period.** In **Settings → General → Blocking period**, an admin sets the years the engine keeps erased data sealed: from 1 to 6, 3 by default. Write the same number in the text below. When you change it, change the notice too. A change applies to data blocked after it. What is already sealed keeps its date.
- **When the period to keep a guest ends.** **Settings → General → Guest data** sets the days. They count from the guest's last visit, and a cancelled booking is not a visit. If a guest cancelled all of theirs, the days count from the day they made the first one, not from the day it was for ([ADR-0064](adr/0064-a-cancelled-booking-is-not-a-visit.md)). To change the day of a guest who has not come for a long time, move the booking. If you cancel it, their record and the name on that booking can be cleared within the hour.
- **The instance.** The text assumes `BLOCKING` is on, which is the default. A venue on an instance that turned it off, or on the hosted demo, keeps no sealed copy and must not use this section.
- **The people.** The engine returns no sealed value through the API, an app or an agent. Only an operator command opens it, with a private key that is not on the server, a venue and the reference of a request. On a hosted instance the operator runs it for you. Name who that is in your record.

## Text

Replace what is in `[brackets]`. Put it under the section on how long you keep data and on the rights of the guest.

```text
Supresión y bloqueo de tus datos

Cuando nos pides que borremos tus datos, cuando los rectificamos o cuando se cumple el plazo durante el que los conservamos, no los destruimos al instante. La ley (artículo 32 de la Ley Orgánica 3/2018, de Protección de Datos Personales y garantía de los derechos digitales) nos obliga a bloquearlos primero.

Bloquear significa guardarlos aparte, cifrados, con medidas técnicas que impiden que nadie del restaurante los vea ni los use. Solo se pueden entregar a los jueces y tribunales, al Ministerio Fiscal y a las autoridades competentes, entre ellas la Agencia Española de Protección de Datos, para atender las responsabilidades que puedan derivarse del tratamiento.

Conservamos los datos bloqueados [3] años desde el momento del bloqueo. Pasado ese plazo los destruimos. Si te hemos dicho que hemos suprimido tus datos, te indicamos la fecha hasta la que se conserva la copia bloqueada.

Qué guardamos bloqueado: los datos de tu reserva o de tu entrada en la lista de espera tal como estaban (nombre, contacto, idioma, notas y, si los diste, alergias o dietas), y los valores anteriores de la nota y de las alergias cuando se cambian.

Qué no hacemos: no usamos los datos bloqueados para nada más, y la aplicación no los vuelve a mostrar.
```

## Why each sentence is there

- **Block first.** LOPDGDD art. 32.1 asks a controller to block data when it rectifies or erases it. The AEPD legal report [0148/2019](https://www.aepd.es/documento/2019-0148.pdf) applies it to erasure on request and to deletion the controller does by itself, such as at the end of a retention period.
- **Who may ask.** Art. 32.2: blocked data can be made available only to judges and courts, the public prosecutor and the competent authorities, and only to answer for liabilities of the processing.
- **How long.** Art. 32.3: while those liabilities can be claimed, then destruction. The period is yours, set in your record of processing activities. The engine's default of three years follows [ADR-0045](adr/0045-erased-data-is-blocked-before-it-is-destroyed.md), decision 4.
- **Allergies.** Health data is sealed like the rest (ADR-0045, decision 8). If your venue does not turn the allergy field on, drop that part of the sentence.
- **The date.** The erasure answer carries `blockedUntil`, the date the sealed copy will be destroyed, so you can give it to the guest who asked.

## What this page does not do

It does not write your whole notice. It does not say who the controller is, which legal basis you use, who your processors are or how a guest reaches you. The engine's guest email footer holds the first layer, and your notice holds the rest. It does not replace a decision of yours about how long you must keep data.
