# ADR-0059: One command installs an instance and updates it

- Status: Proposed
- Date: 2026-12-25
- Deciders: David Cabeza

## Context

The owner of an instance is not technical and installs from their own computer, Ubuntu or macOS, with their SSH key. Copy and paste guides failed them several times. No release holds the install scripts yet, and cutting one is the owner's decision.

Two earlier drafts of the update lost accepted bookings on the way back. Both rested on the same belief: that the script could find out afterwards whether anybody had written since the copy, by looking at whether the web was closed or by comparing keys. Somebody who starts the application from outside breaks that, and a changed setting leaves no new key.

## Decision

`scripts/instalar.sh SERVER` installs a new Ubuntu 24.04 server or updates an installed one. It asks for names, keys and a final yes. The steps on the server are the project's scripts, taken from the version being installed.

**The rule for the data: PostgreSQL, not the script, decides who can write, and an opened database is never replaced.**

1. The new version is built beside the running one.
2. `opencovers` is renamed to `opencovers_antes`. PostgreSQL only renames a database nobody is connected to, so everything accepted is inside, and nothing that knows the usual name can write to it afterwards.
3. An encrypted backup is taken from it, and that very file is restored as `opencovers_nueva` and compared with it, every table, row by row. The backup is also encrypted to a key made for this step and destroyed after it. Which database it is of, its size and its SHA-256 are written down in `/etc/opencovers/copia-de-antes`, and `sync` puts both on the disk.
4. The copy is migrated. The new version then saves one booking, through its own HTTP API, in a restaurant made up for it, inside another copy of that copy (`opencovers_ensayo`), which is thrown away (`pnpm db:try-booking`). It runs as a command, not as a server, so no webhook or email of the real data goes out.
5. The copy is set to `default_transaction_read_only = on`, and renamed to `opencovers`. The whole new version, with its own Caddyfile and web build, starts on the real addresses and is checked from outside. Whoever starts or uses it, PostgreSQL refuses the write.
6. Removing that setting opens the application. **Before it, going back is a rename. After it, nothing goes back:** a later problem is fixed by a newer version.

What follows from the rule:

