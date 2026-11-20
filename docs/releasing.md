# Releasing

Facts about how a release of this package is meant to work. Nothing has been published: there is no release, no tag, no registry login and no publish workflow. `package.json` says `"private": true` and has no `publishConfig`. **Publishing needs the repository owner's explicit go.** Until then the version stays `0.0.0` and everything below is a rule for later, not a description of something that runs.

## Version

The version is in `package.json` and in `src/index.ts` (`VERSION`); a test keeps the two equal. The next version follows the commit types since the last release:

- a breaking change (`!` after the type, or a `BREAKING CHANGE:` footer) raises the major version, or the minor version while the major version is 0;
- a `feat` raises the minor version;
- a `fix` or `perf` raises the patch version;
- other types (`docs`, `test`, `build`, `ci`, `chore`, `refactor`, `style`) do not release by themselves.

## Changelog and tag

Each release has an entry in `CHANGELOG.md`: the `Unreleased` list becomes a heading with the version and the date, and a new empty `Unreleased` list starts. Each release has an annotated tag `v<version>` on the commit on `main` that was released. No tag exists today.

## Conditions for a safe publish

These are the standard for publishing this package; none of them is set up here today.

1. `main` is protected, with required checks and review.
2. The pipeline builds once and publishes that build, not a rebuild.
3. Publishing uses short-lived credentials: trusted publishing, which uses OpenID Connect and removes the need for long-lived registry tokens, or a scoped token held in the platform's secret store and never in the repository.[^npm-trusted]
4. The package is published with provenance, which records where it was built. It needs a supported cloud CI provider on a hosted runner and a `repository` field in `package.json` that matches the publishing repository.[^npm-provenance]
5. A failed check blocks the publish.
6. The release has a version, a changelog entry and a tag.

`npm run pack:check` fails if any workflow contains a publish command, a registry token or the `id-token: write` permission, so a publish path cannot be added by accident. Adding one is the owner's decision, made together with removing `"private": true`.

## Rehearsal (19 Nov 2026)

`npm publish --dry-run --ignore-scripts` was run against a registry address that nothing listens on, so no request could succeed. It printed the tarball contents and then reported "requires you to be logged in" (dry run) and that it would publish with the tag `latest` and default access. The package it listed:

- `stripe-firestore-sync-kit@0.0.0`, 8 files: `LICENSE`, `NOTICE`, `README.md`, `package.json` and `dist/index.js`, `dist/index.cjs`, `dist/index.d.ts`, `dist/index.d.cts`;
- package size 44.3 kB, unpacked size 179.7 kB;
- since that run the package also ships `firestore.rules` and six documents, so it holds 15 files (see Package contents below).
- no sources, tests, scripts, lockfile, emulator files or maps.

`npm run pack:check` asserts this file list, the manifest (no runtime dependencies; `firebase-admin`, `firebase-functions` and `stripe` as peer dependencies only, the first two optional) and that the built files import only Node's own modules and `stripe`. `npm run pack:install` installs the packed tarball from a local file into a scratch project and checks the exports through `import` and `require` and the type declarations. See [Run the tests](../okf/playbooks/run-the-tests.md).

## Package contents (20 Nov 2026)

`npm pack --dry-run --ignore-scripts` lists 15 files, package size 117.3 kB and unpacked size 517.8 kB: `LICENSE`, `NOTICE`, `README.md`, `package.json`, `firestore.rules`, `dist/index.js`, `dist/index.cjs`, `dist/index.d.ts`, `dist/index.d.cts`, and six documents: `docs/installation-guide.md`, `docs/SOURCES.md`, `docs/smoke-results-2026-11-19.md`, `okf/concepts/auth-customer.md`, `okf/concepts/data-model.md` and `okf/playbooks/uninstall-and-clean-up.md`. The documents are the installation guide and every page that the packaged documents link to, followed through every link. `npm run pack:check` asserts exactly this list and that every relative markdown link in a packaged document names a packaged file (a link inside the `okf` bundle that starts with a slash is read from the bundle root); a link to a file that is not packed fails the check.

The packaged documents also name 14 repository files in code spans that are not packed and are not links: ten more `okf` pages, `okf/playbooks/run-the-tests.md`, and the scripts `scripts/smoke-checkout.mjs`, `scripts/smoke-server.mjs` and `scripts/upstream-watch.mjs`. A reader of the package cannot open them; they are in the repository. The packaged installation guide says so in one sentence.

`package.json` has no `repository` field today, which provenance needs; adding it belongs to the owner's release decision.

Not done: a real publish, an install from a registry, the npm documentation page for `npm publish` itself (it could not be read), and any check of the protected-branch settings on GitHub.

[^npm-trusted]: Trusted publishing for npm packages (npm documentation, read 19 Nov 2026).

[^npm-provenance]: Generating provenance statements (npm documentation, read 19 Nov 2026).
