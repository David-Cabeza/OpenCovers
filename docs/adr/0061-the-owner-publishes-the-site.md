# ADR-0061: The owner publishes the site, one commit at a time

- Status: Proposed
- Date: 2026-12-25
- Deciders: David Cabeza

## Context

Every push to `main` published opencovers.dev, so the owner's review of the pull request was also the review of the public texts, the privacy page and the terms included. The owner wants pull requests to merge without that review and to keep the decision on what the site says.

Agents work with the owner's GitHub account, so GitHub cannot tell an agent's action from the owner's.

## Decision

- A push to `main` builds the site and publishes nothing.
- Publishing is a run of `publish-site` started by hand, from the owner's account, with the full SHA of a commit of `main`. It builds that commit and waits for approval in the `github-pages` environment, whose required reviewer is the owner.
- Before the approval, the run lists what changes compared with the published site. No file that changes may be left out. The list compares two builds, not two versions of the source, because the build writes texts from data files into the pages. It cuts each file into pieces that put together give the file back, so a change is either shown as a text, with how many times and where, or named with its file as one the list cannot explain.
- Each version is built on a machine of its own, without the owner's legal details. Another job, which builds nothing, fills them in, makes the list and uploads the site that `publish` deploys. That is the only list to approve.
- The publish job checks three things after the approval and before the deploy. The run has an approval, so a missing reviewer rule stops publishing instead of opening it. No other publication is under way. The published commit is still the one the list was compared with.
- A new request cancels the ones that still wait, and never one that is publishing. The publish job has no concurrency group: GitHub gives the group to the job that waits for approval, so an unanswered run would block the next publication and any step back.
- The published commit is read from GitHub's record of deployments. The deployment's address carries it, because the record itself names the commit the run started on. Only the records and statuses that the owner's account created count, so a run that another account started is refused.
- Going back is the same act with an earlier commit.

### The demo

The owner accepted on 2026-12-25 that the demo keeps updating by itself on each merge, although it can be ahead of the privacy page. There is one condition. A pull request that changes what data the demo collects or stores is marked for the owner to decide, and does not merge until the page that explains the change is published.

## Consequences

- The site can be behind `main`. `status.json`, the roadmap and the legal pages reach readers only when the owner publishes.
- The condition on the demo rests on whoever writes and reviews the pull request. No check enforces it.
- The setting has to be on before this workflow merges. Until it is, running an old run again publishes without approval.
- It stops accidents and automation, not an agent that sets out to publish with the owner's account. [The deploy guide](../deploy.md#what-the-approval-stops) says what gets through and what would close it.
- Publishing needs both versions to build, about a minute.

## Alternatives considered

- **Keep the push trigger and only add the reviewer.** Each merge would leave a run waiting and send a notice, and without the setting every merge would publish.
- **A concurrency group that cancels.** It would also cut a publication under way.
- **`workflow_dispatch` without the environment.** Whoever starts the run publishes, and agents start runs. The list would arrive after the decision.
- **A `production` branch or a tag.** Agents can push both with the owner's account, and the texts would need another place to be read.
- **Compare the source files.** Shorter, but it shows code, and misses what the build derives.
