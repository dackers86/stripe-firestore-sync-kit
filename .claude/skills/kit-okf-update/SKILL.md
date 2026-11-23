---
name: kit-okf-update
description: Edit a page of the maintainers' bundle in okf/ correctly. Use when a change affects behaviour, commands, rules or decisions that a bundle page describes.
---
# Update the maintainers' bundle

Read `okf/playbooks/update-this-bundle.md` first; it holds the rules for links, the `generated` field and `stale_after`.

1. Find the pages the change affects: search `okf/` for the command, file or rule. If none exists and one should, create it with `type`, `title`, `description` and `status: draft`, and add it to the index of its folder.
2. Edit the page. Claim only what the code, the tests or a cited public document shows. A page about something that does not exist yet says so.
3. Cite public documents in `sources` with a stable `id`; attribute a claim with a footnote labelled with that `id`.
4. Set `generated` only if the content changed in a meaningful way. Never add a `verified` entry for a person.
5. Move `stale_after` forward only after checking the page against its sources today.
6. Commit the page with the code change it describes.

Checks, with their output copied into your report:
- `npm run okf:check` ends with `0 errors`
- `node scripts/standards-check.mjs terms okf/<page>` for each page you changed
