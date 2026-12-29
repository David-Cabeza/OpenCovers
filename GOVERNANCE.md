# Governance

## Maintainer

David Cabeza is the initial maintainer. The maintainer reviews flags, merges pull requests, and makes the final call when consensus is not reached. The one exception on merging is under [Pull requests](#pull-requests).

## Decisions

- Small changes use lazy consensus in the issue or pull request.
- Architecture, contract, and security decisions use an ADR in `docs/adr/`.
- A decision that changes the public contract needs an ADR and a conformance case.
- The maintainer has the final call until a maintainer team exists.

## Flags

Anyone can propose a flag. A flag is ready when it states the what, the why, the scope, the acceptance criteria, the dependencies, and a size. New issues carry `status:needs-triage`. When a flag is ready, a maintainer removes `status:needs-triage` and applies the `flag` label, plus `good first issue` when it suits newcomers. A contributor claims a flag by commenting on the issue. The maintainer assigns the issue to the contributor.

If an assigned flag has no draft pull request after seven days and no update, the maintainer unassigns it and it is open to claim again.

## Pull requests

A pull request needs one maintainer approval before it merges, and the maintainer merges it. The [one exception](docs/collaboration-security.md#who-merges) is for what the project's own agents write, and it is off until the maintainer turns it on. Code written outside the project always needs the maintainer's approval, whoever opens the pull request.

Every pull request also needs a green CI run. Security-sensitive changes need a second review. The reviewer checks the acceptance criteria, the evidence, and the absence of confidential material.

## Releases

No release ships without the maintainer. Before each one, every sensitive change merged since the previous one is reviewed again, in full ([Who merges](docs/collaboration-security.md#who-merges)).

The project uses semantic versioning after the public API stabilizes. Before 1.0, breaking changes are allowed with a changelog entry and a migration note.

## Becoming a maintainer

Contributors who land several flags, review other pull requests, and follow the code of conduct can be invited as maintainers. The current maintainer makes the invitation.
