---
name: kit-ship-a-change
description: Take one change from the first commit to a pull request ready for review. Use when you are about to run the checks, commit, name a branch, or write a pull request description in this repository.
---
# Ship a change

The rules are in `AGENTS.md` and enforced by `scripts/standards-check.mjs`; this is the order of work.

1. Name the branch and check it: `node scripts/standards-check.mjs branch "$(git branch --show-current)"`.
2. Write the failing test first, then the code. Stage one change (the commit rules are in `AGENTS.md`); read `git diff --cached --stat`; if it holds two concerns, unstage and split.
3. Choose the scope and the type: the scope is the folder or area that the change touches (for example `webhook` for `src/webhook`), or `*` for a change generic across all modules, never `*` for a change to one module; the type follows the files: only documentation files is `docs`, only workflow files is `ci`, only tests is `test`. For example: `fix(webhook): accept a body of exactly the size limit`. Then check the message before you commit: `node scripts/standards-check.mjs commit "<message>"`.
4. Run `npm run ci`. If something fails, show the first failing output, fix the smallest cause, run the whole set again.
5. If the change touches a store or the subscription sync, also run `npm run test:emulator` by hand (a Java runtime is needed; run one emulator command at a time).
6. Write the pull request body into a file from `.github/pull_request_template.md`, then run:
   - `node scripts/standards-check.mjs pr pr-body.md`
   - `node scripts/standards-check.mjs terms pr-body.md`
   - `node scripts/standards-check.mjs secrets pr-body.md`
   - `node scripts/standards-check.mjs commits origin/main..HEAD`
   - `node scripts/standards-check.mjs hygiene .`
7. Rebase on `origin/main` only if `git merge-tree --write-tree origin/main HEAD` shows a conflict (a base behind main is not a reason). Push only your own branch.
8. For the squash merge write the title and body to two files and run `node scripts/standards-check.mjs squash title.txt body.txt`.

Report each command with its exit code and the counts copied from its output, and end with what you did not run (for example "not run against the real Stripe API"). Test mode only: never a live key or account. This skill does not deploy; use `kit-level2-deploy` for the test project.