- **Which database is the good one is read from PostgreSQL**, from the names, the read-only setting and a comment. There is no state file. A state that the script cannot have made stops it, and it touches nothing.
- **Every run first repairs and opens**, before it looks at GitHub, the disk or the version. So on an installed server the way out of a stop is the same command, unless the screen says that it needs help. An application that does not start does not keep a newer version from going in.
- **No set-aside database stays.** The test copy is deleted when the update goes back, since nobody could write in it. The old database is deleted once the new one is open and its encrypted backup is whole. So an erased guest cannot reappear, and the disk does not fill up. Nothing unique is ever deleted, which is why no person is asked.
- **One function deletes the old database** (`borrar_antes`), on every path. The new database does not stand in for the old one, because a migration may have dropped something on purpose. So it deletes only if the backup written down is of this very database and still has the same size and SHA-256. If not, it makes and checks another backup. If that fails too, it deletes nothing, the application stays open, the screen says so, and the server is not updated again until it is solved.
- **No backup without a key of the owner's.** The temporary key alone would make a backup that passes every check and that nobody can open once the update ends. So `age` has to accept `/etc/opencovers/backup-recipients.txt` before the new version is built, and again before each backup. If the file is missing, empty or not valid, the script asks for the public key as the install does, and `age` checks it before it is saved. Without a good one it stops with the application open and shows the command that puts it. The hourly backup adds no key of its own, so `backup.sh` already fails there and calls the failure address.
- **The script never says that there is no data unless it has read the database in that same run.** A note of its own is not proof: `/etc/opencovers/instalando` tells how far the script got in the first install, not what somebody did afterwards by hand. In one trial, a cut install was finished by hand with `docker compose up` and held 41 bookings, and the note still said that the application had never started. So the note is removed as soon as a run sees an account or a venue, also when there is nothing to do, and when the install ends well. With `ensayo` nothing changes on the server, so the note stays. `scripts/instalar.test.mjs` lists every sentence about missing data or reinstalling, checks them on every screen of every test, and fails when the script has one that is not in the list.
- **A first install cut by a power cut may have to start over, and the screen says who must not.** While PostgreSQL is being fetched or prepared for the first time, a power cut can leave its image with empty files, or a database half made, and repeating the command does not mend either. The script mends nothing and deletes nothing there. It cannot read the database, so it does not know whether there is data, and the advice is conditional. If somebody has ever opened OpenCovers on that server or restored a backup there, or nobody knows, do not reinstall: ask for help. Only if surely not, reinstall Ubuntu and begin again. Every order to reinstall carries that condition first, even when the database was read, because `scripts/restore.sh` puts a copy in another database unless told otherwise. The advice comes when the note says that the first install had started with PostgreSQL and had not got as far as starting the application, Docker holds no container of the application, and PostgreSQL fails on a run after the one that was cut. It also comes when Docker does not answer and the note does not say that the application started. Two failures in a row for another cause, such as a very slow server, give the same advice. Before the application starts for the first time, PostgreSQL has let it in, `sync` has put everything on the disk, and the note says so. From then on, or with a note that is empty or missing, the advice is to ask for help.
- **No step counts as done because its program ended well.** An empty program ends well too, and a power cut leaves empty programs in Docker's build cache. Twice, a step passed that way without having happened. So the steps that others rely on are followed by something that is only true if they did: a last line that the program prints when its work is done, or what PostgreSQL, Docker or git answer when asked. An empty answer is never a yes.
- **An image is used only when it holds the version asked for, file by file.** `scripts/check-images.sh` compares the SHA-256 of the files in the images with the version's checkout, the dependencies with the sums recorded in the layer that installed them, and the two web builds with the sums recorded when they were built. It runs before anything closes. If it fails, the script empties the build cache and builds again from nothing, in the same run. The programs of the base images, PostgreSQL among them, are not compared. A damaged base image of the API or the web makes the migration, the test booking or the start fail, and the update goes back by itself. Nothing tells that apart from a bad version, so the screen names both causes.
- **The migration and the test booking have to say so.** The migration ends with the number of the newest migration that the database holds, which has to be the newest one of the version. The test booking ends with the booking it found saved.
- **The version in place is never guessed.** If the server's `.git` is gone, the script stops: taking the latest for the one in place would end in "nothing to do".
- **What the screen says about the server is asked at that moment**, not deduced from the step the script was on: whether the web answers from outside and whether the database in use saves what it is given (a write that is rolled back).
- **`GET /health/ready` answers `503` while the database refuses writes** ([ADR-0057](0057-readiness-and-graceful-shutdown.md)), so an outside monitor sees an update cut half way that nobody has repeated. Compose's health check and Caddy read `/health`, so nothing restarts for it.
- **A power cut must not lock anybody out or break the download.** The operator's key is on the disk, and has just been used for a new login, before root is closed. Git writes through to the disk, and a reference, index, configuration or object left empty or full of zeros is removed and fetched again, or the whole download is redone.
- **Images are moved by name, not rebuilt, while the application is closed.** The exception is the way back: if the image of the version before is gone, it is built again.

The rest:

