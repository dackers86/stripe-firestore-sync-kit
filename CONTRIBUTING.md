# Contributing

The project is private. Read `AGENTS.md` and `okf/index.md` first.

- Set up and check: `npm ci && npm run ci`. All checks must pass before you open a pull request.
- Record each public document a change relies on (address and date) in `docs/SOURCES.md`.
- Test mode only: no live keys, no real card data, no secrets in files, logs, fixtures or issues.
- Commits, branches and pull requests: the rules are in the standards block of `AGENTS.md` and are enforced by `scripts/standards-check.mjs` and the pull request template. Run `node scripts/standards-check.mjs` (`commit`, `commits`, `branch`, `pr`, `terms`, `squash`) on your own work first. No internal notes, labels or names in any commit or pull request.
- Emulator and integration runs (`npm run test:emulator`, `npm run test:integration`) take a lock and choose free ports, so two runs started together wait for each other instead of colliding; see `scripts/emulator-lock.mjs`.
- Mutation testing (development only, Node 22 or later): `npm run test:mutation` mutates the source files you changed and lists the survivors; see `docs/mutation-testing.md`. It does not run in CI.
- The standards checker in `scripts/standards-check.mjs` is a copy of the one in the standards repository with changes for this repository (`docs/vendored-checker-patch.md`). It is replaced by the merged upstream version once that exists.
- The guide in `okf/` carries a `stale_after` date. When it passes, `npm run okf:check` only warns, and `npm run okf:check:stale` (the scheduled mode) fails until a human has reviewed the pages and renewed the date.

## Merging

Merges are squash-only. The squash commit takes the pull request title as its subject and the pull request body as its message, so both must follow the commit and pull request rules in AGENTS.md.

Verified with two merged pull requests, #308 and #311: their squash commits carry no co-author trailer, and their commit authors matched the merging account. The case where a commit author differs from the merging account is untested.
