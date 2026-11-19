---
name: kit-okf-update
description: Edit a page of the maintainers' OKF bundle (`okf/`) correctly: links, trust and freshness fields, the log, and the bundle gate. Use whenever a change affects behaviour, commands, rules or decisions that a bundle page describes.
---
# kit-okf-update

Keep the maintainers' guide true. The bundle follows OKF v0.3; read `okf/playbooks/update-this-bundle.md` first.

## MUST rules
- Never claim something the code, the tests or a cited public document does not show. A page about a function that does not exist yet says so.
- Links are paths with a leading slash from the bundle root (`/concepts/test-mode-only.md`).
- Never add a `verified` entry for a person; only that person adds `human:<id>`. Move `stale_after` forward only after checking the page against its sources today.
- No internal notes, labels, names from internal chat, internal paths or tool names in any page or in the commit or pull request that carries it.
- Keep pages short, in plain British English. A page that describes a command names the command and the expected result.

## Steps
1. Find the pages the change affects (search `okf/` for the command, file or rule). If none exists and one should, create it with `type`, `title`, `description` and `status: draft`.
2. Edit the page. Cite public documents in `sources` with a stable `id`, and attribute a claim with a footnote whose label is that `id`.
3. If the content changed meaningfully, set `generated` (`by`: your producer name and version, `at`: now, as a UTC timestamp).
4. Add a dated line at the top of `okf/log.md` (newest first, `YYYY-MM-DD`).
5. Commit the guide change together with the code change it describes (one logical change), with a semantic message such as `docs(okf): describe the retry rule`.

## Checklist to finish (run it, then report it)
- [ ] `npm run okf:check` prints `0 errors` (copy the final line)
- [ ] `node scripts/standards-check.mjs terms okf/<the pages you changed>` prints `0 violation(s)`
- [ ] The commit message passes `node scripts/standards-check.mjs commit "<message>"`
