# ADR-0055: Encrypt the Resend key a venue saves

- Status: Accepted
- Date: 2026-12-23
- Deciders: David Cabeza

## Context

A venue can save its own Resend key (ADR-0038). The key sends mail in the venue's name, so an operator should be able to keep it encrypted in the database and in its dumps. Instances already run without any setting for this.

## Decision

The API encrypts the key with AES-256-GCM under `RESEND_KEY_ENCRYPTION_KEY`, a new and optional variable. The venue id is authenticated with it. The column holds `enc:v1:` and the sealed value, so there is no migration. At startup the API encrypts the keys stored in clear and those under `RESEND_KEY_ENCRYPTION_KEY_PREVIOUS`.

A stored key that nothing opens stays the venue's: its mail fails at the provider and the API logs a count at startup. The instance's account never sends it instead. A row that cannot be rewritten at startup is logged without its value, and the API starts.

## Consequences

- A dump or a read of the database alone no longer gives the venue keys, from the first start with the variable on. Dumps taken before it still do until they expire. It does not protect against whoever controls the server, who holds the variable.
- Losing the variable, or going back to an earlier release, means each venue types its key again.
- The server migration of ADR-0054 has to read and write this format.

## Alternatives considered

- Derive the key from `BETTER_AUTH_SECRET`. It needs no setup, but rotating the session secret would stop venue mail.
- Refuse to start when a stored key does not open. It would stop bookings over an email setting.
