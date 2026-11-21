# AGENTS.md

Instructions for coding agents and people working in this repository. Read `okf/index.md` first: it is the maintainers' guide.

## What this repository is

A Firebase function kit for Stripe checkout and webhooks. It is private, runs in Stripe test mode only, and is not affiliated with Stripe.

## Set up, build and test

```
npm ci
npm run lint
npm run typecheck
npm test
npm run okf:check
npm run ci
```

All of them must pass before a pull request. Do not report a command as passing without its output.

## Boundaries

- Test mode only: never a live key, a live account, real card data or a deployment.
- Never put a secret in a file, a log, a fixture, a commit message or a pull request.
- Nothing is public until the repository owner says so.

<!-- standards:start -->

## Engineering standards (MUST rules for every change)

Follow these rules for every commit, branch and pull request. Each rule can be checked with `scripts/standards-check.mjs`.

1. COMMITS ARE SEMANTIC. The subject is `type(optional scope): summary`. Types: feat, fix, docs, refactor, test, ci, chore, style, perf, build, revert. Write the summary in the imperative, in lower case, with no full stop, in at most 72 characters. The body says why. Put `BREAKING CHANGE:` in the footer when behaviour breaks. No tool or model names, no trailers.
2. COMMITS ARE SMALL AND ATOMIC. One logical change per commit, with its tests and docs. Each commit builds and passes on its own. A code change and its test change go in the same commit. Never mix unrelated changes; never commit work in progress (no wip, fixup, squash or placeholder commits).
3. BRANCH NAMES ARE SHORT. `username/short-name` for your own working branch, or `feature-name/short-description` for a shared feature branch. Lower case, words joined by dashes, at most three words per part. `main` is exempt.
4. A PULL REQUEST IS ONE SMALL, REVIEWABLE CHANGE. Split large work into several pull requests. The body has three parts, in this order: `## Description` (what it does and why), `## Acceptance criteria` (a checkbox list of checkable items, each `- [ ] ...`; all must be ticked before merge), `## Testing` (only notes a reviewer can use: the exact command to run it; 3 to 6 short plain statements of what was checked, for example "a valid request returns a checkout link"; one line saying what was NOT tested, as a fact; an image, recording or terminal capture only where it helps; write "not applicable: reason" for a documentation only change). Testing never contains head hashes, floors, scan or script names, mutation or "deliberate break" counts, or coverage numbers.
5. NO INTERNAL NOTES ON GITHUB. Never write slice, sprint or ticket labels, names of agents, teams or people from internal chat, chatter about who reviewed or approved the work, internal file paths, or tool and model names in a commit message, branch name, pull request, issue or comment. Describe the system and the change only.
6. NO SECRETS. Never put a key, token or password in code, a message, a pull request or an image.
7. MERGING. A pull request is squash-merged when every acceptance criterion is ticked on verified facts and the checks are green: one clean commit on main with a conventional title (a trailing `(#number)` is fine) and a body that says what changed and why, with no list of intermediate commits.
8. NOTHING IS PUBLIC until the repository owner says so.
9. WORKING REPOSITORIES ARE TIMELESS. A working repository holds only product, code and timeless documentation: never commit dated test or audit reports, run logs, run-time stamps, personal notes or anecdotes, first-person narration, status commentary beyond a one-line maturity label, names of people or agents, or process chatter. Keep a report in an issue or a pull request, not in the tree. The hygiene check looks at file names, dates and run stamps in a README, first-person pronouns in documentation, internal wording and names on the private list, to-do markers (any case, also inside comments), and a README status label longer than 40 characters after `Status:` (one sentence, first status line only); whether a paragraph is an anecdote or a status story, a personal note, or a name that is not on the private list is left to the author and the reviewer. Names of individual people are not detected unless they are on the private list. A changelog, a sources list with read-on dates, a table of supported and planned features, and dates or pronouns inside code examples are fine. A justified exception is a line in `.hygiene-allow` (`RULE path-glob reason`) or a `hygiene-allow: RULE reason` marker next to the line.

BEFORE YOU OPEN A PULL REQUEST run these and fix every violation (each prints `0 violation(s)` when clean):

- `node scripts/standards-check.mjs commits origin/main..HEAD`
- `node scripts/standards-check.mjs branch "$(git branch --show-current)"`
- `node scripts/standards-check.mjs pr pr-body.md` (checks the three parts, the checkbox criteria and the Testing notes)
- `node scripts/standards-check.mjs terms pr-body.md` and `node scripts/standards-check.mjs secrets pr-body.md`
- `node scripts/standards-check.mjs hygiene .` (the files of the repository, not the pull request text)
  When preparing the squash merge: `node scripts/standards-check.mjs squash title.txt body.txt`.
  A clean result is not a review: the checks look for patterns and cannot judge whether a change is right.

<!-- standards:end -->

## Where to look

- `okf/`: how to set up, run tests, change code, commit, open a pull request and update the guide.
- `skills/`: short task skills for agents (run the tests, commit changes, check a pull request, update the guide).
