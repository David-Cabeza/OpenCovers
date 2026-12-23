# ADR-0041: Guest emails are on by default once the venue has confirmed its identity

- Status: Accepted. Rollout step 3 (C115) is built. Step 2 (C116, the footer) is built too.
- Date: 2026-12-06
- Deciders: David Cabeza (owner)

The owner approved the direction on 2026-12-03 and the five decisions below on 2026-12-06. Step 1 was the contract. Step 3 builds C115: the migration `0058_guest_email_default`, the effective rule, the confirmation route, the audit action, the capability, the error code and the demo choice. `contractVersion` and `info.version` of `openapi.yaml` are `0.7.0`. C115 is PASS in [conformance-status.md](../contract/conformance-status.md). C116 is PASS from step 2.

## Context

`venues.notifications_enabled` is a boolean, false for every new venue (REQ-N2). A venue that never finds the switch sends no guest email. The email names the venue and says why the guest gets it, but not who is responsible for the guest's data, how to reach them, the guest's rights or where to read more.

The data protection information a guest is owed comes from GDPR art. 13, and the right to object must be shown clearly and apart from other information at the latest at the first communication (art. 21.4). Spanish law adds LSSI art. 21 and 22 for electronic communications and LOPDGDD art. 11 for the layered form, and the AEPD guidance on the duty to inform describes the first layer. These are the public sources the text below follows. No lawyer reviewed it. The texts stay provisional, like every guest-facing text of the engine.

A booking made by phone or by staff never saw the widget, so the email is the first and often only place a guest can read the first layer. The basis is the booking itself (GDPR art. 6.1.b, inferred), not consent.

What the engine holds already: `controllerName`, `controllerContact` and `privacyNoticeUrl` in the online booking settings ([ADR-0036](0036-the-guest-is-told-who-the-controller-is.md), C110), the venue's sender address and Resend key with the instance as fallback ([ADR-0038](0038-the-config-says-which-mail-account-sends.md), C112), and one catalog of email texts, `es`, to which every other language falls back ([ADR-0024](0024-guest-email-language.md)).

## Decision

The five choices the owner approved on 2026-12-06:

1. **A venue that never chose is "by default".** The setting has three states, `on`, `off` and `default`. An existing venue with the switch off moves to `default`, and one with it on stays `on`. Nothing changes for any venue on upgrade, because none has a confirmation yet.
2. **A venue that turned email on by hand keeps sending**, with the first layer as far as its fields allow, as ADR-0036 decision 2 treats a venue that is on without a notice. Manual `on` does not need the identity.
3. **Only a staff session of a venue admin confirms.** No API key, an `admin` key included, and no MCP tool confirms. A key can write `notificationsChoice`, but under `default` the email starts only after a human admin confirmed the identity.
4. **The digest leaves out the instance's sender.** An environment change must not stop every venue at once. The digest covers the account kind `venue` or `instance`, the venue's own `fromEmail` as used, `controllerName`, the contact of C110 as resolved, and `privacyNoticeUrl`.
5. **The footer text is fixed and has the line "Solo te escribimos sobre esta reserva".** The venue edits fields, not text. The exact wording is in C116.
   - 2026-12-09, owner approved: the waitlist join email carries a variant of block 3 with no booking and no history, "Usamos tus datos para gestionar tu solicitud y contactarte sobre ella, y aplicar sus normas de reserva." Provisional text, without professional review.

### The rule

The effective setting is what a send reads:

- `on`: send.
- `off`: do not send.
- `default`: send only when the venue has a sender (the resolution of C112 without the switch), `controllerName`, a contact (C110), `privacyNoticeUrl`, and a confirmation whose digest equals the digest of the values now stored.

A change to any of those values makes the confirmation stale, in both save paths, with no extra code. The effect is a stop, not a send.

### What the contract adds

- `notificationsChoice` (`on`, `off`, `default`), read and written. `notificationsEnabled` stays and now reads the effective boolean. A write of `notificationsEnabled` equal to the effective value changes nothing, so a client that reads and writes back fixes no choice. Another value sets `on` or `off`.
- `emailDefault`, read only: `ready`, `missing` (a list of `sender`, `controllerName`, `controllerContact`, `privacyNoticeUrl`, `confirmation`), `confirmedAt` and `digest`. It names nobody. Who confirmed is in the audit log.
- `capabilities.defaultsGuestEmail`.
- `POST /v1/venues/{venueId}/config/email-identity` with `{ "digest" }`, for a staff session of a venue admin. A stale digest fails with `409 email_identity_changed`, not retryable.
- A membership audit row `email_identity_confirmed`, with the admin as actor and no name or address.
- The first layer and the footer in every guest email (C116).

