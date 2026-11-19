## What changed and why

## How to test

## Acceptance criteria

Tick a box only when you have verified it.

- [ ] The title, the description and the commit messages describe only the system and the change.
- [ ] Each commit is one logical change, with its tests and documentation, and passes on its own.
- [ ] `npm ci && npm run ci` passes on this head.
- [ ] Test mode only: no live key, no real card data, no secret in any file, log or fixture.
- [ ] The public pages relied on are listed in `docs/SOURCES.md`, and the matching page in `okf/` is updated.

## Limits

State what the change does not cover or has not been tested against.

The pull request is merged (squash) when every criterion above is ticked on verified facts and CI is green.
