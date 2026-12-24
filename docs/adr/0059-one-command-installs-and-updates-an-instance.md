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
- **An update builds the new version beside the running one first.** Then `update.sh -k` stops the API, takes the encrypted backup, and restores that very file into a second database whose row counts must match. The backup is also encrypted to a key made for that step and destroyed after it.
- **A failed update goes back on its own**, to the previous commit and, when migrations ran, to the restored database. The failed database is renamed and kept. It does not go back over events written by the new version.
- **The server finishes its step when the connection drops**, and a note in `/etc/opencovers/instalar.estado` lets the next run continue or finish going back.

## Consequences

- An installed instance can run a commit between two releases. Its version reads as `git describe` prints it.
- An update has an outage of the backup, the restore and the start. The build does not count.
- The server needs room for the database a second time during an update.
- A database set aside by a rollback holds guest data, and erasure and retention do not reach it (ADR-0045). Every later update says it is still there; a person drops it.
- The off-machine backup, its monitors and the restore drill stay manual steps (`docs/instalar.md`, parts 4 to 6).
- A server whose public address is not one of its own interfaces (NAT) fails the DNS check.

## Alternatives considered

- **Install the latest release tag.** No tag holds these scripts.
- **Restore into the live database on rollback** (`restore.sh -L`). It needs the private backup key, which does not belong on the server, and it drops the failed data.
- **Copy the database with `CREATE DATABASE ... TEMPLATE`.** Faster, and it proves nothing about the backup file.
