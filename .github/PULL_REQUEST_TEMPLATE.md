## Why

Link the flag or issue and state the problem it solves.

## What changed

A short list.

## Evidence

Commands you ran and their output (typecheck, lint, tests), or a link to the verification. For a change to a flow in `docs/feature-map.md`, the `verify-flow` job summary is the evidence: link it. A summary of the diff is not evidence. For a documentation change, name the files you read and the check you ran.

## Checklist

- [ ] This pull request links one flag or issue.
- [ ] I added or updated tests where behavior changed.
- [ ] I updated the documentation.
- [ ] Does this PR build a Proposed ADR? Update its Status.
- [ ] I did not include confidential third-party material, API keys, or guest data.
- [ ] I read CONTRIBUTING.md.
- [ ] This pull request adds no dependency, or the description justifies each one (see docs/collaboration-security.md).
- [ ] This pull request adds no external URL, badge, tracker or remote script.
- [ ] If it touches a sensitive path (docs/collaboration-security.md, section 5), the description names which ones.
- [ ] Agent-authored: an AI agent wrote this pull request.
- [ ] If this fixes a mistake that was corrected before, the same change adds a lint rule, a test or a redesign so it cannot happen again (or the description says why not).
- [ ] It waits for the owner's review and is not auto-merged. The only exception is the owner's merge check, while it is on and merges are not stopped (docs/collaboration-security.md, section 4).
- [ ] If it touches erasure, venue isolation or access (sign-in, API keys, members and invitations), has a migration that deletes or rewrites data, or carries code written outside the project, the description says so. It always waits for the owner's review, without exception.
