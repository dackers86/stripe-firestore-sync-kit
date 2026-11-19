---
name: kit-run-tests
description: Run the repository's gates (lint, typecheck, tests, bundle check) in test mode only and report the exact results. Use before saying any change is done, before opening a pull request, or when asked whether the repository is healthy.
---
# kit-run-tests

Run the checks and report what actually happened. Never say "done" or "passing" without the command output.

## Steps
1. Read the bundle page `okf/playbooks/run-the-tests.md` and `okf/concepts/test-mode-only.md`.
2. Run the scripts that `package.json` defines for lint, typecheck, tests and the bundle check (for example `npm run lint`, `npm run typecheck`, `npm test`, `npm run okf:check`). If a script the playbook names does not exist, say so; do not invent one.
3. Report, per command: the exit code and the pass counts or error lines, copied from the output.
4. If something fails, show the first failing output, find the cause, fix the smallest thing, and run the whole set again. Report both runs.

## Rules
- Test mode only: never use a live key, a live account or a deployment. If a test seems to need a real key, stop and ask the owner.
- Never print, log or store a secret. Secrets come from the environment, never from files in the repository.
- Do not install tools the owner has not approved (the tests use emulators and signed fixtures only).
- End your report with what you did NOT run (for example emulator tests that do not exist yet).
