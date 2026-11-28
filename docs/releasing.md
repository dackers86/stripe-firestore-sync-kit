# Releasing

How a release of this package works. The package is marked `"private": true`, has no `publishConfig` and no workflow publishes it, so it cannot be published by accident. **Publishing needs the repository owner's explicit go.** Until then version `0.0.1` is prepared and not released, with no tag and no published package. The rules below describe how a release is made.

## Version

The version is in `package.json` and in `src/index.ts` (`VERSION`); a test keeps the two equal. The next version follows the commit types since the last release:

- a breaking change (`!` after the type, or a `BREAKING CHANGE:` footer) raises the major version, or the minor version while the major version is 0;
- a `feat` raises the minor version;
- a `fix` or `perf` raises the patch version;
- other types (`docs`, `test`, `build`, `ci`, `chore`, `refactor`, `style`) do not release by themselves.

## Changelog and tag

Each release has an entry in `CHANGELOG.md`: the `Unreleased` list becomes a heading with the version and the date, and a new empty `Unreleased` list starts. A version that is prepared but not released is headed `not yet released` instead of a date. Each release has an annotated tag `v<version>` on the commit on `main` that was released.

## Conditions for a safe publish

These are the standard for publishing this package; none of them is set up in this repository.

1. `main` is protected, with required checks and review.
2. The pipeline builds once and publishes that build, not a rebuild.
3. Publishing uses short-lived credentials: trusted publishing, which uses OpenID Connect and removes the need for long-lived registry tokens, or a scoped token held in the platform's secret store and never in the repository.[^npm-trusted]
4. The package is published with provenance, which records where it was built. It needs a supported cloud CI provider on a hosted runner and a `repository` field in `package.json` that matches the publishing repository.[^npm-provenance]
5. A failed check blocks the publish.
6. The release has a version, a changelog entry and a tag.

`npm run pack:check` fails if any workflow contains a publish command, a registry token or the `id-token: write` permission, so a publish path cannot be added by accident. Adding one is the owner's decision, made together with removing `"private": true`.

## Dry run

`npm publish --dry-run --ignore-scripts` against a registry address that nothing listens on shows what a publish would send without any request succeeding: it prints the tarball contents, then reports that a login is required and that the tag would be `latest` with default access. The package holds only the built files, the licence files, the Firestore rules and the packaged documents (see Package contents): no sources, tests, scripts, lockfile, emulator files or maps.

## Package contents

`npm pack --dry-run --ignore-scripts` lists `LICENSE`, `NOTICE`, `README.md`, `package.json`, `firestore.rules`, `dist/index.js`, `dist/index.cjs`, `dist/index.d.ts`, `dist/index.d.cts`, and the packaged documents: `docs/installation-guide.md`, `docs/features.md`, `docs/operations.md`, `docs/SOURCES.md`, `okf/concepts/auth-customer.md`, `okf/concepts/data-model.md` and `okf/playbooks/uninstall-and-clean-up.md`. The documents are the installation guide and every page that the packaged documents link to, followed through every link. `npm run pack:check` asserts exactly this list and that every relative markdown link in a packaged document names a packaged file (a link inside the `okf` bundle that starts with a slash is read from the bundle root); a link to a file that is not packed fails the check.

The packaged documents also name repository files in code spans that are not packed and are not links: more `okf` pages, `okf/playbooks/run-the-tests.md`, `docs/smoke-test.md` and the scripts `scripts/smoke-checkout.mjs`, `scripts/smoke-server.mjs` and `scripts/upstream-watch.mjs`. A reader of the package cannot open them; they are in the repository. The packaged installation guide says so in one sentence.

`package.json` has the `repository`, `homepage`, `bugs` and `keywords` fields and keeps `"private": true` until the owner publishes; `npm run pack:check` fails when a field is missing or the mark is gone.

[^npm-trusted]: Trusted publishing for npm packages (npm documentation, read 19 Nov 2026).

[^npm-provenance]: Generating provenance statements (npm documentation, read 19 Nov 2026).
