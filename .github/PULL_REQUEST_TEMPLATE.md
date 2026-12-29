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
- [ ] If it touches a file of `.github/CODEOWNERS` or carries code written outside the project, the description says so and it waits for the owner's review.
- [ ] If it changes allergies or other guest data, erasure, consent, access, double bookings or venue isolation, the description says so: it is reviewed again before the next release.
- [ ] It has no auto-merge. The owner merges it, except as "Who merges" says (docs/collaboration-security.md, section 4).
