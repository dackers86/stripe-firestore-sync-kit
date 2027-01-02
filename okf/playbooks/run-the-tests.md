---
type: Playbook
title: Run the tests
description: What the test commands do, which mode they run in, and what must never be run.
status: draft
generated: { by: process:documentation, at: "2026-11-19T12:00:00Z" }
stale_after: "2027-02-19T00:00:00Z"
sources:
  - id: firebase-emulator
    resource: https://firebase.google.com/docs/emulator-suite/install_and_configure
    title: Install, configure and integrate Local Emulator Suite (Firebase documentation)
  - id: firebase-emulator-firestore
    resource: https://firebase.google.com/docs/emulator-suite/connect_firestore
    title: Connect your app to the Cloud Firestore Emulator (Firebase documentation)
tags: [tests]
---
# Run the tests

* `npm test` runs the unit tests. They use fixtures only and need no network and no key.
* `npm run test:emulator` runs the tests in `test/emulator` against the Firestore emulator: the Firestore event store, the Firestore subscription store and the subscription sync from a signed event to the stored document. It starts the emulator for the length of the run with `firebase emulators:exec` and a project id that starts with `demo-`, which has no live resources.[^firebase-emulator] The tests use `firebase-admin` and a fake Stripe source: no Stripe key and no real Firebase project.
* The emulator needs a Java runtime. The script uses `JAVA_HOME` when it is set, else the Homebrew `openjdk@25` folder, for that one command only; it changes no shell file and no link. The emulator is downloaded by `firebase-tools` on first use into `~/.cache/firebase/emulators/`.[^firebase-emulator]
* The emulator tests are not part of `npm run ci` and the GitHub workflow does not run them: changing the workflow is outside this change. Run them by hand before a pull request that touches the stores or the sync.
* The emulator loads `firestore.rules` from `firebase.json`, and the tests in `test/emulator/security-rules.test.ts` check who may read and write which document as a client would meet it. The stores and the sync write through the Admin SDK, which bypasses the rules. See [Security rules](/concepts/security-rules.md).[^firebase-emulator]
* `npm run pack:check` lists what `npm pack` would ship and fails on anything unexpected: the package holds `dist`, `LICENSE`, `NOTICE`, `README.md`, `package.json`, the rules and the listed documents only (no sources, tests, scripts, lockfile, emulator files or maps). It also checks that its dependencies are exactly `firebase-admin`, `firebase-functions` and `stripe`, that `firebase-functions` is its only peer, with the same range, that no script runs on install or publish, that `publishConfig` is exactly the public `next` tag, that the built library imports only Node's own modules and `stripe`, and that the built functions import only those, the Firebase SDKs and the library's `./lib` entry. The published `package.json` carries no script: `npm run kit:shrinkwrap`, which the release runs before it packs, rewrites it (`node scripts/kit-shrinkwrap.mjs --restore` puts it back), and the check fails if a published script would name a file that is not packed. The `NOTICE` file ships because section 4 of the Apache-2.0 licence in this repository asks for it to travel with copies.
* `npm run pack:install` packs the build, installs the tarball from a local file into a scratch project, and checks that every export is available through `import` and through `require` with the same names as `dist/index.js`, and that the type declarations compile for an ESM and a CommonJS consumer. It publishes nothing and contacts no registry.
* `npm run lint` and `npm run typecheck` must also pass; CI runs all of them.

Never run anything against a live Stripe account, never use a live key, and never deploy from a test run. See [Test mode only](/concepts/test-mode-only.md).

Expected result: all commands exit 0 and print their pass counts. A pull request states the counts it saw.

## Development tools

`firebase-tools` is a development dependency only. Four packages that `firebase-tools` pulls in (deep-freeze 0.0.1, railroad-diagrams 1.0.0, url-template 2.0.8, valid-url 1.0.9) have licence fields the allowlist does not accept; each is listed by name and exact version in `scripts/licence-exceptions.json` with its reason, so a version change asks the question again. The emulator connection reads its project id and host from the environment the script sets up; the Admin SDK connects when `FIRESTORE_EMULATOR_HOST` is set.[^firebase-emulator-firestore]

## Advisories and install warnings

None of the packages with an advisory is in the runtime tree of the published package: a test builds that tree from the lock file, the way the shrinkwrap is made at pack time, and checks it. `npm run audit` fails at high severity anywhere, and at any severity in a package that the published `npm-shrinkwrap.json` installs, so a moderate finding in a development tool does not fail the checks; read the full report with `npm run audit -- --audit-level=low`. Never run the audit command of the package manager by itself in this repository: when its first request fails, a second one carries the package name to the registry. `npm run audit` audits a copy under a placeholder name, and `.npmrc` turns the audit during an install off.

Four advisories in `qs` (below 6.16.1) were fixed by an override: `typed-rest-client` pins an older `qs`, and `package.json` makes it use 6.16.2, which other packages here already use. Remove the override when `typed-rest-client` no longer pins it.

The advisories below stay. All are rated moderate or low and are in development tools only.

* `minimatch`, development only: GHSA-g3hv-75wg-m249 (fixed in 11.0.1) and GHSA-c859-jr93-m5j4 (fixed in 11.0.8) in 10.2.6 (mutation tool) and 9.0.9 (`firebase-tools`).
* `minimatch` 11.x copies in the lock file, development only: GHSA-p9q2-3w37-w9wr (fixed in 11.0.25), GHSA-69rp-mmxg-f33g (fixed in 11.0.23) and GHSA-x3pc-7mcg-p4r2 (fixed in 11.0.14) in 11.0.10 and 11.0.13; GHSA-49wm-jrhm-7jr8 (fixed in 11.0.12) and GHSA-2mvf-44v5-7m6v (fixed in 11.0.11) in 11.0.10.
* `glob`, development only, through `firebase-tools`: GHSA-ph72-6qx5-m2gq (fixed in 15.0.5) and GHSA-w4g8-mp59-hhc3 (fixed in 15.0.14) in 10.5.0 and 14.0.9; GHSA-3g3m-2fjr-6pw4 (fixed in 13.0.7) in 10.5.0.

The automatic fix of the audit is not used here: its forced form changes major versions. The 10.2.6, 9.0.9 and `glob` copies need a new release of the tools that bring them in, so re-check at the next releases of `firebase-tools` and `@stryker-mutator/core`, and when the audit output changes; an override or a forced major version is not used for these. The 11.x copies of `minimatch` are tracked in [#509](https://github.com/dackers86/stripe-firestore-sync-kit/issues/509).

`npm ci` also warns that some packages are deprecated. `json-ptr` and `glob` come only from `firebase-tools`. `node-domexception` also comes with the package's dependencies (through `firebase-admin`), so a project that installs the kit can see that one warning.

[^firebase-emulator]: Install, configure and integrate Local Emulator Suite (Firebase documentation, read 19 Nov 2026).
[^firebase-emulator-firestore]: Connect your app to the Cloud Firestore Emulator (Firebase documentation, read 19 Nov 2026).