- **The version is the tip of `main` whose `test` check succeeded**, not a release tag.
- **Checks run before the yes**, and only read, except for opening an application found closed. A first install also stops there on whatever would stop it half way: a Docker that is not Ubuntu's, another program or container open to the internet on any port but SSH's, no key that `operador` could take, or an `operador` that this computer's key does not open. That last one is tried with a login, because the server cannot tell whose key it holds. What only listens inside the server does not count, nor do DHCP, mDNS and rpcbind, which a provider's Ubuntu may bring. On ports 80 and 443 what listens inside counts too, because the web could not start. Before, it found out after it had closed root.
- **The names are compared with a public address, and "right" is only said of one.** Behind a provider's NAT the server knows only its private address, so the script also uses the one that the owner's computer reached it at. A name that points to a private address stops an install. If no public address is known, the script says that it cannot check, shows where the names point, and goes on.
- **The same command works for ever.** If the user it was given no longer gets in, the script tries `operador` and says so. It closes root and passwords, and no other user: if the owner came in with another one, the screen says that it stays open.
- **Keys** are read without echo and sent on standard input, never as arguments.
- **A new server's SSH key is accepted on first use.** A key that changed stops the script.
- **It warns when the hourly backup is not working, and goes on.** The owner decided it on 2026-12-26: "if it is over 24 hours old, or there is none, say it clearly at the start and at the end", and warn "without preventing the update". The warning says when the last good one was and what to do. It comes in step 3 and is the last thing on the screen, however an update ends, and it never changes the exit status. A good backup is one whose run did everything, the off-machine copy included. `backup.sh` then leaves a mark, `.last-good`, beside its files, because a recent file can be from a run that failed after writing it. A mark that is missing or whose file is gone counts as no backup. One that cannot be read, or that is from the future because the clock was put back, counts as not known, and the screen says so. The backup that an update makes leaves no mark. On a new install having none is normal, and the screen says that. The owner also decided, that same day, that a real restaurant does not open without the hourly backups set up and a recovery tried: the guide and the last screen of an install say it.
- **The server decides between install and update.** A database with an account or a venue is updated, even when the install never finished.
- **The API starts on a read-only database that has nothing to migrate.** Before, it ran `CREATE SCHEMA IF NOT EXISTS` on every start.

## Consequences

- Nobody can book or use the application from the rename until the opening: 20 to 40 seconds with a small database, about two minutes when a check from outside fails. It grows with the data, and with the load of the server: in one rehearsal on a saturated machine an update took ten minutes, about nine of them closed.
- During step 5 the pages load and every write fails with an error.
- If the power goes in step 5, the server comes back with the new version up and refusing writes until somebody repeats the command. The monitor on `/health/ready` is what tells them.
- If the power goes in the second between the opening and the deletion, the old database stays until the next run.
- An update needs free disk for about four times the database, and 8 GB in all.
- An instance can run a commit between two releases.
- The backup made by the update stays on the server for 30 days, the limit of ADR-0045, and is then deleted, also when it is the only one there. The owner decided this on 2026-12-26. It goes to a folder that only this script uses, `/var/backups/opencovers-actualizaciones`, and a timer, `opencovers-copias.timer`, deletes the old ones in that folder and nowhere else. The update sets it before it builds anything. Whatever else is scheduled, with its own days, is neither looked for nor touched: an earlier draft shared the folder and guessed from cron and systemd whether `backup.sh` ran, and it deleted backups that the owner meant to keep. The hourly job does not copy these off the machine. Each run of it copies the database itself.
- An instance whose `backup.sh` is from before the mark gets the warning on its first update with this command, even if its hourly backups work. The next hourly run leaves the mark. The screen says so.
- The age of the last good backup is as right as the server's clock. A clock put back by less than the age of the mark makes an old backup look recent, and nothing on the server tells. The next runs leave a new mark if they work.
- The mark says that the run ended well, not that the file can be restored. Only the restore drill shows that.
- The test booking proves that the new version can save one, not that every restaurant's settings work with it. Its restaurant is made up.
- A database administrator can still defeat this by hand: writing to `opencovers_antes`, or turning the setting off.
- `update.sh` run by hand does none of this.
- The provider's own firewall cannot be checked beforehand. If it keeps ports 80 and 443 closed, the install stops at its last check and says to open them.
- Behind a NAT that does not let the server reach its own public address, that last check fails too.

## Alternatives considered

- **Close the web while the update runs** (the earlier drafts). Anybody who runs `docker compose up -d` opens it again.
- **Keep the old database until a person deletes it.** Guests who asked to be erased would stay in it, out of reach of erasure and retention (ADR-0045).
- **Set `default_transaction_read_only` on the good database.** A failed update would have to change it back, and a session can turn it off. The rename needs neither.
- **Copy the database with `CREATE DATABASE ... TEMPLATE`.** Faster, and it proves nothing about the backup file.
- **Install the latest release tag.** No tag holds these scripts.
