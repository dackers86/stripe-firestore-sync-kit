# Contributing

The project is private. Read `AGENTS.md` and `okf/index.md` first.

- Set up and check: `npm ci && npm run ci`. All checks must pass before you open a pull request.
- Changes reach `main` through pull requests only: nothing is pushed directly to `main`, and nothing is merged while a check fails or is pending. While the workflows are switched off, a merge needs a recorded clearance of the exact head and a recorded passing `npm run ci` on that head.
- That rule is a convention: the plan of this private repository does not offer branch protection, so the platform does not enforce it. Once per clone, run `npm run hooks:install`: it adds a `pre-push` hook that refuses a push to `main`, and keeps an existing `pre-push` hook running after it. `git push --no-verify`, a clone without the hook, the web interface and the API get past it.
- Merge with `node scripts/merge-helper.mjs --pr <number> --repo <owner/name> --clearances <file> --log <file>`; while the workflows are off add `--ci-off --local-runs <file>`. Both files are kept outside the repository, one record per line: `PR <number> sha <40 hex>` for a clearance and `PR <number> sha <40 hex> local-run pass` (or `fail`) for a run; the last line for a pull request counts. While the workflows are off the runs file also needs `PR <number> sha <40 hex> independent-run pass ci-log <sha256> emulator-log <sha256>`: a full `npm ci && npm run ci` and emulator run on that commit by someone other than the author. A pull request that carries the label `P1`, or refers to an issue that does, merges only with `PR <number> sha <40 hex> verification pass log <sha256>` in the runs file, or with `Verification open: #<number>` in its body naming an open issue that it does not close. Check the pull request first with `npm run check:pr` (see `scripts/pr-checks.mjs`).
- A pull request that changes money or erasure behaviour fills the state table of its description; `npm run check:pr` refuses an empty one on those files.
- A pull request that adds or changes a call that changes something at Stripe lists the call and the events it causes in `test/stripe-event-feedback.test.ts`, and feeds the events a handler takes back through the handlers there.
- Record each public document a change relies on (address and date) in `docs/SOURCES.md`.
- A change of money or erasure paths is checked against the commits its reviewer wrote: list those commits, one per line, in a file, and run `node scripts/review-overlap.mjs --base origin/main --head HEAD --commits <file>`. Exit 0 means no overlap, 1 means overlap, and 2 means bad input (an empty list or an unknown commit, which is never read as no overlap). On overlap, a further reader reviews the change before it merges. The merge helper does not check this.
- Test mode only: no live keys, no real card data, no secrets in files, logs, fixtures or issues.
- Commits, branches and pull requests: the rules are in the standards block of `AGENTS.md` and are enforced by `scripts/standards-check.mjs` and the pull request template. Run `node scripts/standards-check.mjs` (`commit`, `commits`, `branch`, `pr`, `terms`, `squash`) on your own work first. No internal notes, labels or names in any commit or pull request.
- Emulator and integration runs (`npm run test:emulator`, `npm run test:integration`) take a lock and choose free ports, so two runs started together wait for each other instead of colliding; see `scripts/emulator-lock.mjs`.
- Mutation testing (development only, Node 22 or later): `npm run test:mutation` mutates the source files you changed and lists the survivors; see `docs/mutation-testing.md`. It does not run in CI.
- The standards checker in `scripts/standards-check.mjs` is a copy of the one in the standards repository with changes for this repository (`docs/vendored-checker-patch.md`). It is replaced by the merged upstream version once that exists.
- The guide in `okf/` carries a `stale_after` date. When it passes, `npm run okf:check` only warns, and `npm run okf:check:stale` (the scheduled mode) fails until a human has reviewed the pages and renewed the date.

## Setting up as an outside contributor

You need Node.js 22 or later and npm. The emulator run also needs Java 21 or later, because the Firestore emulator runs on it. Install the dependencies with `npm ci`; do not install a package by name.

1. Clone the repository and run `npm ci`.
2. Check the code with `npm run ci`. It runs the lint, format, type, knowledge bundle, unit test, build and packaging checks. It needs no Stripe key and no Stripe account.
3. Run the emulator tests with `npm run test:emulator`. The script uses the Java runtime that `JAVA_HOME` points to, or else the Homebrew `openjdk@21` folder if it exists. On another system, set `JAVA_HOME` to a Java 21 or later installation before you run it.
4. The integration run is optional. `npm run test:integration` calls Stripe's test mode, so it needs your own test-mode secret key (it starts with `sk_test_`) and the [Stripe CLI](https://docs.stripe.com/stripe-cli), logged in with `stripe login`. Create the key in the Stripe Dashboard in test mode, as described in [API keys](https://docs.stripe.com/keys). Put it in the environment variable `STRIPE_TEST_SECRET_KEY` for the shell that runs the command. Do not write it to a file, do not print it, and never commit it. A live key or a restricted key is refused before any request.
5. Open a pull request from a short branch name. Keep each commit to a single change, with its tests and docs in the same commit, and use a conventional commit title. Check the commit messages with `node scripts/standards-check.mjs commits origin/main..HEAD` before you open the pull request. The pull request body has a Description, a list of Acceptance criteria and a Testing section, as the pull request template shows. Run `npm run ci` before you open it, and say in the Testing section what you ran. A change to money or erasure behaviour also needs a `## State table` in the description, with one row for each subscription or payment state.

## Merging

Merges are squash-only. The squash commit takes the pull request title as its subject and the pull request body as its message, so both must follow the commit and pull request rules in AGENTS.md.

Verified with two merged pull requests, #308 and #311: their squash commits carry no co-author trailer, and their commit authors matched the merging account. The case where a commit author differs from the merging account is untested.
