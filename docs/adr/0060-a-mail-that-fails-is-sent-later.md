# ADR-0060: A mail that fails is sent later

- Status: Proposed
- Date: 2026-12-25
- Deciders: David Cabeza (owner)

Nothing in this record is built. The summary is in Spanish because the owner decides from it. The rest is for whoever builds it.

## Resumen para el dueño

Hoy, si Resend falla o el servidor se apaga en mal momento, la reserva queda guardada y el correo se pierde. Nadie lo reintenta y nadie se entera. Tampoco sabemos cuántos se pierden, porque no se cuentan.

**La propuesta.** Al guardar la reserva se guarda con ella una nota: «a esta reserva le debemos un correo». Si el correo no sale, el sistema lo vuelve a intentar solo. El correo se escribe en el momento de salir, así que siempre cuenta la reserva como está entonces.

| | Decides | Recomiendo | Riesgo que aceptas |
| --- | --- | --- | --- |
| 1 | Si se construye | Sí. Lo más barato, insistir unos minutos sin guardar nada, pierde el correo si el servidor se reinicia. | Una tabla nueva en la base de datos y seis entregas de trabajo. |
| 2 | Qué datos se guardan | Ni nombre, ni dirección, ni texto: solo de qué reserva es. Si la persona pide que la borren, lo pendiente no sale. | Quien cancela y pide el borrado enseguida puede quedarse sin el correo de cancelación. Un correo que ya está saliendo no se puede parar. |
| 3 | Cuánto se insiste | 20 horas, o hasta que acabe la reserva si es antes. Resend reconoce un correo repetido durante 24. | Una avería más larga pierde el correo, pero avisando. En un caso raro llega dos veces: Resend lo acepta y nos contesta que falló. |
| 4 | Qué correos entran | Confirmación, cambio, cancelación y los dos avisos al restaurante. | Los de enlaces, lista de espera y acceso a la demo se pueden seguir perdiendo. Todos se pueden volver a pedir o tienen su enlace en pantalla. |
| 5 | Quién se entera | El equipo lo ve en la reserva a los 30 minutos, y salta la alarma de quien lleva el servidor. La nota de un correo que no salió se borra a los 30 días. | Si el correo sale y acaba en spam, nadie se entera. |

Para aprobarla basta con «sí a las cinco», o el número y el cambio.

## Context

### What happens today

- A write commits, and then `app.ts` calls `notifyReservation` (`lib/notifications.ts`) without waiting for it. Only that call knows that a mail is due.
- `deliver` (`lib/mailer.ts`) tries again only when no answer comes or the key is still in flight, three requests in all, about 30 seconds. An error answer (`429`, `500`, `403`) is never tried again.
- The mail is lost when all of that fails, when the process is killed, and when it is still in flight 20 seconds after a stop signal ([ADR-0056](0056-time-limits-and-safe-errors.md), [ADR-0057](0057-readiness-and-graceful-shutdown.md)). The trace is a line in the log.
- `sent_emails` records reservation, kind and version after Resend accepts the mail. For the mails with a limit it does so before the request ([ADR-0038](0038-the-config-says-which-mail-account-sends.md), amendment). It holds no address. Nothing says that a mail was due and did not leave.
- The link in the confirmation of an online booking exists in clear only in the memory of that request. The database has its hash ([ADR-0017](0017-booking-widget-and-self-service-link.md)).

### What Resend offers

