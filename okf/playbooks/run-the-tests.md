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
* `npm run pack:check` lists what `npm pack` would ship and fails on anything unexpected: the package holds `dist`, `LICENSE`, `NOTICE`, `README.md` and `package.json` only (no sources, tests, scripts, lockfile, emulator files or maps). It also checks that the package has no runtime dependencies, that its peer dependencies are exactly `firebase-admin`, `firebase-functions` (both optional) and `stripe`, that no script runs on install or publish, that no `publishConfig` is set, and that the built files import only Node's own modules and `stripe`. The `NOTICE` file ships because section 4 of the Apache-2.0 licence in this repository asks for it to travel with copies.
* `npm run pack:install` packs the build, installs the tarball from a local file into a scratch project, and checks that every export is available through `import` and through `require` with the same names as `dist/index.js`, and that the type declarations compile for an ESM and a CommonJS consumer. It publishes nothing and contacts no registry.
* `npm run lint` and `npm run typecheck` must also pass; CI runs all of them.

Never run anything against a live Stripe account, never use a live key, and never deploy from a test run. See [Test mode only](/concepts/test-mode-only.md).

Expected result: all commands exit 0 and print their pass counts. A pull request states the counts it saw.

## Development tools

`firebase-tools` and `firebase-admin` are development dependencies only. Four packages that `firebase-tools` pulls in (deep-freeze 0.0.1, railroad-diagrams 1.0.0, url-template 2.0.8, valid-url 1.0.9) have licence fields the allowlist does not accept; each is listed by name and exact version in `scripts/licence-exceptions.json` with its reason, so a version change asks the question again. `npm audit --audit-level=high` passes; 13 moderate findings in development tooling are accepted, and none is in the published package, which has no runtime dependencies. The emulator connection reads its project id and host from the environment the script sets up; the Admin SDK connects when `FIRESTORE_EMULATOR_HOST` is set.[^firebase-emulator-firestore]

[^firebase-emulator]: Install, configure and integrate Local Emulator Suite (Firebase documentation, read 19 Nov 2026).
[^firebase-emulator-firestore]: Connect your app to the Cloud Firestore Emulator (Firebase documentation, read 19 Nov 2026).
