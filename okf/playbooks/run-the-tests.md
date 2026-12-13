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
* The emulator needs a Java runtime. The script uses `JAVA_HOME` when it is set, else the Homebrew `openjdk@21` folder, for that one command only; it changes no shell file and no link. The emulator is downloaded by `firebase-tools` on first use into `~/.cache/firebase/emulators/`.[^firebase-emulator]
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

Four advisories stay (the audit shows them as 15 moderate entries, counting the packages that depend on them). The tools that bring them in were at their latest version, and each fix would force a major version on a package that did not ask for it:

* `minimatch` 10.2.6 (mutation tool) and 9.0.9 (`firebase-tools`), development only: GHSA-g3hv-75wg-m249, fixed in 11.
* `glob` 10.5.0 (`firebase-tools`), development only: GHSA-3g3m-2fjr-6pw4, fixed after 14.0.1.
* `uuid` 9.0.1 (`firebase-tools`), development only: GHSA-w5hq-g745-h8pq, fixed in 11.1.1.
* `@opentelemetry/core` 1.30.1 (`firebase-tools`), development only: GHSA-8988-4f7v-96qf, fixed in 2.8.0.

The automatic fix of the audit changes nothing here, and its forced form would move `firebase-tools` back to an old major version: run neither. Re-check the four at the next releases of `firebase-tools` and `@stryker-mutator/core`, and when the audit output changes; a `uuid` override or a forced major version is not used for these, because the tools that bring them in do not yet declare a fixed range.

`npm ci` also warns that four packages are deprecated. `json-ptr`, `uuid` and `glob` come only from `firebase-tools`. `node-domexception` also comes with the package's dependencies (through `firebase-admin`), so a project that installs the kit can see that one warning.

[^firebase-emulator]: Install, configure and integrate Local Emulator Suite (Firebase documentation, read 19 Nov 2026).
[^firebase-emulator-firestore]: Connect your app to the Cloud Firestore Emulator (Firebase documentation, read 19 Nov 2026).
