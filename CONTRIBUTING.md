# Contributing

The kit is an independent community project, not affiliated with or endorsed by Stripe or Google. Issues are open to everyone. Pull requests are welcome; the maintainer and invited collaborators merge them. Report a security problem as [the security policy](SECURITY.md) says, not in a public issue. Read `AGENTS.md` and `okf/index.md` first.

## Setting up as an outside contributor

You need Node.js 22 or later and npm. The emulator run also needs Java 25 or later, because the Firestore emulator runs on it. Install the dependencies with `npm ci`; do not install a package by name.

1. Fork the repository, clone your fork and run `npm ci`.
2. Check the code with `npm run ci`. It runs the lint, format, type, knowledge bundle, unit test, build and packaging checks. It needs no Stripe key and no Stripe account.
3. Run the emulator tests with `npm run test:emulator`. The script uses the Java runtime that `JAVA_HOME` points to, or else the Homebrew `openjdk@25` folder if it exists. On another system, set `JAVA_HOME` to a Java 25 or later installation before you run it.
4. The integration run is optional. `npm run test:integration` calls Stripe's test mode, so it needs your own test-mode secret key (it starts with `sk_test_`) and the [Stripe CLI](https://docs.stripe.com/stripe-cli), logged in with `stripe login`. Create the key in the Stripe Dashboard in test mode, as described in [API keys](https://docs.stripe.com/keys). Put it in the environment variable `STRIPE_TEST_SECRET_KEY` for the shell that runs the command. Do not write it to a file, do not print it, and never commit it. A live key or a restricted key is refused before any request.
5. Open a pull request from a short branch name. Follow the commit and branch rules in the standards block of `AGENTS.md`, and the playbooks `okf/playbooks/commit-and-branch.md` and `okf/playbooks/raise-an-issue-or-pull-request.md`. Check the commit messages with `node scripts/standards-check.mjs commits origin/main..HEAD` before you open the pull request. The pull request body has a Description, a list of Acceptance criteria and a Testing section, as the pull request template shows. Run `npm run ci` before you open it, and say in the Testing section what you ran. A change to money or erasure behaviour also needs a `## State table` in the description, with one row for each subscription or payment state.

## Try a change in your own project

To use a change that is not released, build the package in your clone and install the file it makes from inside your `functions/` folder:

```sh
npm ci && npm run build && npm pack
cp dacks_developer-stripe-firestore-sync-kit-0.0.2.tgz functions/
(cd functions && npm install --no-audit --no-fund ./dacks_developer-stripe-firestore-sync-kit-0.0.2.tgz)
```

For the function kit, `npm run kit:bundle -- PROJECT/function-kits/stripe/source` writes the folder that an install by name writes, with the packed package; it installs with `npm ci --no-audit --no-fund` and builds with `npm run build`, and the steps are in `docs/function-kit.md`. Both work from a clone of the repository and need nothing published.

## Rules for a change

