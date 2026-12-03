# ADR-0038: The venue configuration says which mail account sends

- Status: Proposed
- Date: 2026-12-03
- Deciders: David Cabeza (owner)

The owner confirmed this engine change on 2026-12-03. The rules below are defaults chosen while building it. The owner can overrule any of them.

## Context

A venue's mail leaves through its own Resend key or, without one, through the instance's. The configuration said only whether the venue had stored a key (`resendConfigured`) and which sender address it had written (`fromEmail`). Neither says what happens without them, so a screen could not tell a venue whose account sends its guests' mail, or whether any is sent.

## Decision

1. **The configuration reads `mailSender`**, `venue`, `instance` or `none` (C112). It is read only.
2. **It is computed with what the send uses.** The `notificationsEnabled` switch, then the identity of the venue, which for a demo sandbox is the instance's ([ADR-0022](0022-hosted-demo-sandbox.md)), then the function `sendEmail` calls to pick the key and the address.
3. **The account is the owner of the API key.** The key and the sender address fall back to the instance each on its own, so a venue can send through one account with the other's address. The field names the account only.
4. **It is about the venue, not a message.** Recipient rules, send limits, the widget address the waitlist join and lost-link emails need, and a refusal by the provider do not change it.
5. **The instance says so.** `capabilities.reportsMailSender` in `venue.getConfig` (C97, [ADR-0029](0029-contract-rules-for-writes.md) rule (d)). `contractVersion` is `0.5.0`, as [ADR-0035](0035-a-venue-that-does-not-accept-bookings.md) to [ADR-0037](0037-a-venue-sets-how-long-it-keeps-guest-data.md) raised the minor version for a new capability.

## Consequences

- Every role that reads the configuration, a `read` key included, learns whether the instance has a mail account the venue falls back to. It learns no key, address or account name.
- With a venue key and no `fromEmail`, the field reads `venue` while the address is the instance's, which the venue's Resend account may refuse. With a `fromEmail` and no key it reads `instance` while the address is the venue's, which the instance's account may refuse. The field does not warn about either.
- A demo sandbox reads `instance` although it mails only its owner.

## Alternatives considered

- A value for each mix of key and address: it answers a question about addresses, which nobody asked, and `fromEmail` already shows whether the venue wrote one.
- Returning the sender address in use: for a venue on the instance's account it would publish the instance's address to every key of the venue.
- A separate route: the mail settings are part of the configuration.
- Letting the client derive it from `resendConfigured`: it cannot see the instance's settings, and a demo sandbox ignores the stored key.

## Amendment 2026-12-03: what `sent_emails` records

`sent_emails` is read only by the engine: one send per reservation, kind and version, the limit on a guest's own changes (C61) and the limits of the lost-link resend (C51). No route returns it. It got a row for a mail that found no account, and a demo sandbox's resend to an address it may not mail rotated the link and spent a resend.

1. **No account or no permitted recipient, no row.** Both are checked before anything is claimed or rotated (C112).
2. **A claim stays when the provider fails.** The two limited sends are claimed before the request. A timeout or a lost answer does not prove that nothing left, so releasing the claim could pass a limit and send twice. Their rows mean an attempt, not a delivery.

Not done: a status column (claimed, sent, failed). It needs a migration, the limits would count every status, and nothing reads it. Rows written before this amendment stay, since a false one cannot be told from a true one.
