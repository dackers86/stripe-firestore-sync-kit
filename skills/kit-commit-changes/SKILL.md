---
name: kit-commit-changes
description: Make small atomic commits with semantic messages on a correctly named branch. Use whenever you are about to commit or name a branch in this repository, and again before opening a pull request.
---
# kit-commit-changes

Keep the history a clear trail: one commit, one logical change.

## MUST rules
- The subject is `type(optional scope): summary`. Types: feat, fix, docs, refactor, test, ci, chore, style, perf, build, revert. Imperative, lower case, no full stop, at most 72 characters; the body says why; `BREAKING CHANGE:` in the footer when behaviour breaks.
- Each commit is ONE logical change, with its tests and docs, and builds and passes on its own. A code change and its test change go in the same commit. Never mix unrelated changes.
- No wip, fixup, squash or placeholder commits. Fold a follow up fix into the commit it belongs to before review.
- Branch names: `username/short-name` or `feature-name/short-description`, lower case, dashes, at most three words per part; `main` is exempt.
- A pull request is one small change. If the range holds many commits or files, split the work into several pull requests.
- No internal notes, slice or sprint labels, names from internal chat, review chatter, internal paths, tool or model names, trailers or secrets in any message or branch name.

## Steps
1. Check the branch name: `node scripts/standards-check.mjs branch "$(git branch --show-current)"`.
2. Stage one logical change. Read the diff (`git diff --cached --stat`). If it holds two concerns, unstage and split it.
3. Write the message and check it: `node scripts/standards-check.mjs commit "<message>"`.
4. Repeat for the next change.

## Checklist to finish (run it, then report it)
- [ ] `node scripts/standards-check.mjs commits origin/main..HEAD` prints `0 violation(s)`
- [ ] `node scripts/standards-check.mjs hygiene .` prints `0 violation(s)`
- [ ] Every commit has its tests in the same commit, and `npm run ci` passes
- [ ] The branch name check prints `0 violation(s)`
