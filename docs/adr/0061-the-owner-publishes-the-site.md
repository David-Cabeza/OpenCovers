# ADR-0061: The owner publishes the site, one commit at a time

- Status: Proposed
- Date: 2026-12-25
- Deciders: David Cabeza

## Context

Every push to `main` published opencovers.dev, so the owner's review of the pull request was also the review of the public texts, the privacy page and the terms included. The owner wants pull requests to merge without that review and to keep the decision on what the site says.

Agents work with the owner's GitHub account, so GitHub cannot tell an agent's action from the owner's.

## Decision

- A push to `main` builds the site and publishes nothing.
- Publishing is a run of `deploy-site` started by hand with the full SHA of a commit of `main`. It builds that commit and waits for approval in the `github-pages` environment, whose required reviewer is the owner.
- Before the approval, the run lists every public sentence that is added, changed or removed compared with the published site, in every language. It compares two builds, not two versions of the source, because the build writes texts from data files into the pages. A changed file with no sentence that can be read is named.
- The publish job checks two things after the approval and before the deploy. The run has an approval, so a missing reviewer rule stops publishing instead of opening it. The published commit is still the one the list was compared with.
- The published commit is read from GitHub's record of deployments. The deployment's address carries it, because the record itself names the commit the run started on.
- Going back is the same act with an earlier commit.

## Consequences

- The site can be behind `main`. `status.json`, the roadmap and the legal pages reach readers only when the owner publishes.
- The demo keeps deploying on each merge, so it can run ahead of the privacy page that describes it.
- It stops accidents and automation, not an agent that sets out to publish with the owner's account. [The deploy guide](../deploy.md#what-the-approval-stops) says what gets through and what would close it.
- Publishing needs both versions to build, about a minute.

## Alternatives considered

- **Keep the push trigger and only add the reviewer.** Each merge would leave a run waiting and send a notice, and without the setting every merge would publish.
- **`workflow_dispatch` without the environment.** Whoever starts the run publishes, and agents start runs. The list would arrive after the decision.
- **A `production` branch or a tag.** Agents can push both with the owner's account, and the texts would need another place to be read.
- **Compare the source files.** Shorter, but it shows code, and misses what the build derives.
