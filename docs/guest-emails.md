# Guest emails

Moved from the roadmap. A reference to a "Phase" points to the numbered phase list the roadmap used until 2026-11-23, which stays in the file's history.

A reservation product sends a guest a set of emails over the life of a booking. The table lists each one, what sends it, and where OpenCovers stands. A row that is not built is open work. Every built email is off until the venue chooses email on, or confirms the default. Built ([ADR-0041](adr/0041-guest-emails-on-by-default.md), C115): a venue that never chose is on `default` and sends once it has a sender, a controller name, a contact and a privacy notice URL and a venue admin has confirmed them in the staff app. A venue that sends its own guest email chooses `off`. The texts are provisional: written from the law and the AEPD guidance, with no professional review. Each says whom it is from and why the guest gets it, and the venue is responsible for what it sends. Every guest email ends with the first layer (C116): who is responsible for the data, how to reach them, why the guest gets the email, the guest's rights, the right to object and where to read more. The confirmation, its modification, the cancellation, the self-service link, its resend and the waitlist join carry it. The venue's own `notice` and the demo's sign-in link do not. The venue edits the fields it takes from (`controllerName`, `controllerContact`, `privacyNoticeUrl` and its name), not the text, and a line whose field is empty is left out. The text ships in Spanish and every other language reads it. `venue.getConfig` says in `mailSender` whose Resend account a venue's mail leaves through, or `none` (C112). A reservation email goes only to a contact that is an email address: a phone number gets none.

| Email | Sent when | Status | Depends on |
| --- | --- | --- | --- |
| Confirmation | A booking is made, on any channel. | Built. Provisional text. A booking made online carries the self-service link (ADR-0017 stage 8). One made by staff, a key or MCP has none until staff issue it. | REQ-N2. |
| Modification | The date, time, or party size changes. Staff can send `notifyGuest: false` to send none for one change. | Built. Provisional text. A guest's own changes send at most 3, 15 minutes apart. | REQ-N2. |
| Cancellation by the guest | The guest cancels with the self-service link. | Built. Provisional text. | REQ-N2. The venue also gets a notice. |
| Cancellation by the venue | Staff or a platform cancels. | Built, with the same text as a guest cancel. Provisional text. | REQ-N2. |
| Reminder | A set time before the visit. | Planned in Phase 13. The calendar file in the confirmation already sets an alarm 2 hours before. | ADR-0024 catalogs, consent enforcement, REQ-N2. |
| Reconfirmation request | A set time before the visit, to ask the guest to confirm. | Planned in Phase 12. The status exists, and staff or a platform set it by hand (C25). | A way for the guest to answer. REQ-N2. |
| Second confirmation | The guest confirms the booking again. | Planned in Phase 12, with the reconfirmation messages. | The reconfirmation request. |
| No-show notice | Staff mark the booking `no_show`. | Not planned on its own. The Phase 12 no-show charge needs it. | Phase 12 payments. REQ-N2. |
| Waitlist table ready | A table frees up for a waiting party. | Planned in Phase 11. | The widget join page and `/r/waitlist` (ADR-0021 stage 12) are built, off by default. SMS needs the Phase 13 provider interface. |
| Request received | A booking waits for staff approval. | Blocked on a decision. ADR-0017 stage 14 is deferred, and `confirmationMode: approval` is reserved. | A `pending` status, which changes REQ-B6. |
| Post-visit survey and review request | The visit is over. | Planned in Phase 13. | Granted consent. REQ-N2. |
| Waitlist join | A guest joins the public waitlist. | Built (ADR-0021 stage 11), and the widget join that triggers it (stage 12), off by default. Provisional text. | C70. |
| Self-service link | The guest asks for a new link, staff issue one, or an online create is repeated. | Built (ADR-0017 stages 8 and 12). Provisional text. A repeat sends at most 3 per booking. | REQ-N2. |
| Birthday | The guest's birthday comes near. | Blocked. | Data the product does not store (a date of birth, a guest identity across bookings) and marketing consent. See the [guest-data design rule](README.md#design-rules). |
| Welcome | A guest signs up to hear from the venue. | Blocked. | Data the product does not store (a guest identity across bookings) and marketing consent. See the [guest-data design rule](README.md#design-rules). |

Three more emails are built and go to people other than the guest: the venue's notice of a new booking, its notice of a guest's cancellation, and the sign-in link of the hosted demo.

The self-service link gives access to the booking. It is built on the widget origin (`WIDGET_ADDRESS`), so an instance that serves no widget sends none, and it goes in the guest's email only: not in the calendar file, the venue's notices or a log. The mail provider receives it as part of the message. If the sending domain tracks clicks, the provider rewrites links and sees the token when the guest taps one, so leave click tracking off.