Read on 2026-12-25 in [idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys), [errors](https://resend.com/docs/api-reference/errors) and [usage limits](https://resend.com/docs/api-reference/rate-limit):

- `POST /emails` takes an `Idempotency-Key` of up to 256 characters, kept for **24 hours**. The same key and body get the first answer again and send nothing.
- The same key with another body gets `409 invalid_idempotent_request`. A key whose request has not ended gets `409 concurrent_idempotent_requests`.
- The default limit is 10 requests a second for the whole team. Over it the answer is `429`, with `retry-after`.
- The documentation does not say whether a request that failed uses up its key. The rules below hold either way.

## Decision

### 1. What is stored

One new table, `email_outbox`, with at most one row per reservation and recipient. The row says that a mail is due. It holds no name, address, subject, text, link or Resend key. Each attempt reads those from the reservation and the venue and builds the mail then.

| Column | Meaning |
| --- | --- |
| `reservation_id`, `recipient` | Primary key. `recipient` is `guest` or `venue`. |
| `venue_id` | The venue. |
| `kind`, `version` | `confirmation` or `cancellation` for the guest, `notice` or `cancellation_notice` for the venue, and the reservation version of the write that asked for it. |
| `first` | The guest has had no confirmation of this booking yet. |
| `state` | `pending`, `failed` (it did not leave) or `uncertain` (we cannot tell). |
| `key_round`, `key_state` | Which key the next request carries, and what is known of it: `clean`, `unanswered` or `contradicted` (section 4). |
| `without_files` | Resend refused the mail with its calendar file, so it goes without it. |
| `attempts`, `last_error` | The number of requests, and `no_answer` or the HTTP status and error name of the last one. Never Resend's message, which can quote the mail. |
| `next_attempt_at`, `expires_at`, `created_at`, `finished_at` | When it is due, when we stop, when it was asked for, and when it stopped being `pending`. |

How long a row lives:

- **Accepted by Resend:** the row is deleted in the transaction that writes `sent_emails`.
- **Pending:** until `expires_at`, which is `created_at` plus 20 hours, or the end of the booking when that is still ahead and comes first.
- **`failed` or `uncertain`:** 30 days from `finished_at`. A new step of `runRetention` (`lib/retention.ts`) deletes it, for the whole instance.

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

`createReservation`, `modifyReservation` and `cancelReservation` (`lib/reservations.ts`) write the row in their own transaction, after the idempotency key and before `appendEvents`, which stays last ([ADR-0026](0026-event-commit-order.md)). Walk-ins and a waitlist seat go through `createReservation`. A write that rolls back leaves no row. A repeat of an idempotency key writes none.

The row is written when today's code would send, judged inside the transaction: the venue's mail is effective ([ADR-0041](0041-guest-emails-on-by-default.md)) and has a sender, the recipient is an address, `mayEmail` allows it, and `notifyGuest` is not `false`. Turning mail on later sends nothing for earlier bookings.

**A newer mail replaces the older one.** The primary key makes the write an upsert: every column starts again, except that a confirmation keeps `first` when the row it replaces had it. A create sets `first`. If the replaced row was not `clean`, its mail may have left, so `sent_emails` gets its row.

**The guest's own changes** keep their limit of 3 mails, 15 minutes apart (C61). `claimGuestModify` goes away: the modify counts, under the reservation's row lock, the confirmations after the first version in `sent_emails` and in the row here. Past the limit the write asks for no mail, and a row that was already waiting stays.

### 4. The attempt

After the commit, the request that wrote the row makes the first attempt, as today. The row is born with `next_attempt_at` two minutes ahead, so nobody else takes it meanwhile. If the process dies, the row is due two minutes later.

A timer in `index.ts` starts a pass every 5 seconds, unless one is still running. A pass takes up to 10 due rows, two at a time. It claims each one as `claimEndpoint` does in `lib/webhooks.ts`: one statement with `FOR UPDATE SKIP LOCKED` that moves `next_attempt_at` two minutes ahead.

An attempt has three steps, and no transaction stays open during the request.

**Prepare**, in one transaction. The first line that applies wins:

| The booking or the venue | What happens |
| --- | --- |
| The row is gone, was replaced, or another worker claimed it | Stop. |
| `expires_at` has passed | Give up (section 6). |
| Erased | Delete the row. |
| The status no longer fits: `booked` or `seated` for a confirmation or a notice, `cancelled` for the other two | Delete the row. |
| `sent_emails` has a row of one of the recipient's two kinds with this version or a later one | Delete the row. |
| The venue chose `off`, the recipient is no longer an address, or `mayEmail` refuses it | Delete the row. |
| Mail is not effective or has no sender, for another reason | Wait 15 minutes. It counts as no attempt. |
| None of these | Write `attempts` + 1, and `unanswered` if the key was `clean`. Then send. |

**Send.** One request with the 10 second limit of ADR-0056. The content is the booking as it is now, and the calendar file carries its current version. With `first`, the text is that of a new confirmation. If the widget made the booking, it also carries the link. The first attempt has the original link in memory. Any other attempt adds one with `addLink` in the prepare step, which leaves the guest's own link working. The database still holds hashes only.

The key of round 1 is the one of today, the SHA-256 of venue, reservation, kind and version. Round `n` adds `/n`.

**Record**, in one transaction, only if the row is still the one claimed:

| Resend says | What it means | What we do |
| --- | --- | --- |
| `200` | It left. | Write `sent_emails`, delete the row. |
| `409 invalid_idempotent_request`, key `unanswered` | An earlier request did arrive. | The same as `200`. |
| `409 invalid_idempotent_request`, key `contradicted` | We cannot tell. | Give up as `uncertain`. |
| Nothing, a cut connection, or `409 concurrent_idempotent_requests` | It may have left. | Keep the key. Wait. |
| Any other error, and the key was `clean` before this request | It did not leave. | Next round, `clean`. Wait. |
| Any other error, and the key was not `clean` | An earlier request may have left. | Keep the key, `contradicted`. Wait. |

A process that dies in the middle has already written `unanswered`, so it falls under "nothing". A `400` or `422` to a mail with the calendar file also sets `without_files`, and the next request goes at once, still inside the same claim.

A `200` is recorded in `sent_emails` even if the row is gone. A link added for a request that did not leave (an error, or a `409 invalid_idempotent_request`) is deleted. One whose request got no answer stays, because the guest may have it.

The waits after each request are 10 seconds, 1 minute, 5 minutes, 15 minutes, 1 hour, and then 2 hours each time. A longer `retry-after` wins, and no wait goes past `expires_at`. That is about 15 requests in 20 hours.

### 5. What can still go wrong

- **Twice.** Resend accepts the mail and answers an error. The next request has a new key, so the guest gets two.
- **Twice.** The venue changes its Resend account while a mail is `unanswered`. The new account does not know the key.
- **Lost, and recorded as sent.** A request gets no answer, Resend failed inside, and it remembers the key of a failed request, which it does not document.
- **Lost, and told.** An outage longer than 20 hours.
- **Not seen.** Resend accepts a mail and the inbox rejects it or files it as spam. We do not read Resend's delivery reports.

We checked the table of section 4 with a throwaway model. It ran every sequence of six outcomes, with a provider that remembers failed keys and one that does not, and with a body that changes and one that does not: 186,624 cases. No mail left twice except in the first case above, and none was recorded as sent without leaving except in the third. Two simpler rules did worse. Taking a new key after every error sent twice in more than double the cases. Reading every `409 invalid_idempotent_request` as sent lost mails in silence. The model covers neither a change of account nor time. This is not a test against Resend.

### 6. When we stop, and who is told

An expired row becomes `failed` if its key is `clean`, else `uncertain`. No request starts after `expires_at`. The 4 hours up to Resend's 24 are the margin for a slow clock or a paused machine.

A mail is **late** when it is `pending`, has a `last_error` and was asked for 30 minutes ago or more.

- **The team.** One reservation and the agenda read `undeliveredEmail`: null, or `{ kind, state, since }`. `state` is `late`, `failed` or `uncertain`, and `since` is `created_at`. It covers the guest's mail only: a venue's own notice that fails shows in the operator's check and the log. The staff app shows it on a booking that has not ended: "El correo no ha salido", or "No sabemos si el correo ha llegado" for `uncertain`. A newer mail replaces the row, so the warning goes away by itself.
- **The operator.** `GET /health/mail` answers `503` while any mail of the instance is late, else `200`, and only `{"ok"}`, as `/health/retention` does. It reuses its answer for 30 seconds. The uptime workflow and `docs/deploy.md` gain it. Each failed attempt logs the venue id, the kind and `last_error`, and nothing else.

### 7. If the booking changes, is cancelled or is erased first

| Meanwhile | The guest's mail | The venue's mail |
| --- | --- | --- |
| Date, time or party changes | One mail with the new data replaces the old one. It is a first confirmation, with its link, if that one never left. | The notice stays and tells the new data. |
| The same, with `notifyGuest: false` or past the guest's limit | The waiting mail stays and tells the new data. | The same. |
| Staff cancel | The cancellation replaces it. | The notice is deleted. |
| The guest cancels | The cancellation replaces it. | `cancellation_notice` replaces it. |
| Seated | It still goes, with no new link. | It still goes. |
| Attended or no-show | It is deleted. | It is deleted. |
| Erased, on request or by retention | It is deleted. No mail says so. | It is deleted. |

A mail whose request has already started cannot be recalled. It can arrive next to the newer one, as today. The calendar file has a sequence number, so the calendar keeps the newer.

**Erasure.** `eraseReservations` (`lib/venue.ts`) deletes the rows in its own transaction, so erasure on request and retention both do it. There is nothing to seal in them ([ADR-0045](0045-erased-data-is-blocked-before-it-is-destroyed.md)): the address was only on the reservation, which is sealed as today. The erasure's answer does not change. If the request to Resend has started, at most its 10 seconds are out of reach. What Resend keeps of a sent mail stays outside this record, as in ADR-0045.

### 8. Several APIs, a stop, a step back and a backup

**Several copies of the API.** The claim lets one copy take each row, and a copy that lost its claim cannot record over the new one. If two ever send the same mail, they use the same key and Resend sends one.

**Stopping.** `leave` in `index.ts` clears the timer and passes `stopping`, as for webhooks. The request in flight ends and no other starts. If the 20 seconds of ADR-0057 run out, the mail is taken up again after two minutes instead of being lost.

**Going back to an earlier release.** The migration only adds a table, and the earlier code never reads it. So this migration alone does not call for the restore that `docs/deploy.md` asks for. Mails waiting at that moment do not leave, as before this change. Both foreign keys cascade, so the demo purge of the earlier code keeps working. When the instance comes forward again, the prepare step drops what expired, what was erased or cancelled and what the earlier code already sent.

**Backups.** A dump holds the rows, with no address in them. A restored database is the danger: it can hold a mail that has since left, or one for a person erased after the dump, and the API must run before the erasures can be repeated. So `scripts/restore.sh` marks every `pending` row `uncertain`, with `last_error` `restored`, before it reports success, and does nothing if the dump has no such table. The manual restore in `docs/hardening.md` gains the same statement. The team then sees which bookings to check.

### 9. The migration, described

One migration from `pnpm db:generate`. It creates `email_outbox` and changes no existing table or row.

- Primary key on `reservation_id` and `recipient`. Foreign keys to `reservations` and `venues`, both `ON DELETE CASCADE`.
- Checks: the values of `recipient`, `state` and `key_state`; that `kind` belongs to `recipient`; that `finished_at` is null exactly while `pending`; and that `expires_at` is at most 20 hours after `created_at`, so no code can keep a mail waiting longer than Resend remembers it.
- Two partial indexes: `next_attempt_at` where `pending`, and `finished_at` where not.

It fills nothing in. Mails lost before it are not sent. Creating the foreign keys locks `reservations` and `venues` against writes for a moment, and the migration already runs with the API stopped.

## How it fits the other records

| Record | Effect |
| --- | --- |
| [ADR-0017](0017-booking-widget-and-self-service-link.md) | Kept: only hashes are stored. Changed: a confirmation that leaves late carries an added link, not the first one. |
| [ADR-0022](0022-hosted-demo-sandbox.md) | A sandbox still mails only its owner. The purge takes the rows by cascade. |
| [ADR-0024](0024-guest-email-language.md) | The language is read from the reservation at each attempt. Erasure clears it with the row. |
| [ADR-0025](0025-wallet-passes.md) | It rejected an outbox for wallet passes because the event feed has what a pass needs. A mail needs what the feed lacks: `notifyGuest`, the guest's limit and the mail setting at the time. Three functions change, and `appendEvents` stays last. |
| [ADR-0036](0036-the-guest-is-told-who-the-controller-is.md) | A late mail names the controller as it is when it leaves. No new data, purpose or recipient appears, so we infer that the privacy texts do not change. No lawyer reviewed that. |
| [ADR-0038](0038-the-config-says-which-mail-account-sends.md) | `sent_emails` keeps its meaning. C112 changes where it says that a mail that fails is not recorded. |
| [ADR-0041](0041-guest-emails-on-by-default.md) | `off` deletes what waits. A confirmation of identity that went stale holds it, and it leaves if an admin confirms in time. |
| [ADR-0047](0047-a-venue-exports-everything-it-holds.md) | `EXPORT_PLAN` lists the table as excluded: it is the engine's queue. `sentEmails` does not change. |
| [ADR-0054](0054-migrate-the-server-to-rust.md) | One more piece to port. Both servers can share the table through the claim. |
| [ADR-0055](0055-encrypt-venue-resend-keys.md) | The row never holds the Resend key. It is opened at each attempt, so a rotated key works. One that nothing opens fails, and the venue is told. |
| [ADR-0056](0056-time-limits-and-safe-errors.md) | The 10 seconds stay. For the mails of section 2 the three requests in a row become the waits of section 4. This is the outbox it left for later. |
| [ADR-0057](0057-readiness-and-graceful-shutdown.md) | One more timer to stop. A mail cut by a stop is no longer lost. |

## How to build it

Each step is one pull request. Steps 2 and 3 touch erasure and migrations, so the owner reviews them.

1. **Contract.** New cases as GAP for sections 3 to 7. Amend C4, C49, C61 and C112. `openapi.yaml` gains `undeliveredEmail` and the capability `reportsUndeliveredEmail` ([ADR-0029](0029-contract-rules-for-writes.md), rule (d)) as planned entries. With an operator's key and Resend's own test address, check whether a `422` uses up its key, and write the answer here.
2. **The table.** The migration, the deletion in `eraseReservations`, the retention step, `EXPORT_PLAN`, `restore.sh` and the manual restore. A query in `scripts/invariants` finds a row whose reservation is erased. It is `drill: warn`, because a step back can leave one. Nothing writes to the table yet.
3. **The writes and the worker.** Sections 3 to 5. `notifyReservation` becomes the attempt. The table goes in `GUARDED` of `test/lock-order.ts` under `row:reservations`: the prepare and record steps lock the reservation first, and the claim and the retention step use `SKIP LOCKED`. Run `pnpm bench` before and after, because every booking writes one or two rows more. The entry in `docs/known-gaps.md` shrinks to the mails left out.
4. **The operator.** `/health/mail`, the Caddyfile path, the uptime workflow and the log line.
5. **The API field.** `undeliveredEmail` and its capability. The contract version goes up.
6. **The staff app.** The warning on the booking, in the demo template too (ADR-0022), and `apps/site/status.json`.

Step 3 is done when tests show each of these, with the stand-in provider of `test/mail-limit.test.ts`:

- The process is killed before the request, after it, and before the record. One mail leaves each time.
- Two copies of the API run on one database. One mail leaves.
- Every sequence of outcomes of section 4 gives the result that section 5 allows.
- Each row of section 7 holds, the erasure while the request is in flight included.
- The row, the log and `/health/mail` hold no name, address or link.

## Consequences

- A failure of Resend, a restart or a killed process no longer loses a confirmation, a cancellation or a notice. If one still cannot leave, the team sees it on the booking.
- A guest whose first attempt fails gets the mail later, with the booking as it is then. A mail can arrive hours after the booking.
- Every booking and every change reads the mail settings and writes one or two rows inside its transaction, and two short transactions follow. The cost is not measured.
- A late confirmation can leave the booking with more than one working link. All of them end with a guest's cancel and with erasure, and expire 48 hours after the booking.
- One venue with a wrong Resend key keeps `/health/mail` at `503` for the whole instance. The log names the venue.

## Alternatives considered

- **Do nothing.** It costs nothing, and it is bearable while nobody depends on the mail. With a real venue, a guest without a confirmation calls or does not come, and nobody knows why.
- **The simplest one: keep trying in memory for some minutes.** A small change to `deliver`, with no migration and no stored data. It would cover the short failures that are not retried today, `429` and `500`. It loses the mail on every restart or crash, which is the other part of the gap, and a wait in memory holds the shutdown until its 20 seconds run out. If the owner says no to the table, this is what to build.
- **Look for bookings with no row in `sent_emails`.** No table either. But a missing row also means that mail was off, that staff chose not to notify or that the guest was past the limit. The search would send mails nobody asked for.
- **Read the event feed with a cursor**, as webhooks do. The feed does not say which changes ask for a mail (see ADR-0025 above).
- **A state column in `sent_emails`.** The earlier release reads any row there as sent, so going back would drop those mails, and the limits would count mails that never left.
- **Store the finished mail.** The body would be identical each time, which is what Resend's key expects. It would also be a second copy of the address and a working link in clear, to be erased, sealed and kept out of dumps.
- **Derive the link from a server key**, to build the same mail again. The owner rejected it in ADR-0017 (Q4).
- **Keep trying after 24 hours.** Resend no longer recognises the key, so a mail in doubt could be sent twice.