### Rollout

1. This record and the contract: ADR-0041, `openapi.yaml`, C115, C116 and the amendments, `guest-emails.md`, REQ-N2. No code. C115 and C116 are GAP.
2. `feat(api)`: the first layer and the footer in the guest emails. It serves every venue that already sends. It closes C116. Built.
3. `feat(api)`: the migration, the effective rule, the confirmation route, the audit action, the capability, the error code in the registry and the demo template. It closes C115. `contractVersion` becomes `0.7.0` here, with the version of `openapi.yaml`.
4. `feat(mcp)`: `notificationsChoice` in `venue.setConfig`. Built; it ships in package version 0.7.0.
5. `feat(web)`: Setup shows `missing` and the confirm button. It belongs to the UI session.

`info.version` of `openapi.yaml` stayed `0.6.0` in step 1, and step 3 raised it with `contractVersion`. A test of the API reads it and compares it with the `contractVersion` the engine serves, so raising it before step 3 would fail the build without a code change. The contract text names the version step 3 raises it to. The code `email_identity_changed` was documented outside the lists the registry test compares, and step 3 moved it into them.

### The hosted demo

The sandbox keeps sending only to the owner's verified address. Step 3 makes its template and `pnpm demo:seed` write `notificationsChoice: "on"`, so the demo sends as it does today. No confirmation is written when a sandbox is built, because nobody confirmed. Step 3 changes `apps/api` and the database, so it redeploys the demo and runs the migration on the demo database. To revert the code, redeploy the previous image. Keep the migration and its columns: the previous code reads `notifications_enabled` as a boolean, and a null reads as off, which is what the migration wrote for every venue that was off.

## Consequences

- A venue that fills in its identity and confirms starts sending guest email without turning anything on. An admin who switched email off on purpose, and so reads as `default` after the migration, who then confirms, turns email on. The answer to the confirmation says so. `off` is the explicit stop.
- Widdot and any integrator that sends its own guest email: on an instance that holds to this, a venue of theirs does not send until a human admin confirms. If an admin confirms, the guest gets two emails. The integrator writes `notificationsChoice: "off"` for its venues. The changelog says it. An integrator that sends `notificationsEnabled: false` in every save sets `off` on its first write, which is its explicit choice ([ADR-0029](0029-contract-rules-for-writes.md)).
- A change of the venue's `fromEmail`, the contact, the notice URL, the name of the controller or a Resend key that moves the account between `venue` and `instance` stops the default until an admin confirms again. `missing` says `confirmation`, and Setup can show it.
- A venue that cleared its notice URL after a manual `on` keeps sending with the rest of the footer, by decision 2.
- The footer is provisional text with no professional review. A catalog for another language must ship the keys, which the parity test of ADR-0024 enforces. Until then the other languages read `es`.

### What this does not do

- It stores no health data and asks for no consent. The booking is the basis, and the first layer informs.
- It does not turn on the self-service link in the confirmation. That stays off. (Built on 2026-12-23, [ADR-0017](0017-booking-widget-and-self-service-link.md) stage 8.)
- It does not let a key, an agent or an integrator confirm.
- It adds no advertising. The text is fixed, so a venue cannot put promotion into a transactional email (LSSI art. 21).
- It adds no logo upload. The owner approved it as a separate feature with its own design, and its screen belongs to the UI session.
- It changes no state for a venue on upgrade.

## Alternatives considered

- **Confirming sets the old boolean once.** Simpler, with no third state. If the notice URL is later deleted, the venue keeps sending with an incomplete footer, and two save paths would have to invalidate it. Rejected.
- **Turn it on when the fields exist, with no confirmation.** It keeps no record of who agreed and when, and an integrator that fills the fields through the API turns email on. Rejected.
- **A venue-written footer.** The venue could put promotion into a transactional email, and the engine would host text it never reads. Rejected.
- **Existing venues with the switch off stay `off` for good.** The safest, but a venue that never knew the switch could never reach the default. The owner chose the migration to `default`.
- **The digest covers the instance's sender.** An environment change would stop every venue at once. Rejected (decision 4).
