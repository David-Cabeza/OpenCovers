# ADR-0063: An agent merges only through the owner's check

- Status: Accepted (owner, 2026-12-25, 2026-12-26 and 2026-12-27, in the instructions that led to pull request [#854](https://github.com/David-Cabeza/OpenCovers/pull/854); see [What the owner decided, and when](#what-the-owner-decided-and-when)). The check is off.
- Date: 2026-12-27
- Deciders: David Cabeza

## Context

Agents write most of the code, and until now the owner reviewed and merged every pull request. On 2026-12-26 the owner asked that the agent that wrote a change also merges it, only through a check of the owner's, without giving agents a free hand on `main`.

Agents work with the owner's GitHub account, so GitHub cannot tell an agent's merge from the owner's.

## Decision

- The agent that wrote a pull request may merge it through the merge check, a program on the owner's machine, while the check is on and merges are not stopped. Every other way to merge stays forbidden to every agent, whoever asks.
- The check is off until the owner turns it on. Accepting this record or merging its pull request does not turn it on. While it is off, or while merges are stopped, the owner reviews and merges every pull request.
- The rules, the full list of what stays with the owner and the stop are in [collaboration security, section 4](../collaboration-security.md#the-merge-check).

### What the owner decided, and when

- **2026-12-25.** The check is turned off before the first real restaurant uses OpenCovers, and the owner decides again.
- **2026-12-26.** The agent that wrote a pull request merges it, only through the check, while the check is on and merges are not stopped. A direct merge stays forbidden to every agent.
- **2026-12-27.** Changes to erasure, venue isolation and access always wait for the owner's review, also while the check is on.

### What the owner stops reviewing

While the check is on and merges are not stopped, a change outside the list in section 4 can merge without the owner reading it. Examples are the screens of the staff app that show guest data, the texts of the site on `main` (publishing them stays with the owner), a new version of a dependency already in use, and a change to a decision already written, if no agent marks it.

### What stays with the owner

- Changes to erasure, venue isolation and access (sign-in, API keys, members and invitations), always.
- The rest of the list in section 4, such as migrations that delete or rewrite data, what data the demo collects, legal texts, deploys, agent rules, code written by anyone outside the project, and a dependency that the project does not use yet.
- Conditions the owner set in earlier records: trying the view of [ADR-0020](0020-monetization-and-premium-floor-plan.md) before its pull request merges, and reviewing and merging the four pull requests of [ADR-0060](0060-a-mail-that-fails-is-sent-later.md). The agent that opens one of those marks it for the owner.

### When it ends

The owner turns the check off before the first real restaurant uses OpenCovers, and decides again (decided on 2026-12-25).

## Consequences

- A change that no person has read can reach `main` and the demo. It can also reach any server that is installed or updated afterwards with the command of [ADR-0059](0059-one-command-installs-and-updates-an-instance.md), which takes the newest commit of `main` that passed its `test` check, not a release. Publishing the site still waits for the owner ([ADR-0061](0061-the-owner-publishes-the-site.md)).
- The check trusts the CI and what the agents say they did. It does not judge the code, and it does not run the test suite. It repeats only the type, lint and document checks on the change together with the current `main`.
- It depends on agents marking what belongs to the owner.
- It cannot stop an agent that ignores the rules and uses the owner's account.
- The texts that say the check is off, with their date, have to change when the owner turns it on.

## Alternatives considered

- **Rejected as the permanent rule: the owner merges everything.** It is the safest, and it is what happens while the check is off. With it, every change waits for one person.
- **Rejected, and forbidden: a direct merge by an agent, or auto-merge, once CI is green.** Nobody else would have tested the change or tried to break it, and nothing would hold back what belongs to the owner.
- **Rejected: required approvals on GitHub.** GitHub does not let the author of a pull request approve it, and agents and the owner share the account ([section 6](../collaboration-security.md#6-maintainer-only-github-settings-checklist)).
- **Rejected by the owner on 2026-12-27: erasure, venue isolation and access through the check.** They always wait for the owner's review. The first text of this change let them through.
