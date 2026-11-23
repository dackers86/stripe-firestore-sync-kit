# Contributing

The project is private. Read `AGENTS.md` and `okf/index.md` first.

- Set up and check: `npm ci && npm run ci`. All checks must pass before you open a pull request.
- Record each public document a change relies on (address and date) in `docs/SOURCES.md`.
- Test mode only: no live keys, no real card data, no secrets in files, logs, fixtures or issues.
- Commits: semantic subjects (`type(scope): summary`), small and atomic (one logical change with its tests and docs), no wip or fixup commits. Check one with `node scripts/standards-check.mjs commit "<message>"`.
- Branches: `username/short-name` or `feature-name/short-description`, at most three words per part, lower case, dashes.
- Pull requests: one small change each, with a Description, Acceptance criteria (checkboxes) and Testing (the command, what was checked, what was not tested). Run `node scripts/standards-check.mjs pr <file>` on the body first. No internal notes, labels or names in any commit or pull request.
- Mutation testing (development only, Node 22 or later): `npm run test:mutation` mutates the source files you changed and lists the survivors; see `docs/mutation-testing.md`. It does not run in CI.
- Pull requests are squash-merged: one clean commit on main per pull request.
- The standards checker in `scripts/standards-check.mjs` is a copy of the one in the standards repository with three changes for this repository (`docs/vendored-checker-patch.md`). It is replaced by the merged upstream version once that exists.
- The guide in `okf/` carries a `stale_after` date. When it passes, `npm run okf:check` fails on main until a human has reviewed the pages and renewed the date.