- Set up and check: `npm ci && npm run ci`. All checks must pass before you open a pull request.
- Changes reach `main` through pull requests only: nothing is pushed directly to `main`, and nothing is merged while a check fails or is pending.
- GitHub requires a pull request for `main` with a successful `gates` check, and blocks force pushes to it and its deletion. The platform does not enforce the other checks or the security check: those are rules for whoever merges. Once per clone, `npm run hooks:install` adds a `pre-push` hook that refuses a push to `main`, and keeps an existing `pre-push` hook running after it. `git push --no-verify`, a clone without the hook, the web interface and the API get past the hook.
- The pull request template carries a security checklist. The maintainer checks the diff against it; a tick or a statement in the pull request does not count.
- Code from a pull request from a fork runs only on GitHub, after a maintainer has read the diff and approved the run.
- A change to money behaviour from a fork is tested against Stripe only after it is merged: GitHub passes no repository secret to a run from a fork ([secrets in GitHub Actions](https://docs.github.com/en/actions/security-for-github-actions/security-guides/using-secrets-in-github-actions)), and the integration run needs a test key.
- Tests and examples use test keys only: no live keys, no real card data, no secrets in files, logs, fixtures or issues.
- A pull request that changes money or erasure behaviour fills the state table of its description; `npm run check:pr` refuses an empty one on those files.
- A pull request that adds or changes a call that changes something at Stripe lists the call and the events it causes in `test/stripe-event-feedback.test.ts`, and feeds the events a handler takes back through the handlers there.
- Record each public document a change relies on (address and date) in `docs/SOURCES.md`.
- Commits, branches and pull requests: the rules are in the standards block of `AGENTS.md` and are enforced by `scripts/standards-check.mjs`, the checker of this repository, and the pull request template. Run `node scripts/standards-check.mjs` (`commit`, `commits`, `branch`, `pr`, `terms`, `squash`) on your own work first. Use no internal notes, labels or private names in any commit or pull request.
- On a pull request, a check fails when an acceptance box of the description is not ticked, a commit is not by the expected author (the repository variable `EXPECTED_AUTHOR`; without it that part says it was skipped), a commit message ends with a trailer, or the diff holds a symbolic link or a path under `node_modules` or `dist`. For a change of money or erasure behaviour it also lists the files of `test/integration/` that mention an exported name, a snake_case field or an error code of the changed lines, or says that there are none, and asks for one line about them in the Testing section; that part informs and never fails the check. Run it yourself with `npm run check:pr` (see `scripts/pr-checks.mjs`).
- Emulator and integration runs (`npm run test:emulator`, `npm run test:integration`) take a lock and choose free ports, so two runs started together wait for each other instead of colliding; see `scripts/emulator-lock.mjs`.
- Mutation testing (development only, Node 22 or later): `npm run test:mutation` mutates the source files you changed and lists the survivors; see `docs/mutation-testing.md`. In CI it runs on pull requests that change `src/` or `test/`, as a report only.
- The guide in `okf/` carries a `stale_after` date. When it passes, `npm run okf:check` only warns, and `npm run okf:check:stale` (the scheduled mode) fails until a human has reviewed the pages and renewed the date.

## Batch reads and retries

A change that reads records in batches, or retries a job, needs two tests in the same pull request:

- **Batch reads.** A reader that takes one page at a time must read past its limit. Its test stores limit + 1 records, then checks that the reader answers exactly the limit, the oldest first, and that the record left out is still there for the next run.
- **Retries.** Every retry states its give-up path, such as a number of failures after which the record leaves the queue. Its test shows that the record leaves after that number of failures, and that a failure waiting can fix (an outage, a setting error) is not counted towards it.

Template for a batch read test:

```ts
it('answers exactly the limit when the store holds limit + 1 records', async () => {
  // store limit + 1 records, call the reader with the limit, then check the count, the order and the record left out
});
```

Template for a retry give-up test:

```ts
it('gives a record up after the stated number of failures, and not before', async () => {
  // fail the call the stated number minus one times, check the record is still queued,
  // fail it once more, check it has left the queue and that an outage or setting error did not count
});
```

The batch read example is the `findQueued` test in `test/queued-ledger.test.ts`, and the give-up example is the replay test in `test/queued-replay.test.ts` that gives a record up on its fifth failure.

## Merging

Merges are squash-only. The squash commit takes the pull request title as its subject and the pull request body as its message, so both must follow the commit and pull request rules in AGENTS.md. A co-author trailer on any commit stops a merge.

The merge helper gives GitHub that subject and body itself, because the message GitHub writes by itself can gain a co-author line. `npm run ci` then fails on `main` when the newest commit has such a line. It looks at that one commit, so a shallow checkout is enough. It is skipped on pull request runs and on every other branch.

## For maintainers

- The maintainer merges and publishes.
- Merges are made with `node scripts/merge-helper.mjs` from a clean checkout of `main`, never from the branch of the pull request.
- Every merge needs an approval posted on the pull request for its exact head, and a security check of that head by a maintainer, recorded as `PR <number> sha <40 hex> security pass` (or `fail`) in the clearances file. A new commit voids both. Plain comments do not count.
- For a pull request from a branch of this repository, a required check passes when its latest run on the exact head succeeded; a failed run that a later run of the same check replaced is printed and written to the merge log, never hidden. A pull request from a fork needs every run of its required jobs to have succeeded.
- A pull request from a fork is read, never run on a maintainer's machine: no person and no coding agent checks it out, installs it, tests it or builds it there.
- A release started by hand takes `expected_sha256`: the sha256 of the uncompressed tar of the package (`gzip -dc dacks_developer-stripe-firestore-sync-kit-<version>.tgz | sha256sum`), which is the same on macOS and Linux; the hash of the `.tgz` file differs between them and is not accepted.
- A change of money or erasure paths is checked against the commits its reviewer wrote, with `scripts/review-overlap.mjs`.
- The release pull request is opened by the release workflow with the repository's built-in token, so GitHub holds its workflow runs until someone with write access selects **Approve workflows to run** on that pull request. Approve them before you merge it, then check that the `gates` check reports. The release workflow runs only when the repository variable `RELEASE_ENABLED` is `true`.
- The release tool adds its generated section at the top of `CHANGELOG.md`, above `## [Unreleased]`. Before you merge the release pull request, move the notes under `## [Unreleased]`, with its `### Upgrade notes` block, into that new version section and leave `## [Unreleased]` empty. `npm run check:changelog` fails the pull request while a version section sits above an Unreleased section that still has notes, and while an Unreleased entry is marked **Breaking** and the section has no `### Upgrade notes` block.

## Publishing a version

A version is published only once every row below is recorded for the exact package file, in this order. The step that publishes comes last, and the workflow refuses it when the deployed-run row is missing.

1. The release pull request is merged and the version tag is on `main`.
2. The checks and the emulator tests passed on that commit (the `test` job of the release workflow, or the `tag-build` job when it is started by hand).
3. A deployed run passed for this exact tarball. The row names the sha256 of the uncompressed tar of the package, which is the same on every machine (`gzip -dc dacks_developer-stripe-firestore-sync-kit-<version>.tgz | sha256sum`), not the hash of the `.tgz` file, whose bytes differ between machines.
4. An integration run passed on the release commit, with its run number. Start it while `main` is at the release commit, because `integration-tests.yml` checks out the default branch. To check the commit of the run, open the `integration-result` artifact of that run and read its `commit` field; it must be the release commit. No pull request is merged until this row is recorded, because a merge moves `main` and the run would name another commit.
5. Publish. Started by hand, pass that hash as the `deployed_run_sha256` input together with `publish`; on a release, set the repository variable `DEPLOYED_RUN_SHA256` to it first. The publish job compares the hash with the package built in the run and stops before npm runs when it is missing or differs.

Building without publishing needs no hash.

## When a release goes wrong

The maintainer does every step below. The workflow publishes a package and moves `next` once, and never repeats a step by itself. Before anything else, look at what npm holds: `npm view @dacks_developer/stripe-firestore-sync-kit versions dist-tags`.

1. **The version tag is on `main` and nothing was published.** The version is not in the list npm shows. Find the failed job in the run and fix its cause; a failed check or a missing deployed-run row needs no change to the tag. Then start the release by hand with the tag, and record rows 2 to 5 of the list above again for the package that run builds.
2. **The version was published and `next` was not moved.** The version is in the list, but `next` still names the one before it. Do not publish again. Move the tag with `npm dist-tag add @dacks_developer/stripe-firestore-sync-kit@<version> next` ([npm dist-tag](https://docs.npmjs.com/cli/v11/commands/npm-dist-tag)), then check with `npm view` that `next` names the version.
3. **The package file is older than 7 days.** The run keeps its package file for 7 days, and a later publish cannot use a file that is gone. Start the release by hand with the same tag, which builds the package again from the tag. Compare the sha256 of the uncompressed tar of the new file with the hash recorded for row 3; when they differ, a deployed run must pass again for the new file before it is published.
