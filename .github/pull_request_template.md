## Description

What changed and why.

## Acceptance criteria

Tick a box only when you have verified it.

- [ ] The title, the description and the commit messages describe only the system and the change.
- [ ] Each commit is one logical change, with its tests and documentation, and passes on its own.
- [ ] `npm ci && npm run ci` passes on this head.
- [ ] Test mode only: no live key, no real card data, no secret in any file, log or fixture.
- [ ] The public pages relied on are listed in `docs/SOURCES.md`, and the matching page in `okf/` is updated.

## Testing

- **Run:** the exact commands.
- **Checked:** 3 to 6 short bullets of behaviour, in plain words (for example, "a price that is not on the list is rejected").
- **Not tested:** one line, stated as a fact (for example, "not run against the real Stripe API").
- Add an image, screen recording or terminal capture only where it helps.

The pull request is merged (squash) when every criterion above is ticked on verified facts and CI is green.
