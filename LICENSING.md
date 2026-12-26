# Licensing

The decision is [ADR-0062](docs/adr/0062-the-engine-and-the-staff-app-under-the-fsl.md).

| Path | Licence | Text |
| --- | --- | --- |
| `apps/api` (engine and HTTP API, with its tests and migrations) | FSL-1.1-ALv2 | [apps/api/LICENSE](apps/api/LICENSE) |
| `apps/web` (staff app) | FSL-1.1-ALv2 | [apps/web/LICENSE](apps/web/LICENSE) |
| `apps/widget` (booking widget) | Apache-2.0 | [apps/widget/LICENSE](apps/widget/LICENSE) |
| `apps/mcp` (MCP server) | Apache-2.0 | [apps/mcp/LICENSE](apps/mcp/LICENSE) |
| `docs/contract` (contract and conformance cases) | Apache-2.0 | [docs/contract/LICENSE](docs/contract/LICENSE) |
| Everything else: `apps/site`, `scripts/`, the rest of `docs/`, `db/`, `tools/`, `.github/` and the files at the root | Apache-2.0 | [LICENSE-APACHE](LICENSE-APACHE) |

The root [LICENSE](LICENSE) is the text of the FSL-1.1-ALv2. It covers the paths marked FSL-1.1-ALv2 in this table, not the whole repository.

Connectors are Apache-2.0; there are none in the repository yet. Third-party files, such as the fonts, keep their own licences. [NOTICE](NOTICE) lists the code that people outside the project wrote.

## What the FSL says, in plain words

FSL-1.1-ALv2 is the Functional Source License 1.1 with Apache-2.0 as its future licence. It makes OpenCovers source-available: anyone can read the code, run it and change it, within its terms. The [text](LICENSE) is what counts. This summary adds nothing to it and leaves details out, and no lawyer has reviewed it.

- **What it permits.** Any purpose that is not a "Competing Use". The text names four: "for your internal use and access", "for non-commercial education", "for non-commercial research", and "in connection with professional services that you provide to a licensee using the Software in accordance with these Terms and Conditions".
- **What it does not permit.** A "Competing Use" is making the software available to others in a commercial product or service that does any of these:
  1. It takes the place of the software.
  2. It takes the place of another product or service that we offer using the software, if that one exists on the day we make that version available.
  3. It offers the same functionality, or substantially similar.
- **What it asks of a copy.** Whoever passes it on, changed or not, includes the terms or a link to them and keeps the copyright notices ("Redistribution").
- **What else it has.** The patent licence ends for whoever claims that the software infringes a patent ("Patents"), and there is no right to our trademarks beyond saying where the software comes from ("Trademarks").

Apart from the licence, the owner of the project makes a commitment of their own: the whole program is free for every restaurant, also for one that hosts it itself. The FSL does not say that.

## Versions already published

Versions 0.3 and earlier stay under Apache-2.0, and what we published under AGPL-3.0 stays under AGPL-3.0. Each version we publish under FSL-1.1-ALv2 also becomes available under Apache-2.0 two years after we make it available.

- **Apache-2.0.** Every `v0.1`, `v0.2` and `v0.3` tag. They number the engine, the staff app and the widget together. The MCP server has numbers of its own and stays under Apache-2.0: every `mcp-v*` tag, and `@opencovers/mcp` on npm from 0.1.0. In `main`, the whole repository up to the commit `f1130db`.
- **AGPL-3.0-only.** `apps/api` and `apps/web` in the commits of `main` after `f1130db` and before the one that put the FSL text in `LICENSE`, and in the public branches that hold any of those commits. They hold the text of that licence. No release and no npm package carried it.
- **FSL-1.1-ALv2.** `apps/api` and `apps/web` from that commit on. The first release that carries it is numbered 0.4.0 or later. The two years run apart for each version, from the day it is published. The authors of the licence count [pushing a commit](https://fsl.software) as publishing a version.

## Where the text of the FSL comes from

[FSL-1.1-ALv2.template.md](https://github.com/getsentry/fsl.software/blob/dba73c494822255c92563984358fab5c97828cbc/FSL-1.1-ALv2.template.md) in the repository of its authors, the same file that [fsl.software](https://fsl.software/FSL-1.1-ALv2.template.md) serves. Its SHA-256 is `36b6082235c0a2105174927fc57cc6ae9c41f45a08af2bdcaee18a8dace56177`. Our copies differ from it only in the copyright line, which the template leaves blank.

## Other uses

For a use that the FSL does not allow, write first to [locales@opencovers.dev](mailto:locales@opencovers.dev).

## Name and logo

The licences cover the code. They give no permission to use the OpenCovers name or logo, except to say where the software comes from (Apache-2.0, section 6; FSL-1.1-ALv2, "Trademarks"). If you publish a changed version, give it a name and a logo of its own. The name is provisional, and we do not claim that it is a registered trademark.

## What the check covers

`pnpm check:publication` (`scripts/check-licences.mjs`) fails, and names the file, when:

- Apache-2.0 code imports FSL code, or has the same eight lines of code in a row as an FSL file.
- One of the licence texts in the table is missing or has been changed.
- [NOTICE](NOTICE) or [apps/web/NOTICE](apps/web/NOTICE) is missing, or has lost one of its two notices.
- A package or an image does not carry exactly its own licence label.
- A text that is not a historical record has one of a short list of phrases, in English or Spanish, that are no longer true of the project (`CLAIM` in the script).

It is a guard against slips, not a proof. These get past it, and a person has to look for them:

- **False sentences in other words.** A text that gives the wrong licence to a folder, a licence header inside a code file, a synonym, another language, or words inside an image or a video. It does not read the old entries of the changelog or the decisions that this one replaces, and it does not read new changelog entries either.
- **Copies that are shorter, rewritten or laid out in other lines**, and code pasted into a document.
- **Imports hidden from a text search.** A dependency under another name, a comment inside the `import(…)`, `import.meta.glob`, or a path built at run time.
- **A new folder that has no licence text of its own**, and a third-party file that arrives without its notice.

## Contributions

Outside code is not merged until a contributor licence agreement is in force. Code received earlier under Apache-2.0 is listed in [NOTICE](NOTICE).
