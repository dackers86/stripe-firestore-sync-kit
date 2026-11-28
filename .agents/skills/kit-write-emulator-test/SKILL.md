---
name: kit-write-emulator-test
description: Write a test that runs the real handlers against the Firestore emulator with signed deliveries. Use when a store, a handler or the sync needs a test with real Firestore behaviour.
---
# Write an emulator test

Emulator tests live in `test/emulator/`. They run only through `npm run test:emulator`, which starts the emulator, runs `vitest.emulator.config.ts` and stops it. A Java runtime is needed. Run one emulator command at a time: the emulator uses a fixed port.

1. Start from the nearest existing file: `test/emulator/golden-replay.test.ts` shows the whole path (signed delivery, webhook handler, event record, fake Stripe fetch, stored document).
2. Get the database with `emulatorDb()` and a collection name with `uniqueCollection('prefix')` from `test/emulator/support.ts`. A name no other test uses means no clean-up between tests.
3. Build the delivery with `golden`, `signedRequest` and `FAKE_SECRET` from `test/support/golden.ts` and `test/support/sign.ts`. Use fixtures with made-up ids; never a real event body.
4. Make the fake Stripe answer what the kit fetches, and change its answer between deliveries to test order: a late older read, a duplicate, a missing event, a bad signature.
5. Assert on the stored document and on the number of event records, not only on the HTTP status.
6. Break the code on purpose once (change one condition in `src/`), see the new test fail, restore it.
7. Security rules are tested as a client would meet them in `test/emulator/security-rules.test.ts`; the Admin SDK used by the kit bypasses the rules.

Test mode only: the emulator uses a demo project and cannot reach a real one. Never put a key in a test. The Stripe test API tests are a different command (`npm run test:integration`) and need a Stripe test-mode key of your own.
