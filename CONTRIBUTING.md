# Contributing

## Changes

- Branch names are `<github-user>/<short-description>`, for example `dackers86/add-webhook-handler`.
- Make small, atomic commits: one logical change each, with its tests and documentation, building and passing on its own. Each commit has one semantic message (`feat(scope): ...`, `fix(scope): ...`, `docs(scope): ...`, `test(scope): ...`, `chore: ...`). No work-in-progress or fixup commits.
- One change per pull request, kept small. Pull requests are squash-merged.
- The pull request title is a semantic commit line. The description has three sections: Description (what changed and why), Acceptance criteria (tick one only when you have verified it) and Testing (the commands to run, what was checked in plain words, and what was not tested, stated as a fact).
- The title, the description and the commit messages describe only the system and the change.

## Checks

- Run `npm ci && npm run ci` before you open a pull request. All gates must pass.
- Test mode only: no live keys, no real card data, no secrets in files, logs, fixtures or issues.
- List the public pages a change relies on, with the address and the date, in `docs/SOURCES.md`.
- The knowledge bundle in `okf/` is draft and carries a `stale_after` date. When that date passes, `npm run okf:check` fails on main until a person has reviewed the pages and renewed the date. That is intended.
