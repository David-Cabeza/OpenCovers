# ADR-0056: Time limits on the database and the mail provider, and errors in the contract's format

- Status: Proposed
- Date: 2026-12-23
- Deciders: David Cabeza

## Context

Three things could fail without bound. Only the reservation writes, some config saves and the demo reset bounded their lock waits, and no statement or idle transaction had a limit, so one stuck transaction could hold a venue's writes until someone restarted something. An unexpected error answered `text/plain`, outside the contract (C34). The request to the mail provider had no time limit, and the demo's sign-in waits for it.

## Decision

### Database limits, set by the pool

Every session of the API's pool starts with `lock_timeout` (10 s), `statement_timeout` (30 s) and `idle_in_transaction_session_timeout` (30 s). `DATABASE_LOCK_TIMEOUT_MS`, `DATABASE_STATEMENT_TIMEOUT_MS` and `DATABASE_IDLE_TRANSACTION_TIMEOUT_MS` change them. Each takes 1 to 999999, so none can be turned off. The `pg` pool sends them as startup parameters.

They are session settings because `db/client.ts` builds the only pool, so no transaction can miss them. A transaction that needs another value sets it with `SET LOCAL`, as the writes that wait 5 s for a lock (C1) and the venue export (C140) do.

Migrations run on one connection with the three set to 0, which is closed afterwards.

The server ends a connection that is idle in a transaction for too long, and it may be checked out. The pool puts an `error` listener on every connection, because an `error` event with no listener ends the process.

### Unexpected errors

An error no route handles answers `transient` (500), or `venue_busy` (503) when it is a lock wait that ran out or a deadlock. The body is the contract's `code`, `message` and `retryable`. The error goes to the log only.

### The mail request

Each attempt has 10 s. An attempt that runs out, or that finds its `Idempotency-Key` still in flight (409 `concurrent_idempotent_requests`), is sent again with the same key and body after 1 s, three attempts in all. Any other failure is not sent again. [Resend answers a repeat](https://resend.com/docs/dashboard/emails/idempotency-keys) of a request it accepted in the last 24 hours without sending a second mail.

For a reservation mail the key is the SHA-256 of venue, reservation, kind and version, the unique tuple of `sent_emails`, so two calls for one mail share it. The calendar entry is stamped with the reservation's creation time, so both calls also build the same body. Every other mail has new content each time and takes a random key. The retry without attachments is another body, so it takes another key.

## Consequences

- A request that would have hung now fails: 500 or 503 for the API, a logged failure for a mail.
- A statement that needs more than 30 s fails each time it runs. An operator raises the limit.
- No limit covers a transaction's total length, which PostgreSQL 16 cannot set. One that keeps running short statements still holds its locks.
- A connection pooler in front of PostgreSQL must pass the startup parameters.
- A mail is still lost if the provider fails all three attempts or the process stops in the middle of one. Nothing is recorded as sent, and nothing sends it again on its own.

## Alternatives considered

- `SET LOCAL` in each transaction. About sixty places, every new one a chance to forget, and no effect on a statement outside a transaction.
- Settings on the database or the role. They live outside the code and the tests, and each self-hosted instance would have to set them.
- An outbox table for mail, with a worker that retries. It is the fix for a lost mail, but it needs a migration, a job and a retention rule for the guest addresses it holds. Not now.
