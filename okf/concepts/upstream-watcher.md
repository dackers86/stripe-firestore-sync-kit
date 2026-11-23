---
type: Reference
title: Upstream watcher
description: What the upstream watcher reads, how it avoids reporting a change twice, what it opens, and what it never does.
status: draft
generated: { by: process:documentation, at: "2026-11-21T12:00:00Z" }
stale_after: "2027-02-20T00:00:00Z"
sources:
  - id: stripe-node-feed
    resource: https://github.com/stripe/stripe-node/releases.atom
    title: Release notes from stripe-node (feed)
  - id: firebase-blog-feed
    resource: https://firebase.blog/rss.xml
    title: Firebase Blog (feed)
  - id: stripe-changelog
    resource: https://docs.stripe.com/changelog
    title: Changelog (Stripe documentation)
  - id: firestore-notes
    resource: https://cloud.google.com/firestore/docs/release-notes
    title: Firestore release notes (Google Cloud documentation)
tags: [maintenance, github]
---
# Upstream watcher

`scripts/upstream-watch.mjs` watches the places where Stripe and Firebase announce changes that could affect this kit, and opens one GitHub issue for each new change. It is deterministic: no model, no secret and no paid service. It uses Node's standard library and the `gh` command.

## What it reads

| Source | Kind | Part of the kit it may affect |
| --- | --- | --- |
| stripe-node releases[^stripe-node-feed] | release feed | the Stripe clients |
| firebase-functions releases | release feed | the function wrapper |
| firebase-tools releases | release feed | the emulator tests |
| firebase-admin-node releases | release feed | the function wrapper and the Firestore stores |
| Firebase blog[^firebase-blog-feed] | blog feed | any Firebase part |
| Stripe API changelog[^stripe-changelog] | dated headings | the pinned Stripe API version |
| Stripe upgrade notes | headings | the pinned Stripe API version |
| Firestore release notes[^firestore-notes] | dated headings | the Firestore stores |
| Firebase release notes | dated headings | the function wrapper, the stores and the emulator tests |
| Firebase Extensions docs | headings | the kit packaging |

The Extensions docs index stands in for a dedicated migration page, whose address is not known.

## How it decides what is new

A change is keyed by its source and its entry (a release tag, a feed item id, a dated heading, or a hash of the headings of a page without dates). The key is written into the body of the issue as a comment, `<!-- upstream:<12 hex> -->`. A run lists the issues with the `upstream-change` label, open and closed, and skips every key it finds there. Nothing is written to the repository.

- Prereleases of the release feeds (alpha, beta, rc, preview, canary) are not reported.
- Entries dated before 19 November 2026 are history and are not reported.
- A page without dates has no date to compare. The first run opens one issue that records its headings; later runs open another only when the headings change. Text outside the headings is not part of the hash. Every read asks for English (`Accept-Language`), and when the headings now read are mostly Latin letters and the recorded ones are not (or the other way round), the run opens nothing for that page, logs `not opened: ... another language`, and counts it in `languageChanged`: a page served in another language is not a change. This is a guess from the letters, so two Latin-script languages are not told apart.
- At most five issues are opened per run, oldest first. The rest wait for the next run, and one line says how many.

## What an issue says

A title in plain words (for example "stripe-node v23.2.0 released"), the change in a fenced block, the source address, the part of the kit it may affect from the table above, and the date read. Nothing else.

## Untrusted text

Everything fetched is treated as untrusted. It is parsed with plain string rules and never run. Before it reaches an issue it is stripped of markup, links, backticks, brackets, mentions and issue references, hidden and direction characters are replaced by spaces, and it is cut to a fixed length. A title is built from fixed words and a checked version or date. Only the configured source address appears as a link.

## Impact notes

A change is only a sentence in an issue. To say which part of the kit it may touch, `scripts/upstream-impact.mjs` writes a draft impact note for a change: the areas it may affect, the `src/` files and the concept or document pages to look at, the tests to run, a suggested test and a severity. It is deterministic (no model, no network) and it only writes the file: nothing is filed, no code is edited, and no command is started.

- **The table.** `scripts/upstream-impact-map.mjs` holds one row per area of the kit: the watcher sources whose every change may touch it, the whole words in a change that point to it, and the files and tests to look at. A test checks that every path in the table exists, so the table cannot rot. Add a row when a change touches something that has none.
- **Matching.** The rows of the change's own source come first, then the rows whose words the title or the text of the change contains, at most four. A word counts only as a whole word, in any case.
- **Severity.** `high` when the text speaks of something breaking, removed, deprecated, at end of life or no longer supported, or the release is a new major version (`x.0.0`). `medium` for any other change that maps to the kit. `low` when nothing maps.
- **No mapping.** A change that matches no row gets a draft that says so, with `low` severity, and asks a person to close it as not relevant or add a row.
- **Safety.** Only fixed sentences, the same safe title as the issue and a cleaned excerpt in a code fence reach a draft. Markup, links, mentions, references and backticks from fetched text are removed first.

Use it in two ways. `node scripts/upstream-watch.mjs --dry-run --drafts <folder>` saves a draft for each change the run chose (it still writes nothing to GitHub in a dry run). Or `node scripts/upstream-impact.mjs --items <file.json> --out <folder>` writes drafts for a saved list of `{ "source", "entry" }` items, which is how the last five items are tested.

## When a source cannot be read

One source failing does not stop the others. A page whose layout changed so that no entries are found counts as not read. After three runs in a row where a source cannot be read, one issue is opened for it. The counts are kept in one issue titled "Upstream watcher status", which holds source ids and numbers only.

## Running it

`node scripts/upstream-watch.mjs --dry-run` prints what it would open and writes nothing. `--repo owner/name`, `--since YYYY-MM-DD` and `--drafts <folder>` (see Impact notes) are the other options. A real run needs `gh` signed in with permission to write issues.

A weekly workflow (`.github/workflows/upstream-watch.yml`) runs it every Monday at 06:43 UTC, and by hand with a `dry_run` input that is on by default. Its token has only `contents: read` and `issues: write`, and it uses no secret. A scheduled run only prints what it would open unless the repository variable `UPSTREAM_WATCH_LIVE` is `true`; turning it live is the owner's decision after reading a dry run.

## What the tests cover

Every part is tested with saved copies of the sources and a fake `gh`: each parser, the impact table, the drafts, hostile text, a repeat, the cap of five, the install date, the failure count and the dry run. No test uses the network. A dry run against the live pages was read through by hand once; no issue was opened by the watcher.

[^stripe-node-feed]: Release notes from stripe-node (feed, read 19 Nov 2026).
[^firebase-blog-feed]: Firebase Blog (feed, read 19 Nov 2026).
[^stripe-changelog]: Changelog (Stripe documentation, read 19 Nov 2026).
[^firestore-notes]: Firestore release notes (Google Cloud documentation, read 19 Nov 2026).
