- **The site cannot be published with a malformed NIF.** `publish-site` checks the owner's tax id before it
  makes the list, also for an earlier commit, and stops with nothing to approve if it is not eight digits and their
  letter. The message names the secret and never shows its value ([deploy guide](docs/deploy.md#legal-details)).
