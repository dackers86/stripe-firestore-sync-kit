---
name: kit-add-stripe-event-handler
description: Add handling for a Stripe event type, with its fixture and replay test. Use when the kit must react to an event type it does not handle yet, or when an upstream change adds or alters an event.
---
# Add a Stripe event handler

Read `okf/concepts/webhook-handler.md` first. A handler lives in `src/<area>/handlers.ts` and is returned in a record keyed by the event type, as `src/invoices/handlers.ts` does.

1. Write the unit test first, with a fake Stripe client and a fake store (see `test/support/fake-stripe.ts`). Cases: the stored state follows what Stripe says now, a live-mode object is skipped, an object that is not the one named is skipped, an object Stripe no longer has is handled.
2. Write the handler. The event only names the object: fetch it again from Stripe and write that, never the event body. Take `observedAt` before the fetch. Return `{ skipped: 'code' }` for a skip.
3. Write the store write (or reuse one) so an older read never replaces a newer one.
4. Export the factory and its types from `src/index.ts`; `npm run pack:install` checks the exports.
5. Add the fixture `test/fixtures/stripe-events/<type>.json` (made-up `_test_` ids, no personal or card data) and add the new registry to `test/golden-fixtures.test.ts`: it fails when a registered type has no fixture.
6. Add a replay case on the emulator beside the existing ones in `test/emulator/` (see the `write an emulator test` skill): applied once, duplicate, bad signature.
7. Docs: the events table in `docs/installation-guide.md`, `docs/features.md` (the list of event types without a handler is checked by `test/event-docs-drift.test.ts`), the matching `okf/concepts/` page, and a line under Unreleased in `CHANGELOG.md`.
8. If it writes a new collection, add it to the uninstall list in `docs/operations.md` and to `firestore.rules` only if clients may read it.

Finish with `npm run ci` and `npm run test:emulator`.
