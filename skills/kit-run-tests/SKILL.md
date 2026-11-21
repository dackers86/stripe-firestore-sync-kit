---
name: kit-run-tests
description: Run the repository's checks (lint, typecheck, tests, bundle check, standards checks) in test mode only and report the exact results. Use before saying any change is done, before opening a pull request, or when asked whether the repository is healthy.
---
# kit-run-tests

Run the checks and report what actually happened. Never say "done" or "passing" without the command output.

## MUST rules
- Test mode only: never use a live key, a live account or a deployment. If a test seems to need a real key, stop and ask the owner.
- Never print, log or store a secret. Secrets come from the environment, never from files in the repository.
- Do not install tools the owner has not approved (the tests use emulators and signed fixtures only).
- Report only what you ran. State what you did NOT run as a fact ("not run against the real Stripe API").
- Do not put internal notes, labels, hashes or tooling names in a commit message or pull request when you report the result there.

## Steps
1. Read `okf/playbooks/run-the-tests.md` and `okf/concepts/test-mode-only.md`.
2. Run the scripts that `package.json` defines for lint, typecheck, tests and the bundle check (for example `npm run lint`, `npm run typecheck`, `npm test`, `npm run okf:check`), then `npm run hygiene` and `npm run test:standards`. If a script a playbook names does not exist, say so; do not invent one.
3. If something fails, show the first failing output, find the cause, fix the smallest thing, and run the whole set again.

## Checklist to finish (run it, then report it)
- [ ] `npm run ci` exits 0
- [ ] `npm run test:standards` exits 0
- [ ] Your report lists, per command, the exit code and the pass counts copied from the output
- [ ] Your report ends with what you did not run
