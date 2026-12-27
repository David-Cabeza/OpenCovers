# Changelog entries

A pull request writes its changelog entry here, in a file of its own, and leaves `CHANGELOG.md` alone. Two pull requests then never edit the same lines.

Name the file after the change, such as `changes/cancel-seated.md`, and write in it what would go in `CHANGELOG.md`:

- One or more list items in English. Every line starts with `- `, or with two spaces when it continues an item. No headings and no blank lines.
- Start a change that breaks somebody with `**Breaking (HTTP API):**`, naming what it breaks.
- Write links from the root of the repository (`docs/adr/…`), because the text moves to `CHANGELOG.md`.

To prepare a version, run `node scripts/changelog.mjs` on a branch cut from `main`. It moves the entries to the top of "Unreleased", the newest first. Then move them under the version heading.
