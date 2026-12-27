# ADR-0060: A mail that fails is sent later

- Status: Accepted (owner, 2026-12-25: the five decisions of the summary, as written). [Completed on 2026-12-25](#completed-in-the-first-delivery) with the contract, C146 to C154. The second delivery built the table, and nothing writes to it yet
- Date: 2026-12-25
- Deciders: David Cabeza (owner)

The summary is in Spanish because the owner decided from it. The rest is for whoever builds it.

## Resumen para el dueño

Hoy, si el correo de una reserva falla, se pierde y nadie se entera. Pasa cuando falla Resend, la empresa que envía los correos, o cuando el servidor se apaga en mal momento. No sabemos cuántos son, porque no se cuentan.

**La propuesta.** Al guardar la reserva se apunta que le debemos un correo. Si no sale, el sistema lo intenta otra vez, con los datos que la reserva tenga entonces. Si al final no sale, el equipo lo ve en la aplicación.

Recomiendo estas cinco cosas. Cada una lleva el riesgo que aceptas.

1. **Construirlo.** Son cuatro entregas, y tú revisas y fusionas cada una. Antes te pediremos permiso para una prueba con la clave de Resend.
   *Riesgo:* una tabla nueva en la base de datos. Si hay que volver a la versión anterior, los correos pendientes no salen. Insistir solo unos minutos sale más barato, pero un reinicio pierde el correo.
2. **Guardar solo de qué reserva es el correo**, sin nombre, dirección ni texto. Si alguien pide que borremos sus datos, lo pendiente no sale.
   *Riesgo:* quien cancela y pide el borrado enseguida puede quedarse sin el correo de cancelación. Un correo que ya está saliendo no se puede parar.
3. **Insistir 20 horas**, y no confirmar una reserva que ya ha terminado. Paramos ahí porque Resend solo detecta un correo repetido durante 24 horas.
   *Riesgo:* el correo puede llegar horas tarde o no llegar. En dos casos raros llega dos veces: Resend lo envía pero nos dice que ha fallado, o el restaurante cambia de cuenta de Resend cuando aún no sabemos si un correo salió.
4. **Incluir** la confirmación, el cambio, la cancelación y los dos avisos al restaurante: reserva nueva y cancelación de un cliente.
   *Riesgo:* tres correos se pueden seguir perdiendo sin aviso: el del enlace para gestionar la reserva cuando se vuelve a pedir, el de la lista de espera y el de entrar en la demo.
5. **Avisar al equipo y a quien lleva el servidor.** La aplicación muestra los correos con 30 minutos de retraso, los que no saldrán y los que no sabemos si salieron, también los de reservas canceladas y los pendientes de una copia de seguridad recuperada. Si hay correos parados, salta una alarma para quien lleva el servidor.
   *Riesgo:* si nadie abre la aplicación, nadie ve la lista. La alarma necesita un servicio externo que la mire, y el de la demo puede tardar unas 8 horas. Si un restaurante pone mal su clave de Resend, suena para todo el servidor. Si un correo sale y acaba en spam o en una dirección equivocada, nadie se entera. Con los correos del restaurante apagados o sin confirmar no se envía ni se avisa, como hoy.

Para aprobarla basta con «sí a las cinco», o el número y el cambio.

## Context

### What happens today

- A write commits, and then `app.ts` calls `notifyReservation` (`lib/notifications.ts`) without waiting for it. Only that call knows that a mail is due.
- `deliver` (`lib/mailer.ts`) tries again only when no answer comes or the key is still in flight, three requests in all, about 30 seconds. An error answer (`429`, `500`, `403`) and a connection that is refused or cut fail at once.
- The mail is lost when all of that fails, when the process is killed, and when it is still in flight 20 seconds after a stop signal ([ADR-0056](0056-time-limits-and-safe-errors.md), [ADR-0057](0057-readiness-and-graceful-shutdown.md)). The trace is a line in the log.
- `sent_emails` records reservation, kind and version after Resend accepts the mail. For the mails with a limit it does so before the request ([ADR-0038](0038-the-config-says-which-mail-account-sends.md), amendment). It holds no address. Nothing says that a mail was due and did not leave.
- The link in the confirmation of an online booking exists in clear only in the memory of that request. The database has its hash ([ADR-0017](0017-booking-widget-and-self-service-link.md)).

### What Resend offers

Read on 2026-12-25 in [idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys), [errors](https://resend.com/docs/api-reference/errors) and [usage limits](https://resend.com/docs/api-reference/rate-limit):

- `POST /emails` takes an `Idempotency-Key` of up to 256 characters, kept for **24 hours**. The same key and body get the first answer again and send nothing.
- The same key with another body gets `409 invalid_idempotent_request`. A key whose request has not ended gets `409 concurrent_idempotent_requests`.
- The default limit is 10 requests a second for the whole team. Over it the answer is `429`, with `retry-after`.
- `400` and `422` say that a field of the request is wrong. A malformed API key and an unknown one get `401`, with the message `API key is invalid`. A wrong field and a wrong key carry the same `name`, `validation_error`.
- The documentation does not say whether a request that failed uses up its key. In [the test against Resend](#how-to-build-it) no refusal did. The rules below hold either way.

## Decision

### 1. What is stored

One new table, `email_outbox`, with at most one row per reservation and recipient. The row says that a mail is due. It holds no name, address, subject, text, link or Resend API key. Each attempt reads those from the reservation and the venue and builds the mail then.

| Column | Meaning |
| --- | --- |
| `reservation_id`, `recipient` | Primary key. `recipient` is `guest` or `venue`. |
| `venue_id` | The venue. |
| `kind`, `version` | `confirmation` or `cancellation` for the guest, `notice` or `cancellation_notice` for the venue, and the reservation version of the write that asked for it. |
| `first` | The guest has had no confirmation of this booking yet. |
| `state` | `pending`, `failed` (it did not leave) or `uncertain` (we cannot tell). |
| `mail_key` | A random UUID, the `Idempotency-Key` of the next request. It names no one. |
| `in_doubt` | A request with this key may have left. |
| `claim` | A random UUID, new each time a worker takes the row. |
| `attempts`, `last_error` | How many attempts were made, and why the last one did not end well: `no_answer`, `on_hold`, `restored`, or the HTTP status and error name. Never Resend's message, which can quote the mail. |
| `next_attempt_at`, `expires_at`, `created_at`, `finished_at` | When it is due, when we stop, when it was asked for, and when it stopped being `pending`. |

How long a row lives:

- **Accepted by Resend:** the row is deleted in the transaction that writes `sent_emails`.
- **Pending:** until `expires_at`, 20 hours after `created_at`.
- **`failed` or `uncertain`:** until the team marks it as done, or until the booking has ended and 24 hours have passed since `finished_at`. A new step of `runRetention` (`lib/retention.ts`) then deletes it, for the whole instance.

**A row is deleted without a warning in four cases only:** Resend accepted the mail, a newer mail took its place, the booking was erased, or the mail has no purpose left (the guest came, or the booking is cancelled). In every other case it stays as `failed` or `uncertain`, and the team sees it.

The reservation id is still a reference to a person while the booking holds one, as in `sent_emails`. The address is never in the row, so the venue's `retentionDays` ([ADR-0037](0037-a-venue-sets-how-long-it-keeps-guest-data.md)) governs it where it is, on the reservation.

### 2. Which mails enter

| Mail | Enters | Why |
| --- | --- | --- |
| Confirmation, new or after a change | Yes | The guest expects it, and nobody is told when it is missing. |
| Cancellation | Yes | The same. |
| The venue's notices, `notice` and `cancellation_notice` | Yes | The venue learns of a booking or a cancellation this way when nobody is looking at the agenda. |
| `self_service_link`, on a repeated create or a staff reissue | No | The same answer shows the link on the screen. |
| `self_service_link_resend`, the lost link | No | The guest can ask again after 15 minutes. |
| Waitlist join | No | The leave link is on the screen. The entry does not store the language ([ADR-0024](0024-guest-email-language.md)), so a later send would need one more column. |
| The demo's sign-in link | No | It expires, and the person is waiting for it and can ask again. |

The mails left out keep today's behavior, the three requests of ADR-0056 included.

### 3. The write

`createReservation`, `modifyReservation` and `cancelReservation` (`lib/reservations.ts`) write the row in their own transaction, after the idempotency key and before `appendEvents`, which stays last ([ADR-0026](0026-event-commit-order.md)). A write that rolls back leaves no row. A repeat of an idempotency key writes none.

**The caller asks for the mail.** The three functions, `walkIn` and `seatWaitlist` take an optional `mail` argument, and without it they write no row. Only the HTTP routes that call `notifyReservation` today pass it. The demo's sample bookings come from `demo/provision.ts`, which calls the same functions and passes nothing, for a new sandbox and for "Reset my demo". So the sample data sends nothing, as today, although the sandbox has mail on and the visitor's address for notices.

With `mail`, the row is written when all of these hold, judged inside the transaction:

- The venue's mail is effective ([ADR-0041](0041-guest-emails-on-by-default.md)). If the venue chose `on` and no account can send, the row is still written and waits on hold, so the team is told.
- The recipient is an address, and `mayEmail` allows it.
- `notifyGuest` is not `false`, and the booking is not erased.
- For a confirmation or a notice, the booking has not ended.

Turning mail on later sends nothing for earlier bookings.

**A newer mail replaces the older one.** The primary key makes the write an upsert: every column starts again, except that a confirmation keeps `first` when the row it replaces had it. A create sets `first`. If the replaced row was `in_doubt`, its mail may have left, so `sent_emails` gets its row and it counts for the limit below.

**The guest's own changes** keep their limit of 3 mails, 15 minutes apart (C61). `claimGuestModify` goes away: the modify counts, under the reservation's row lock, the confirmations after the first version in `sent_emails` and in the row here. Past the limit the write asks for no mail, and a row that was already waiting stays.

### 4. The attempt

After the commit, the request that wrote the row makes the first attempt, as today. The row is born with `next_attempt_at` two minutes ahead, so nobody else takes it meanwhile. If the process dies, the row is due two minutes later.

A timer in `index.ts` starts a pass every 5 seconds, unless one is still running. A pass takes up to 10 due rows, two at a time. It claims each one as `claimEndpoint` does in `lib/webhooks.ts`: one statement with `FOR UPDATE SKIP LOCKED` that writes a new `claim` and moves `next_attempt_at` two minutes ahead. An attempt takes about a minute at most.

An attempt has three steps, and no transaction stays open during a request. Every time limit here is judged by the database's clock.

**Prepare**, in one transaction. The first line that applies wins:

| The booking or the venue | What happens |
| --- | --- |
| The row is gone, or its `claim` is not ours | Stop. |
| Erased | Delete the row. |
| `sent_emails` has a row of one of the recipient's two kinds with this version or a later one | Delete the row. |
| `attended`, or `cancelled` with a confirmation or a notice waiting | Delete the row. |
| `expires_at` has passed | Give up (section 6). |
| A confirmation or a notice, and the booking has ended or is a `no_show` | Give up. |
| The venue chose `off`, the recipient is no longer an address, or `mayEmail` refuses it | Give up. |
| Mail is not effective or has no sender, for another reason | On hold: `last_error` is `on_hold`, and it waits 15 minutes. It counts as no attempt. |
| None of these | Remember whether the row was `in_doubt`, set it, and add 1 to `attempts`. Then send. |

The end of the booking is read here and not stored, so a booking that staff move earlier takes its waiting confirmation with it.

**Send.** The content is the booking as it is now, and the calendar file carries its current version. With `first`, the text is that of a new confirmation. If the widget made the booking, it also carries the link. The first attempt has the original link in memory. Any other attempt adds one with `addLink` in the prepare step, which leaves the guest's own link working. The database still holds hashes only.

`deliver` keeps the rules of ADR-0056: 10 seconds for each request, and up to three requests with the same key and body while no answer comes. If Resend refuses the calendar file with a `400` or `422`, the same attempt sends the mail without it, under the key plus `/no-attachments`, as today. No column remembers this: Resend refuses the same file each time, so each attempt finds out again.

**Before every request, those included, the process looks at the row again.** One statement checks that the `claim` is still ours, that `expires_at` has not passed and, for a confirmation or a notice, that the booking has not ended. If not, nothing is sent. So a process that was frozen, even for hours, finds the row erased, replaced or taken when it wakes, and stops. A request that starts right after that look cannot be recalled.

**Record**, in one transaction. A `200` counts while the row still has that `mail_key`. The other answers count only while the `claim` is ours.

| Resend says | What it means | What we do |
| --- | --- | --- |
| `200` | It left. | Write `sent_emails` and delete the row. |
| `409 invalid_idempotent_request` | A request with this key arrived before, with other content. We cannot tell whether it left. | Give up as `uncertain`. |
| Nothing after three requests, a cut connection, or `409 concurrent_idempotent_requests` | It may have left. | Keep the key, `in_doubt`. Wait. |
| `400` or `422` to a mail without its file, unless the message names the `from` field or the API key | It will never be accepted. An address like `ana@gmail` ends here. | Give up now. It ends as `failed` or `uncertain` by [rule 2 of the first delivery](#completed-in-the-first-delivery). |
| Any other error, a `401` included, the row was not in doubt before, and every request of this attempt got an answer | It did not leave. | New `mail_key`, not in doubt. Wait. |
| Any other error | An earlier request may have left. | Keep the key, `in_doubt`. Wait. |

**The status decides, and the `name` only tells the two `409` apart.** A `401` means that the account is wrong, not the mail, so it counts as "any other error". So does a `400` or `422` whose message names the `from` field or the API key: for those two the message decides, and not the `name`. The `name` cannot tell them apart: Resend answers `validation_error` to a wrong `to`, a wrong `from` and a wrong key alike. Code that gives up on that `name` would drop every mail of a venue whose key is wrong.

**Only a `200` ends a mail as sent.** (`sent_emails` also gets the row of a replaced mail in doubt, for the limit of section 3. A newer mail is already due there.) The key is random and new for each mail, so that `200` can only be about this mail, after a restore too. A process that dies in the middle has already written `in_doubt`, so it falls under "nothing". A `200` is recorded in `sent_emails` even if the row is gone. A link added for an attempt that did not leave (an error out of doubt, or a `409 invalid_idempotent_request`) is deleted. Any other stays, because the guest may have it.

The waits after each attempt are 10 seconds, 1 minute, 5 minutes, 15 minutes, 1 hour, and then 2 hours each time. A longer `retry-after` wins, and no wait goes past `expires_at`. That is about 15 attempts in 20 hours.

### 5. What can still go wrong

- **Twice.** Resend sends the mail and answers an error. The next request has a new key, so the guest gets two. If we stop before the next request, the list says that the mail did not leave.
- **Twice.** The venue changes its Resend account while a mail is in doubt. The new account does not know the key.
- **Lost, and told.** An outage longer than 20 hours, a booking that ends first, an address that Resend refuses, or mail turned off while one waits.
- **In doubt, and told.** The list can say "we do not know" about a mail that did arrive. It happens when three requests in a row get no answer, or the process dies, and the next attempt carries other content, such as another link.
- **Not seen.** Resend accepts a mail and the inbox rejects it or files it as spam, or the address belongs to someone else. We do not read Resend's delivery reports.
- **Already on its way.** The booking is erased or ends after the last look at the row and before Resend has the request. That is at most 10 seconds, unless the process freezes in that very instant. Closing it would hold a lock on the booking during the request, and an erasure would wait for Resend.

We checked sections 3 to 8 with a throwaway model, posted on the pull request. Two copies of the API take single steps, mixed with every failure of Resend, killed and frozen processes, changes, cancellations, a no-show, an erasure, the end of the booking, 20 hours, mail turned off, a new Resend account, and a backup restored. It visits every state up to a number of steps for each story, and random histories of 60 steps with everything mixed. It found no mail to an erased guest except in the last case above, no mail sent twice except in the first two, no loss without a warning, and none recorded as sent that did not leave. The first draft of this record fails in the same model, in the ways its review described. The model does not cover the demo, mails on hold, the alarm, a step back to an earlier release, or a request that waits until Resend forgets its key. It is not a test against Resend.

### 6. When we stop, and who is told

Giving up writes `finished_at` and turns the row `uncertain` if it is `in_doubt`, else `failed`. A refused mail follows [rule 2 of the first delivery](#completed-in-the-first-delivery) instead. No request starts after `expires_at`. The 4 hours up to Resend's 24 are the margin for a paused machine.

**The team.** `GET /v1/venues/{venueId}/undelivered-emails` lists the venue's rows that are `failed`, `uncertain`, or `pending` for 30 minutes or more. It judges by age alone, so it needs no worker to be alive. Each entry has the reservation's id, date, time, party size and status, `recipient`, `kind`, `state` (`late`, `on_hold`, `failed` or `uncertain`) and `since`, which is `created_at`. It has no name and no contact: the app opens the booking for that. Any role reads it.

- The staff app shows a strip on every screen while the list is not empty, the Service screen included: "2 correos no han salido". A tap opens the list. It must not depend on the day or the filter of the screen, because the Service screen leaves cancelled bookings out, and a guest who never got the cancellation turns up.
- It covers both recipients, so a notice that the restaurant did not get is there too.
- `on_hold` reads "Los correos están parados" and points to the mail settings.
- A `failed` or `uncertain` entry has a "Hecho" button, for when someone has phoned the guest. `POST /v1/venues/{venueId}/undelivered-emails/done` with a `write` role and an idempotency key deletes the row. It does not touch the reservation or its version. A newer mail also takes the entry away.

**The operator.** `GET /health/mail` answers `503` while some row of the instance is `pending` and either

- it was asked for 30 minutes ago or more and is not on hold, or
- its `next_attempt_at` passed 30 minutes ago or more, on hold or not: nobody is taking the rows.

Else it answers `200`. The body is only `{"ok"}`, as in `/health/retention`, and the answer is kept for 30 seconds. It reads the table and not the worker's memory, so it rings when the worker has stopped. A refused address is `failed` at once and never rings. A mail on hold is for the restaurant to solve, and its team sees it.

An alarm needs something that reads it. `docs/instalar.md` (step 23), `docs/deploy.md`, `docs/hardening.md` and the uptime workflow gain the address. That workflow's median gap has been about 8 hours, so on the demo the operator can learn it that late. Each failed attempt logs the venue id, the kind and `last_error`, and nothing else.

### 7. If the booking changes, is cancelled or is erased first

| Meanwhile | The guest's mail | The venue's mail |
| --- | --- | --- |
| Date, time or party changes | One mail with the new data replaces the old one. It is a first confirmation, with its link, if the old one was (`first`, section 3). | The notice stays and tells the new data. |
| The same, with `notifyGuest: false` or past the guest's limit | The waiting mail stays and tells the new data. | The same. |
| Staff cancel | The cancellation replaces it. | The notice is deleted. |
| The guest cancels | The cancellation replaces it. | `cancellation_notice` replaces it. |
| Seated | It still goes, with no new link. | It still goes. |
| Attended | It is deleted. | It is deleted. |
| No-show | It is given up, and the team sees it: perhaps the guest never knew. | The same. |
| Moved earlier with `notifyGuest: false`, and the new time ends first | It is given up at the new end. | The same. |
| Erased, on request or by retention | It is deleted. No mail says so. | It is deleted. |

A mail whose request has already started cannot be recalled. It can arrive next to the newer one, as today. The calendar file has a sequence number, so the calendar keeps the newer.

**Erasure.** `eraseReservations` (`lib/venue.ts`) deletes the rows in its own transaction, so erasure on request and retention both do it. There is nothing to seal in them ([ADR-0045](0045-erased-data-is-blocked-before-it-is-destroyed.md)): the address was only on the reservation, which is sealed as today. The erasure's answer does not change. Every request looks at the row first, so only one that has already started is out of reach (section 5). What Resend keeps of a sent mail stays outside this record, as in ADR-0045.

### 8. Several APIs, a stop, a step back and a backup

**Several copies of the API.** The claim lets one copy take each row, and a copy that lost its claim neither sends nor records an error over the new one. If two ever send the same mail, they use the same key and Resend sends one.

**Stopping.** `leave` in `index.ts` clears the timer and passes `stopping`, as for webhooks. The request in flight ends and no other starts, not even the second of three. If the 20 seconds of ADR-0057 run out, the mail is taken up again after two minutes instead of being lost.

**Going back to an earlier release.** The migration only adds a table, and the earlier code never reads it. So this migration alone does not call for the restore that `docs/deploy.md` asks for. Mails waiting at that moment do not leave, as before this change. Both foreign keys cascade, so the demo purge of the earlier code keeps working. When the instance comes forward again, the prepare step drops what was erased or cancelled and what the earlier code already sent. What expired meanwhile appears in the list of section 6.

**Backups.** A dump holds the rows, with no address in them. A restored database can hold a mail that has since left, or one for a person erased after the dump, and the API must run before the erasures can be repeated. So `scripts/restore.sh` marks every `pending` row `uncertain`, with `last_error` `restored`, before it reports success, and does nothing if the dump has no such table. The manual restore in `docs/hardening.md` gains the same statement. (Since 2026-12-27 that manual restore runs the script, so the statement is only there.) Nothing old leaves by itself, and the list of section 6 says which bookings to check. As the restore steps already say, the venue uses the database only after the erasures are repeated.

A change made after the restore can repeat a version number that a lost change had already used. With a key made from the version, Resend would take the new mail for the old one, and we would record it as sent. The random `mail_key` rules that out.

### 9. The migration, described

One migration from `pnpm db:generate`. It creates `email_outbox` and changes no existing table or row.

- Primary key on `reservation_id` and `recipient`. Foreign keys to `reservations` and `venues`, both `ON DELETE CASCADE`.
- Checks: the values of `recipient` and `state`; that `kind` belongs to `recipient`; that `finished_at` is null exactly while `pending`; and that `expires_at` is at most 20 hours after `created_at`, so no code can keep a mail waiting longer than Resend remembers it.
- Two partial indexes: `next_attempt_at` where `pending`, and `finished_at` where not.

It fills nothing in. Mails lost before it are not sent. Creating the foreign keys locks `reservations` and `venues` against writes for a moment, and the migration already runs with the API stopped.

## How it fits the other records

| Record | Effect |
| --- | --- |
| [ADR-0017](0017-booking-widget-and-self-service-link.md) | Kept: only hashes are stored. Changed: a confirmation that leaves late carries an added link, not the first one. |
| [ADR-0022](0022-hosted-demo-sandbox.md) | A sandbox still mails only its owner. Its sample data asks for no mail, on a new sandbox and on a reset (section 3). The purge takes the rows by cascade. |
| [ADR-0024](0024-guest-email-language.md) | The language is read from the reservation at each attempt. Erasure clears it with the row. |
| [ADR-0025](0025-wallet-passes.md) | It rejected an outbox for wallet passes because the event feed has what a pass needs. A mail needs what the feed lacks: `notifyGuest`, the guest's limit and the mail setting at the time. Three functions change, and `appendEvents` stays last. |
| [ADR-0036](0036-the-guest-is-told-who-the-controller-is.md) | A late mail names the controller as it is when it leaves. No new data, purpose or recipient appears, so we infer that the privacy texts do not change. No lawyer reviewed that. |
| [ADR-0038](0038-the-config-says-which-mail-account-sends.md) | `sent_emails` keeps its meaning, except that it also counts a replaced mail in doubt (section 3). C112 changes where it says that a mail with no account is dropped and that a refused attempt uses up the limits. |
| [ADR-0041](0041-guest-emails-on-by-default.md) | `off` gives up what waits, and the team sees it. A confirmation of identity that went stale holds it, the team sees that too, and it leaves if an admin confirms in time. |
| [ADR-0047](0047-a-venue-exports-everything-it-holds.md) | `EXPORT_PLAN` lists the table as excluded: it is the engine's queue. `sentEmails` does not change. |
| [ADR-0054](0054-migrate-the-server-to-rust.md) | One more piece to port. Both servers can share the table through the claim. |
| [ADR-0055](0055-encrypt-venue-resend-keys.md) | The row never holds the Resend key. It is opened at each attempt, so a rotated key works. One that nothing opens leaves the mail on hold, and the venue is told. |
| [ADR-0056](0056-time-limits-and-safe-errors.md) | The 10 seconds stay. The three requests in a row stay, as one attempt, and section 4 adds the waits after them. The key of these mails is now random. This is the outbox it left for later. |
| [ADR-0057](0057-readiness-and-graceful-shutdown.md) | One more timer to stop. A mail cut by a stop is no longer lost. |

## How to build it

**Before anything else, the test against Resend.** It needs the owner's permission to use a key. With Resend's own test address, note the exact answer to a wrong `to`, a wrong `from` and a wrong key, and whether each uses up its idempotency key. Section 4 holds whatever the last answer is. If Resend words a wrong `to` and a wrong `from` alike, both end as `failed` at once. The first delivery writes the results in this record.

**Results of the test against Resend, run by the owner on 2026-12-25.** `<address>` stands for the sample address in the message.

| What is sent | Status | `name` | `message` | Does it use up the idempotency key? |
| --- | --- | --- | --- | --- |
| A wrong `to` | `422` | `validation_error` | ``Invalid `to` field. The email address needs to follow the `<address>` or `Name <address>` format.`` | No |
| A wrong `from` | `422` | `validation_error` | The same, with ``Invalid `from` field.`` | No |
| A malformed API key | `401` | `validation_error` | `API key is invalid` | No |
| A well-formed API key that does not exist | `401` | `validation_error` | `API key is invalid` | No |
| The same mail and the same idempotency key again | `200` | | | It sends nothing again |
| The same idempotency key with another text | `409` | `invalid_idempotent_request` | | |

"No" means that the same idempotency key, with the mail corrected, then got `200`. The message names the field, so section 4 can tell a wrong `to` from a wrong `from`. The test did not cover a refused calendar file, a `429` or a `500`.

Then four pull requests. The owner reviews and merges each one. The second and the third touch migrations, erasure and guest mail.

1. **The contract.** New cases as GAP for sections 3 to 7. Amend C4, C49, C61 and C112. `openapi.yaml` gains the two routes of section 6 and the capability `reportsUndeliveredEmail` ([ADR-0029](0029-contract-rules-for-writes.md), rule (d)) as planned entries.
2. **The table.** The migration, the deletion in `eraseReservations`, the retention step, `EXPORT_PLAN`, `restore.sh` and the manual restore. A query in `scripts/invariants` finds a row whose reservation is erased. It is `drill: warn`, because a step back can leave one. Nothing writes to the table yet.
3. **The writes, the worker and the alarm.** Sections 3 to 5, `/health/mail`, the Caddyfile path, the uptime workflow, the guides and the log line. The worker does not run without its alarm. `notifyReservation` becomes the attempt. The table goes in `GUARDED` of `test/lock-order.ts` under `row:reservations`: the prepare and record steps lock the reservation first, and the claim and the retention step use `SKIP LOCKED`. Run `pnpm bench` before and after, because every booking writes one or two rows more. The entry in `docs/known-gaps.md` shrinks to the mails left out.
4. **What the team sees.** The two routes, the capability, the strip and the list in the staff app, the demo template (ADR-0022) and `apps/site/status.json`. The template gets one entry, written straight as `failed`: a row that was given up is never sent. The contract version goes up.

The release that carries the third also carries the fourth, or mails would fail with only the operator told.

The third is done when tests show each of these, with the stand-in provider of `test/mail-limit.test.ts`:

- The process is killed before the request, after it, and before the record. One mail leaves, or the row ends as `uncertain`.
- Two copies of the API run on one database. One mail leaves.
- Every sequence of outcomes of section 4 gives the result that section 5 allows.
- Each row of section 7 holds, the erasure while the request is in flight included.
- A process frozen after the prepare step, with the booking erased, replaced or ended meanwhile, sends nothing when it wakes. The same between two of the three requests.
- After a restore, a change that repeats a version number sends its mail.
- A new sandbox and a reset one leave no `pending` row, and the provider gets no request.
- A refused address leaves `/health/mail` at `200`. With the worker stopped and a row waiting, it answers `503` after 30 minutes. So it does with a mail on hold that nobody takes.
- The row, the log and `/health/mail` hold no name, address or link.

## Completed in the first delivery

Date: 2026-12-25. The last review of this record left three rules to complete before any code uses them, and the contract needed a fourth. The summary and the five decisions do not change. Where this section and sections 1 to 8 differ, this section holds.

1. **"Hecho" names the mail it closes.** An entry of the list carries the `version` of its row, and `done` takes `{ reservationId, recipient, version }`. It deletes only a `failed` or `uncertain` row with that version. The row is reused, so without the version a tap on an old entry could delete a newer warning that nobody has seen (C153).
2. **A refused address ends as `failed`.** The prepare step sets `in_doubt` before the request, so section 4 read to the letter would end it as `uncertain`. A `400` or `422` that gives up ends as `failed` when the row was not in doubt before this attempt and every request of the attempt got an answer. Else it ends as `uncertain` (C148).
3. **A cancel always stops the confirmation that waits.** `cancelReservation` deletes a waiting `confirmation` and a waiting `notice` in its own transaction, whether or not it writes a new mail. With mail off nothing replaces the row, and a confirmation could still leave for a cancelled booking. If the deleted row was `in_doubt`, which includes a request on its way, its mail may have left. The same transaction then writes its `sent_emails` row, as section 3 does for a replaced mail. So the mail is remembered, counts for the guest's limit and is not sent again. A `200` that arrives later finds that row and adds none (C151).
4. **What `done` answers.** `200` with the list as it is after the write. If no row has that version, it deletes nothing and answers the same. If the row is still `pending`, it fails with `invalid_transition` (`409`). There is no new error code (C153).

**More cases contradict this record than the four it names.** C43 and C47 leave no place for the link of a late confirmation. C90 says that `notifyGuest: false` sends nothing, and section 7 lets a mail that already waited leave. C97 lists the capabilities. The four are amended too. C51 counts up to 4 working links. Its text stays, and C47 holds the exception. Every amendment binds only an instance that says `reportsUndeliveredEmail`, so an implementation that conforms today and does not say it still conforms.

**Tests that the third delivery must have.** A case at a URL (ADR-0054) cannot check these rules. They are about how the work is done, need one part of the server stopped, or wait for a limit of the database's clock. The delivery is not done without a test of each name:

| Test | What it shows |
| --- | --- |
| `mail alarm: rings with the sending part stopped` | With no worker, `/health/mail` answers `503` once a row is 30 minutes overdue, on hold or not. It reads the table and not the worker's memory. |
| `mail row: saved with the booking or not at all` | The row is written in the transaction of the booking, after the idempotency key and before the events. A rollback leaves none. |
| `mail row: holds no guest data` | No name, address, subject, text, link or key is in the row, and `last_error` never holds Resend's message. |
| `mail pass: ten rows, two at a time, one pass at once` | A pass starts every 5 seconds unless one is running, and takes no more than that. |
| `mail claim: one copy holds a row for two minutes` | Another copy skips a taken row, takes it after two minutes, and the first one then neither sends nor records an error. |
| `mail time: each limit on both sides of its instant` | Each wait, the 30 minutes, the 20 hours and the end of the booking. A `retry-after` of 48 hours does not keep a mail waiting past the 20 hours. The clock of the contract kit does not move PostgreSQL's, so the test writes older times in the database. The fourth delivery adds the 30 minutes of the list. |
| `mail clock: the database judges every limit` | The same limits hold when the server's clock is wrong. |
| `mail transaction: none is open during a request` | No transaction and no row lock is held while Resend has not answered. |

## Consequences

- A failure of Resend, a restart or a killed process no longer loses a confirmation, a cancellation or a notice. If one still cannot leave, the team sees it in the app, whichever booking it is.
- A guest whose first attempt fails gets the mail later, with the booking as it is then. A mail can arrive hours after the booking.
- Every booking and every change reads the mail settings and writes one or two rows inside its transaction, and two short transactions follow. The cost is not measured.
- A late confirmation can leave the booking with more than one working link. All of them end with a guest's cancel and with erasure, and expire 48 hours after the booking.
- One venue with a wrong Resend key keeps `/health/mail` at `503` for the whole instance. The log names the venue. A wrong address does not.
- A warning stays until someone marks it as done or the booking has passed, so a team that never opens the app never sees it.

## Alternatives considered

- **Do nothing.** It costs nothing, and it is bearable while nobody depends on the mail. With a real venue, a guest without a confirmation calls or does not come, and nobody knows why.
- **The simplest one: keep trying in memory for some minutes.** A small change to `deliver`, with no migration and no stored data. It would cover the short failures that are not retried today, `429` and `500`. It loses the mail on every restart or crash, which is the other part of the gap, and a wait in memory holds the shutdown until its 20 seconds run out. If the owner says no to the table, this is what to build.
- **Look for bookings with no row in `sent_emails`.** No table either. But a missing row also means that mail was off, that staff chose not to notify or that the guest was past the limit. The search would send mails nobody asked for.
- **Read the event feed with a cursor**, as webhooks do. The feed does not say which changes ask for a mail (see ADR-0025 above).
- **A state column in `sent_emails`.** The earlier release reads any row there as sent, so going back would drop those mails, and the limits would count mails that never left.
- **Store the finished mail.** The body would be identical each time, which is what Resend's key expects. It would also be a second copy of the address and a working link in clear, to be erased, sealed and kept out of dumps.
- **Derive the link from a server key**, to build the same mail again. The owner rejected it in ADR-0017 (Q4).
- **A key made from the booking and its version**, as today. After a restore the same version can carry other data, and Resend takes the new mail for the old one.
- **Count a repeated key with other content as sent.** It is true most of the time. When it is not, the mail is lost in silence, so the team is told that we do not know.
- **A field on each booking** instead of a list. It is not seen for a cancelled booking on the Service screen, nor for another day, and every read of the agenda would pay for it.
- **Keep trying after 24 hours.** Resend no longer recognises the key, so a mail in doubt could be sent twice.
