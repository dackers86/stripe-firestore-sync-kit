---
name: kit-okf-update
description: Edit a page of the maintainers' OKF bundle (`okf/`) correctly: links, trust and freshness fields, the log, and the bundle gate. Use whenever a change affects behaviour, commands, rules or decisions that a bundle page describes.
---
# kit-okf-update

Keep the maintainers' guide true. The bundle follows OKF v0.3; read `okf/playbooks/update-this-bundle.md` first.

## Steps
1. Find the pages the change affects (search `okf/` for the command, file or rule). If none exists and one should, create it with `type`, `title`, `description` and `status: draft`.
2. Edit the page. Links are paths with a leading slash from the bundle root (`/concepts/test-mode-only.md`). Cite public documents in `sources` with a stable `id`, and attribute a claim with a footnote whose label is that `id`.
3. If the content changed meaningfully, set `generated` (`by`: your producer name and version, `at`: now, as a UTC timestamp). Do not add a `verified` entry for a person; only that person adds `human:<id>`.
4. Move `stale_after` forward only if you checked the page against its sources today.
5. Add a dated line at the top of `okf/log.md` (newest first, `YYYY-MM-DD`).
6. Run `npm run okf:check` and fix every error. Report the final line (`N files, N concepts, 0 errors, N warnings`).

## Rules
- Never claim something the code, the tests or a cited public document does not show. A page about a function that does not exist yet says so.
- Never copy text or structure from another project; follow `okf/concepts/clean-room-provenance.md`.
- Keep pages short, in plain British English. A page that describes a command names the command and the expected result.
