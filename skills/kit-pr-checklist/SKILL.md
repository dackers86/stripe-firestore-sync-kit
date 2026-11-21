---
name: kit-pr-checklist
description: Check a pull request before it is opened or handed over for merge: the three part body, the Testing notes, no internal notes or secrets, and the squash text. Use whenever you write or edit a pull request description or prepare a merge.
---
# kit-pr-checklist

A pull request is one small reviewable change that a reviewer can read in a minute.

## MUST rules
- The body has three parts in this order: `## Description` (what and why), `## Acceptance criteria` (a checkbox list of checkable items, all ticked before merge), `## Testing`.
- Testing holds only notes a reviewer can use: the exact command to run it; 3 to 6 short plain statements of what was checked ("a valid request returns a checkout link"); one line saying what was not tested, as a fact; an image, recording or terminal capture only where it helps. For a documentation only change write "Not applicable: documentation only change."
- Testing never contains head hashes, floors, scan or script names, mutation or "deliberate break" counts, or coverage numbers.
- No internal notes on GitHub: no slice, sprint or ticket labels, no names of agents, teams or people from internal chat, no review or approval chatter, no internal paths, no tool or model names. Describe the system and the change only.
- No secrets in the body, an image or an attachment.
- The pull request is squash-merged when every acceptance criterion is ticked on verified facts and CI is green, with a clean conventional title (a trailing `(#number)` is fine) and a body that says what changed and why, with no list of intermediate commits.

## Steps
1. Write the body to a file (for example `pr-body.md`) using `.github/pull_request_template.md`.
2. Fix every violation the checks print.
3. Prepare the squash title and body in two files for the merge.

## Checklist to finish (run it, then report it)
- [ ] `node scripts/standards-check.mjs pr pr-body.md` prints `0 violation(s)`
- [ ] `node scripts/standards-check.mjs terms pr-body.md` and `node scripts/standards-check.mjs secrets pr-body.md` print `0 violation(s)`
- [ ] `node scripts/standards-check.mjs commits origin/main..HEAD` prints `0 violation(s)`
- [ ] `node scripts/standards-check.mjs hygiene .` prints `0 violation(s)`
- [ ] `node scripts/standards-check.mjs squash title.txt body.txt` prints `0 violation(s)`
- [ ] You did not claim a check you did not run
