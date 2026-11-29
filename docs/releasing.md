# Releasing

How a release of this package works. The package is marked `"private": true` and has no `publishConfig`, so it cannot be published by accident. **Publishing needs the repository owner's explicit go.** Until then version `0.0.1` is prepared and not published, with no tag and no published package.

## Version

The version is in `package.json` and in `src/index.ts` (`VERSION`); a test keeps the two equal. The next version follows the commit types since the last release:

- a breaking change (`!` after the type, or a `BREAKING CHANGE:` footer) raises the major version, or the minor version while the major version is 0;
- a `feat` raises the minor version;
- a `fix` or `perf` raises the patch version;
- other types (`docs`, `test`, `build`, `ci`, `chore`, `refactor`, `style`) do not release by themselves.

## Changelog and tag

`CHANGELOG.md` keeps one `Unreleased` heading, which `npm run check:changelog` requires. A version that is prepared but not released is headed `not yet released` instead of a date. Each release has a tag `v<version>` on the commit on `main` that was released.

## The first version

The owner publishes `0.0.1` of the library by hand, together with its GitHub Release: the change that removes `"private": true` is merged, then `npm publish --access public` runs on that commit. The release workflow serves the versions after it. The function kit is not published.

## The release workflow

`.github/workflows/release.yml` runs on a push to `main` only, and its jobs are skipped unless the repository variable `RELEASE_ENABLED` is `true`.

1. release-please opens a release pull request that raises the version and writes the changelog, as `release-please-config.json` and `.release-please-manifest.json` say. Merging it, under the rules for every pull request, creates the tag and the GitHub Release.
2. The checks (`npm run ci`) and the emulator tests run on that commit, which is then packed.
3. The publish job runs in the environment `npm-publish`, after its required reviewer approves. It checks out no code and publishes that package file with trusted publishing, which uses OpenID Connect and no stored registry token.[^npm-trusted]

A failed publish leaves the GitHub Release in place; run the failed job again once the cause is fixed.

Before the first run: allow the release-please action in the repository's Actions settings, let GitHub Actions create pull requests, set up the trusted publisher on the registry for this repository, `release.yml` and `npm-publish`, and set `RELEASE_ENABLED`. Not tried: any run of these jobs, including whether the required check starts on the release pull request.

The text of the workflow is fixed in `scripts/release-workflow.mjs`: `npm run pack:check` fails when `release.yml` differs from it, or when another workflow holds a way to publish. A change to the release workflow changes both files in a reviewed pull request.

## Conditions for a safe publish

1. `main` takes changes through pull requests with a required check, and is protected from force pushes and deletion.
2. The pipeline builds once and publishes that build, not a rebuild.
3. Publishing uses short-lived credentials: trusted publishing, which removes the need for long-lived registry tokens.[^npm-trusted]
4. The package is published with provenance, which records where it was built. It needs a supported cloud CI provider on a hosted runner and a `repository` field in `package.json` that matches the publishing repository.[^npm-provenance] A publish by hand has none.
5. A failed check blocks the publish.
6. The release has a version, a changelog entry and a tag.

## Dry run

`npm publish --dry-run --ignore-scripts` against a registry address that nothing listens on shows what a publish would send without any request succeeding: it prints the tarball contents, then reports that a login is required and that the tag would be `latest` with default access. The package holds only the built files, the licence files, the Firestore rules and the packaged documents (see Package contents): no sources, tests, scripts, lockfile, emulator files or maps.

## Package contents

`npm pack --dry-run --ignore-scripts` lists `LICENSE`, `NOTICE`, `README.md`, `package.json`, `firestore.rules`, `dist/index.js`, `dist/index.cjs`, `dist/index.d.ts`, `dist/index.d.cts`, `firestore.catalogue-display.rules`, and the packaged documents: `docs/installation-guide.md`, `docs/features.md`, `docs/operations.md`, `docs/client-readable-catalogue.md`, `docs/mobile-payment-sheet.md`, `docs/user-erasure.md`, `docs/SOURCES.md`, `okf/concepts/auth-customer.md`, `okf/concepts/data-model.md` and `okf/playbooks/uninstall-and-clean-up.md`. The documents are the installation guide and every page that the packaged documents link to, followed through every link. `npm run pack:check` asserts exactly this list and that every relative markdown link in a packaged document names a packaged file (a link inside the `okf` bundle that starts with a slash is read from the bundle root); a link to a file that is not packed fails the check.

The packaged documents also name repository files in code spans that are not packed and are not links: more `okf` pages, `okf/playbooks/run-the-tests.md`, `docs/smoke-test.md` and the scripts `scripts/smoke-checkout.mjs`, `scripts/smoke-server.mjs` and `scripts/upstream-watch.mjs`. A reader of the package cannot open them; they are in the repository. The packaged installation guide says so in one sentence.

`package.json` has the `repository`, `homepage`, `bugs` and `keywords` fields and keeps `"private": true` until the owner publishes; `npm run pack:check` fails when a field is missing or the mark is gone.

[^npm-trusted]: Trusted publishing for npm packages (npm documentation, read 19 Nov 2026).

[^npm-provenance]: Generating provenance statements (npm documentation, read 19 Nov 2026).
