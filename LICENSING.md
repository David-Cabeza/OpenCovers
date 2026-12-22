# Licensing

The decision is [ADR-0053](docs/adr/0053-licences-by-component.md).

| Path | Licence | Text |
| --- | --- | --- |
| `apps/api` (engine and HTTP API, with its tests and migrations) | AGPL-3.0-only | [apps/api/LICENSE](apps/api/LICENSE) |
| `apps/web` (staff app) | AGPL-3.0-only | [apps/web/LICENSE](apps/web/LICENSE) |
| `apps/widget` (booking widget) | Apache-2.0 | [apps/widget/LICENSE](apps/widget/LICENSE) |
| `apps/mcp` (MCP server) | Apache-2.0 | [apps/mcp/LICENSE](apps/mcp/LICENSE) |
| `docs/contract` (contract and conformance cases) | Apache-2.0 | [docs/contract/LICENSE](docs/contract/LICENSE) |
| Everything else: `apps/site`, `scripts/`, the rest of `docs/`, `db/`, `tools/`, `.github/` and the files at the root | Apache-2.0 | [LICENSE-APACHE](LICENSE-APACHE) |

The root [LICENSE](LICENSE) is the text of the AGPL-3.0. It covers the paths marked AGPL-3.0-only in this table, not the whole repository.

ADR-0053 has not decided the licence of the last row. It stays Apache-2.0 until it does. Connectors are Apache-2.0; there are none in the repository yet. Third-party files, such as the fonts, keep their own licences.

Apache-2.0 code must not import AGPL-3.0 code. `pnpm check:publication` fails when it does and names the file (`scripts/check-licences.mjs`). It reads imports, the paths in build configurations and package dependencies. It does not detect copied code, or a path built at run time.

## Versions already published

Everything published under Apache-2.0 stays under Apache-2.0, including the tags `v0.1.0` to `v0.3.1`, the `mcp-v*` tags and the `@opencovers/mcp` versions on npm. The last commit of `main` before the change is `f1130db`: up to it, the whole repository is Apache-2.0.

## Commercial licence

A commercial licence for the engine and the staff app is planned. It has no terms or price yet, and it is not on sale.

## Contributions

Outside code is not merged until a contributor licence agreement is in force. Code received earlier under Apache-2.0 is listed in [NOTICE](NOTICE).
