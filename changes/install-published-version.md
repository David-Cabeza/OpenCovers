- `scripts/instalar.sh` installs and updates to the latest published release whose `test` check succeeded, not to the
  tip of `main`. It shows the number before the yes, stops when there is none or when the release does not hold this
  command, and never goes to an older version
  ([ADR-0059](docs/adr/0059-one-command-installs-and-updates-an-instance.md)). It needs a release that holds this installer and whose
  `test` check succeeded. None published so far does, so it installs nothing until one does.
- `scripts/instalar.sh` no longer says that a program that listens only inside the server is open to the internet, and it
  stops on SSH on port 80 or 443 before it changes anything.
- The temporary key that an update of `scripts/instalar.sh` makes is kept in memory, so a server that loses power no
  longer keeps it on disk. Repeating the command removes one that a killed run left.
