# ADR-0059: One command installs an instance and updates it

- Status: Proposed
- Date: 2026-12-24
- Deciders: David Cabeza

## Context

The owner of an instance is not technical and installs from their own computer, Ubuntu or macOS, with their SSH key. Copy and paste guides failed them several times: a working folder that did not exist, a missing tool, the wrong Node version, a delete that deleted nothing without saying so, a normal warning read as an error, and a check that was skipped because nothing asked for it.

No release holds the install scripts yet, and cutting one is the owner's decision.

## Decision

`scripts/instalar.sh SERVER` installs a new Ubuntu 24.04 server or updates an installed one. It asks for names, keys and a final yes. The steps on the server are the project's scripts, taken from the version being installed.

- **The version is the tip of `main` whose `test` check succeeded.** Not a release tag. `scripts/update.sh` takes a full commit id for this, and refuses one that is not in `origin/main`.
- **Checks run before the yes**, and they only read: the version, the login, the operating system, memory, disk, the two names' DNS records, and on an installed server that the application answers.
- **Keys** are read without echo and sent on standard input, never as arguments. On the server they go where the project already keeps them. `server-setup.sh` takes the operator's password the same way.
- **A new server's SSH key is accepted on first use.** A key that changed stops the script.
- **The server decides between install and update, not a mark left by an earlier run.** A database with an account or a venue is updated, with its copy, even when the install never finished.
- **An update builds the new version beside the running one first.** Then it closes the web: Caddy answers only the three health checks and turns everything else away, so no booking and no waitlist entry can arrive from outside. `update.sh -k` then stops the API, takes the encrypted backup, and restores that very file into a second database whose row counts must match. The backup is also encrypted to a key made for that step and destroyed after it. The web opens again only after the checks.
- **A failed update goes back on its own**, to the previous commit and, when migrations ran, to the restored database. It goes back only while the web has stayed closed since the copy. Otherwise the new version stays, the run says so, and the next one moves forward. Counting rows or reading `events` is not used to decide this: neither sees a waitlist entry, or a change inside a row.
- **The failed attempt's database is deleted in the same run**, once the previous version is ready and every row of it (by primary key) is known to be in the good database. When that cannot be shown, it is kept and every run says it is there.
- **The server finishes its step when the connection drops**, and a note in `/etc/opencovers/instalar.estado` lets the next run continue or finish going back. A reboot stops the step; the next run picks it up.

## Consequences

- An installed instance can run a commit between two releases. Its version reads as `git describe` prints it.
- An update takes bookings from nobody, not even the staff app, from the copy until the checks pass. The build does not count.
- The server needs room for the database a second time during an update.
- A database that could not be shown to be redundant holds guest data, and erasure and retention do not reach it (ADR-0045). A person reviews and drops it.
- The check on the failed database assumes that only the new version itself could write to it, which is what the closed web gives. A row the new version added on its own, for a migration for example, keeps the database.
- `update.sh` run by hand does not close the web and does not check that a commit passed CI.
- The off-machine backup, its monitors and the restore drill stay manual steps (`docs/instalar.md`, parts 4 to 6).
- A server whose public address is not one of its own interfaces (NAT) fails the DNS check.

## Alternatives considered

- **Install the latest release tag.** No tag holds these scripts.
- **Restore into the live database on rollback** (`restore.sh -L`). It needs the private backup key, which does not belong on the server, and it drops the failed data.
- **Copy the database with `CREATE DATABASE ... TEMPLATE`.** Faster, and it proves nothing about the backup file.
