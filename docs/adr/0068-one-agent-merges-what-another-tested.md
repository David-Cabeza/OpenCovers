# ADR-0068: One agent merges what two others tested and tried to break

- Status: Accepted (maintainer, 2026-12-28), and off until the maintainer turns it on
- Date: 2026-12-28
- Deciders: the maintainer

## Context

Agents write most of the code, and the maintainer reviews and merges every pull request, so every change waits for one person. Since 2026-12-27, `.github/CODEOWNERS` names the files whose changes the maintainer must approve. The maintainer wants only those to wait, and wants no other change to enter on the word of a single agent.

## Decision

- One agent, the one the maintainer has put in charge, may merge a pull request that has every check green, touches no file with an owner in `.github/CODEOWNERS`, and has a "yes" on that exact commit from two different agents that did not write any of it: one that tested it and one that tried to break it. No folder and no kind of change gets by with one.
- What touches the list waits for the maintainer, and so does code written outside the project. A change to allergies, erasure, access, double bookings or venue isolation waits only for one of those two reasons.
- No release ships without the maintainer. Before each one, every sensitive change merged since the previous one is reviewed again, in full.
- The rule is off until the maintainer turns it on. Until then the maintainer reviews and merges everything. The maintainer turns it off again before the first real restaurant uses OpenCovers. The full rule and its state are in [collaboration security, "Who merges"](../collaboration-security.md#who-merges).

## Consequences

- **What is lost: while the rule is on, a change to erasure, access or venue isolation can reach `main` and the hosted demo without any person having read it.** The same goes for every other change outside the list. The review before a release comes later. An instance that `scripts/instalar.sh` installed updates to the latest published release, not from `main` ([ADR-0059](0059-one-command-installs-and-updates-an-instance.md)), so it gets the change after that review. Publishing the site still waits for the maintainer ([ADR-0061](0061-the-owner-publishes-the-site.md)).
- The list in `.github/CODEOWNERS` now decides what the maintainer reads before a merge.
- The files of the single screen walks have no owner, and a walk that was cut short can still end green. The two agents have to read a change to a walk, not only its result.
- GitHub can hold a pull request that touches the list or has a red check. It cannot tell which agent merges, or whether each "yes" came from an agent that did not write the change: that part depends on the maintainer's computers.
- The rule does not stop an agent that sets out to use the maintainer's account.

## Alternatives considered

- **The maintainer merges everything.** The safest, and what happens while the rule is off. Every change waits for one person.
- **The maintainer also reads every change to erasure, guest data, access or venue isolation.** A person reads each one, and each one waits for that person. Rejected by the maintainer for the time before the first real restaurant.
- **One other agent, which tests the change.** It shows that the change works and does not look for how it fails. Rejected.
- **The agent that wrote a change merges it.** Nobody else has to have tested it. Rejected.
- **Auto-merge once CI is green.** The same problem, and CI does not cover everything. Rejected.
- **One required approval on GitHub.** The author of a pull request cannot approve it, so with one maintainer it blocks the pull requests opened with that account. Rejected until there is a second maintainer.
