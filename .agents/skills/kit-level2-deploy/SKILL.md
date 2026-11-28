---
name: kit-level2-deploy
description: Deploy or check the kit on a real Firebase test project. Use when a task needs a deployed run, the time-to-live policy check, or the deployment checklist verified on a real project.
---
# Deploy to a real test project

Read step 9 of `docs/installation-guide.md`, "Keeping a test environment" in `docs/operations.md` and `docs/deployment-checklist.md` first. Use a test project of your own with no production data. Only its owner enables APIs, changes roles or approves a new project.

1. The deploying account's key goes only into the environment of the single command (`GOOGLE_APPLICATION_CREDENTIALS`), never into a file, a repository, a shell profile or a log. Do not use the broad Firebase login. Pass `--project <id>` on every command; never switch projects.
2. Build a throwaway functions folder outside the repository that depends on the packed kit (`npm pack`, with the tarball inside that folder).
3. Secrets: pipe each value into `firebase functions:secrets:set NAME --data-file -` from the environment of that one command. A signing secret comes from the endpoint's API answer straight into the secret; never print it. Deploy again after a secret changes.
4. Deploy, then create the time-to-live policy with the command `node scripts/ttl-policy.mjs command --project <id>` prints, and confirm with `node scripts/ttl-policy.mjs check --project <id>`.
5. Register a test-mode endpoint with the pinned API version, send signed test events, and read the event records and documents to confirm.
6. If the deploy names an API or a role it lacks, stop and send the project owner its exact name. Do not enable or add anything.
7. Tag every Stripe object you make (`kit_integration` and your run id) right after you make it. Never delete or archive an untagged object: others may use the same test account.
8. Record what you saw in an issue, not in the repository. Do not tear anything down without the project owner.

Stop at once on any live-mode key or object, a cost alert, or an error that suggests the wrong project.
