# ADR-0066: The operator resets a forgotten password on the server

- Status: Proposed
- Date: 2026-12-27
- Deciders: David Cabeza (owner) chose a command on the server over a new screen. The rest is proposed here.

## Context

Staff sign in with an email and a password, and nothing else. The staff app has no reset screen and the API sends no reset mail, and an instance may have no mail at all. A manager who forgot their password could get back in only if someone edited the database by hand.

## Decision

1. `pnpm --filter @opencovers/api password:reset EMAIL` replaces the password of one account. Whoever can run it already reads the whole database, so it says plainly when no account has the email.
2. **It asks for the new password in the terminal, twice, and never shows it.** It refuses to run without a terminal. The password is in no argument, variable, pipe or output, so it stays out of the shell history, the process list and the logs. The limits on its length are those of the sign-up.
3. In one transaction it replaces the hash, deletes the person's sessions and their OAuth grants ([ADR-0014](0014-remote-mcp-oauth.md)), and writes `password_reset` in the audit log of each of their venues ([ADR-0010](0010-membership-audit.md)), with no actor and the person as target.
4. It changes no membership and creates no account. An account with no password, such as one of the hosted demo, is refused: a password would be a new way in.

## Consequences

- The person gets in at once, with no mail and no new screen.
- Whoever types the password knows it, and the staff app has no screen to change it later. The person should be the one who types it when they can.
- The admins of the person's venues see the reset and its day on the Team screen. A person in no venue leaves no audit row, only the new date on their account.
- API keys the person made keep working. They belong to the venue, and an admin revokes them.

## Alternatives considered

- **A one-time link that expires.** Rejected. The staff app has no page to open it on, so it needs the screen the owner decided against. The link is also a secret on the screen that has to travel to the person by some chat.
- **A password the command makes and prints.** Rejected. It stays in the terminal's scrollback, and the person cannot change it for one they remember.
- **The password from a pipe.** Rejected. `echo PASSWORD | ...` leaves it in the shell history.
