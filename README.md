# stripe-firestore-sync-kit

A Firebase function kit (an npm package that exports Cloud Functions factories) that is planned to keep Stripe and Firestore in sync, in test mode only. This repository is at its first slice: a TypeScript skeleton with every quality gate in place and no Stripe behaviour yet.

**Status: work in progress, private.** Nothing here is published, supported or ready to use.

- Not affiliated with or endorsed by Stripe or Google.
- Test mode only and emulators only. No live keys, no accounts, no card data: card numbers must never reach this code, its logs or its storage.
- Written from public documentation only; see [docs/SOURCES.md](docs/SOURCES.md).
- The webhook handler (slice 1) verifies the signature on the raw body, answers with fixed codes and records each event once; if the work fails nothing is recorded and it answers 500, so Stripe's retry runs again. See the webhook handler page in the knowledge bundle (`okf/concepts/webhook-handler.md`). It is not yet wired to a Cloud Function.
- The checkout function (slice 2) turns a signed-in user and an allowlisted price into a hosted Checkout url: prices and urls come from allowlists in the config, never from the caller, and a live key or a live-mode session is refused. It is tested only against a fake Stripe client until a smoke run is done on purpose. Success and cancel urls are exact-match allowlist entries (no prefixes or patterns), so an app with several return pages lists each of them.

## Run the gates

```sh
npm ci && npm run ci
```

`npm run ci` runs, in order: lint, format check, typecheck, the knowledge bundle check and its tests, unit tests with a coverage floor (80 percent of lines), build, package contents check, `npm audit --audit-level=high`, the dependency licence check, the secret scan and the clean-room check. Each gate is also a script of its own (see `package.json`).

## Licence

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Copyright (c) 2026 Darren Ackers.
