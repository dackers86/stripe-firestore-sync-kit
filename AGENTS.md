# AGENTS.md

Instructions for coding agents and people working in this repository: a Firebase function kit for Stripe checkout and webhooks, private, Stripe test mode only, not affiliated with Stripe. Read `okf/index.md` first.

Run `npm ci && npm run ci`; all must pass before a pull request, and never report a command as passing without its output. Never use a live key, a live account or real card data. Deploy only to the dedicated test project that the repository owner names, following `docs/deployment-checklist.md`.

<!-- standards:start -->

## Engineering standards (MUST rules for every change; `scripts/standards-check.mjs` checks them)

1. COMMITS ARE SEMANTIC: `type(optional scope): summary`. Types: feat, fix, docs, refactor, test, ci, chore, style, perf, build, revert. Imperative, lower case, no full stop, at most 72 characters; the body says why; `BREAKING CHANGE:` in the footer when behaviour breaks; no tool or model names, no trailers.
2. COMMITS ARE SMALL AND ATOMIC: one logical change with its tests and docs, and each builds and passes on its own. A code change and its test change go in the same commit. Never mix unrelated changes; no wip, fixup, squash or placeholder commits.
3. BRANCH NAMES ARE SHORT: `username/short-name` for your own branch, or `feature-name/short-description` for a shared feature branch; lower case, dashes, at most three words per part. `main` is exempt.
4. A PULL REQUEST IS ONE SMALL, REVIEWABLE CHANGE; split large work. The body has three parts, in this order: `## Description` (what and why), `## Acceptance criteria` (a checkbox list of checkable items, each `- [ ] ...`, all ticked before merge), `## Testing` (only notes a reviewer can use: the exact command; 3 to 6 short plain statements of what was checked; one line saying what was NOT tested, as a fact; an image, recording or terminal capture only where it helps; "not applicable: reason" for a documentation only change). Testing never contains head hashes, floors, scan or script names, mutation or "deliberate break" counts, or coverage numbers.
5. NO INTERNAL NOTES ON GITHUB: never write slice, sprint or ticket labels, names of agents, teams or people from internal chat, chatter about who reviewed or approved the work, internal file paths, or tool and model names in a commit message, branch name, pull request, issue or comment. Describe the system and the change only.
6. NO SECRETS: never put a key, token or password in code, a file, a log, a fixture, a message, a pull request or an image.
7. MERGING: a pull request is squash-merged when every acceptance criterion is ticked on verified facts and the checks are green: one clean commit on main with a conventional title (a trailing `(#number)` is fine) and a body that says what changed and why, with no list of intermediate commits.
8. NOTHING IS PUBLIC until the repository owner says so.
9. WORKING REPOSITORIES ARE TIMELESS: only product, code and timeless documentation. Never commit dated test or audit reports, run logs, run-time stamps, personal notes or anecdotes, first-person narration, status commentary beyond a one-line maturity label, names of people or agents, or process chatter; keep a report in an issue or a pull request, not in the tree. A changelog, a sources list with read-on dates, a table of supported and planned features, and dates or pronouns in code examples are fine. The hygiene check cannot judge anecdotes, status stories, personal notes or names that are not on the private list: the author and reviewer do. A justified exception is a line in `.hygiene-allow` (`RULE path-glob reason`) or a `hygiene-allow: RULE reason` marker next to the line.

BEFORE YOU OPEN A PULL REQUEST run these and fix every violation (each prints `0 violation(s)` when clean): `node scripts/standards-check.mjs commits origin/main..HEAD`; `node scripts/standards-check.mjs branch "$(git branch --show-current)"`; `node scripts/standards-check.mjs pr pr-body.md`; `node scripts/standards-check.mjs terms pr-body.md` and `node scripts/standards-check.mjs secrets pr-body.md`; `node scripts/standards-check.mjs hygiene .` (the files, not the pull request text). For the squash merge: `node scripts/standards-check.mjs squash title.txt body.txt`. A clean result is not a review: the checks look for patterns and cannot judge whether a change is right.

<!-- standards:end -->
