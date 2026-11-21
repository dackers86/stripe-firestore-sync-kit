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
- A page without dates has no date to compare. The first run opens one issue that records its headings; later runs open another only when the headings change. Text outside the headings is not part of the hash.
- At most five issues are opened per run, oldest first. The rest wait for the next run, and one line says how many.

## What an issue says

A title in plain words (for example "stripe-node v23.2.0 released"), the change in a fenced block, the source address, the part of the kit it may affect from the table above, and the date read. Nothing else.

## Untrusted text

Everything fetched is treated as untrusted. It is parsed with plain string rules and never run. Before it reaches an issue it is stripped of markup, links, backticks, brackets, mentions and issue references, hidden and direction characters are replaced by spaces, and it is cut to a fixed length. A title is built from fixed words and a checked version or date. Only the configured source address appears as a link.

## When a source cannot be read

One source failing does not stop the others. A page whose layout changed so that no entries are found counts as not read. After three runs in a row where a source cannot be read, one issue is opened for it. The counts are kept in one issue titled "Upstream watcher status", which holds source ids and numbers only.

## Running it

`node scripts/upstream-watch.mjs --dry-run` prints what it would open and writes nothing. `--repo owner/name` and `--since YYYY-MM-DD` are the other options. A real run needs `gh` signed in with permission to write issues.

## What the tests cover

Every part is tested with saved copies of the sources and a fake `gh`: each parser, hostile text, a repeat, the cap of five, the install date, the failure count and the dry run. No test uses the network. A dry run against the live pages was read through by hand once; no issue was opened by the watcher.

[^stripe-node-feed]: Release notes from stripe-node (feed, read 19 Nov 2026).
[^firebase-blog-feed]: Firebase Blog (feed, read 19 Nov 2026).
[^stripe-changelog]: Changelog (Stripe documentation, read 19 Nov 2026).
[^firestore-notes]: Firestore release notes (Google Cloud documentation, read 19 Nov 2026).
