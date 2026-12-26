# ADR-0063: An agent merges only through the owner's check

- Status: Accepted (owner, 2026-12-26 and 2026-12-27, in the instructions for pull request [#854](https://github.com/David-Cabeza/OpenCovers/pull/854)). The check is off.
- Date: 2026-12-27
- Deciders: David Cabeza

## Context

Agents write most of the code, and until now the owner reviewed and merged every pull request. The owner wants the agent that wrote a change to merge it, without giving agents a free hand on `main`.

Agents work with the owner's GitHub account, so GitHub cannot tell an agent's merge from the owner's.

## Decision

- The agent that wrote a pull request may merge it through the merge check, a program on the owner's machine, while the owner has it on. Every other way to merge stays forbidden to every agent, whoever asks.
- The check is off until the owner turns it on. Accepting this record or merging its pull request does not turn it on. While it is off, or while merges are stopped, the owner reviews and merges every pull request.
- The rules, the full list of what stays with the owner and the stop are in [collaboration security, section 4](../collaboration-security.md#the-merge-check).

### What the owner stops reviewing

While the check is on, a change outside that list can merge without the owner reading it. That includes other changes to guest data, such as the guest search, and migrations that neither delete nor rewrite data.

### What stays with the owner

- Changes to erasure, venue isolation and access, always. The owner confirmed this on 2026-12-27.
- The rest of the list in section 4, such as migrations that delete or rewrite data, what data the demo collects, legal texts, deploys, agent rules, and code written by anyone outside the project.
- Conditions the owner set in earlier records: trying the view of [ADR-0020](0020-monetization-and-premium-floor-plan.md) before its pull request merges, and reviewing and merging the four pull requests of [ADR-0060](0060-a-mail-that-fails-is-sent-later.md). The agent that opens one of those marks it for the owner.

### When it ends

The owner turns the check off before the first real restaurant uses OpenCovers, and decides again.

## Consequences

- A change can reach `main`, and the demo, with no person having read it. Publishing the site still waits for the owner ([ADR-0061](0061-the-owner-publishes-the-site.md)).
- The check trusts the CI and what the agents say they did. It does not judge the code, and it does not run the test suite. It repeats only the type, lint and document checks on the change together with the current `main`.
- It depends on agents marking what belongs to the owner.
- It cannot stop an agent that ignores the rules and uses the owner's account.
- The texts that say the check is off, with their date, have to change when the owner turns it on.

## Alternatives considered

- **The owner keeps merging everything.** The safest, and what happens while the check is off. The owner does not want every change to wait for that.
- **Agents merge directly, or with auto-merge, once CI is green.** Nobody else would have tested the change or tried to break it, and nothing would hold back what belongs to the owner.
- **Required approvals on GitHub.** GitHub does not let the author of a pull request approve it, and agents and the owner share the account ([section 6](../collaboration-security.md#6-maintainer-only-github-settings-checklist)).
- **Let erasure, venue isolation and access through the check too.** The first text of this change did. The owner refused it on 2026-12-27.
