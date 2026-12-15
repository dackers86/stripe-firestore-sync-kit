# Quickstart: run the kit against the Stripe CLI in test mode

This takes you from a clone of the repository to a webhook handler that answers real, signed Stripe test events on your own machine. Everything runs in Stripe test mode. The handler refuses live-mode events, and no key is written to a file.

## What you need

- Node.js 22 or later and npm.
- The [Stripe CLI](https://docs.stripe.com/stripe-cli), with a Stripe account in test mode.
- For the optional integration run only: Java 25 or later, for the Firestore emulator. The script uses the runtime that `JAVA_HOME` points to, or else the Homebrew `openjdk@21` folder if it exists. That folder holds Java 21, which firebase-tools 15.39 and later report as deprecated, so point `JAVA_HOME` at a Java 25 or later installation.

Log the CLI in once. This opens a browser to approve the test account:

```sh
stripe login
```

## 1. Install and build

```sh
npm ci
npm run build
```

`npm run build` writes the package to `dist/`. The smoke server loads the build, not the source.

## 2. Start the webhook server (terminal A)

The command reads the CLI's test signing secret into this one process and nothing else:

```sh
SMOKE_WEBHOOK_SECRET="$(stripe listen --print-secret)" node scripts/smoke-server.mjs --port 4242 --self-checks
```

The server prints a request counter, a status and a fixed code for each event. It never prints a header, a signature, a body or a secret. Its default port is 4242.

## 3. Forward test events to the server (terminal B)

```sh
stripe listen --events checkout.session.completed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,invoice.paid,invoice.payment_failed,payment_intent.succeeded --forward-to http://127.0.0.1:4242/webhook
```

The first line of output shows the signing secret. Do not save or share that output.

## 4. Create test events (terminal C)

```sh
stripe trigger checkout.session.completed
stripe trigger customer.subscription.created
```

Each forwarded event should appear in terminal A as `200 applied`, counted under its event type.

## 5. Stop and read the summary

Press Ctrl-C in terminal A. The summary line shows the request counts. A valid event is answered `200` (`applied` for a new event, `duplicate` for a repeat). With `--self-checks`, the server also re-sends one signed event in four altered forms. Those four answers are deliberate refusals, so a `400` line for each one is expected. They are printed on a `self-checks:` line and are not counted in the request totals:

- the same event id again answers `200 duplicate`;
- a body changed by one byte answers `400 no_match`;
- a different signing secret answers `400 no_match`;
- a live-mode copy answers `400 live_event_refused`.

A trigger command can cause events of other types too, so the counts may be higher than the number of commands. For what this run does and does not cover, see [smoke-test.md](smoke-test.md).

## Optional: the integration run

`npm run test:integration` runs the kit against the Stripe test-mode API and the Firestore emulator. It needs a test-mode secret key in the environment variable `STRIPE_TEST_SECRET_KEY`, the Stripe CLI on the path and Java 25 or later. Set the key in your shell without writing it to a file:

```sh
export STRIPE_TEST_SECRET_KEY=<your test-mode secret key, starting with sk_test_>
npm run test:integration
```

With a missing item the command prints one line for each and exits without running a test. A live or restricted key is refused before any request. See [integration-tests.md](integration-tests.md).

## Optional: the checkout smoke run

`scripts/smoke-checkout.mjs` runs the checkout function against the test sandbox. With `--create-test-price` it creates one test product and one one-off test price, then makes two simultaneous Checkout requests for one throwaway user. It runs only with the explicit `--run` flag and a test-mode key in `STRIPE_SECRET_KEY`:

```sh
STRIPE_SECRET_KEY=<your test-mode secret key> node scripts/smoke-checkout.mjs --run --create-test-price
```

It prints only fixed lines: no key, id, header or body.

## Keep secrets out of the repository

Keys and signing secrets stay in your shell or in the function secret store. Do not add them to a file in the repository, to a commit or to a pull request.
