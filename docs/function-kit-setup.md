# Function kit setup

This page sets up the function kit in a Firebase project: the three functions, their settings and secrets, and the rules. Use Stripe test mode first.

## Install

Install the kit with the Firebase CLI (firebase-tools 15.32.0 or later) and Node.js 22 or later ([requirements](installation-guide.md#before-you-install)), in the project folder:

```sh
firebase functions:kits:install --package @dacks_developer/stripe-firestore-sync-kit@next
```

The command asks for the name of the kit, of an instance and for the region of its functions, writes the kit into `function-kits/<kit>/source` and adds it to `firebase.json`. Then give the instance its settings and secrets (steps 4 to 6 below, in the folders it wrote), merge the rules, and deploy.

### Non-interactive install

In a script or a CI job, where nobody can answer a prompt, add `--force`, which accepts the confirmation prompts, and `--no-configure`, which skips the parameter prompts:

```sh
firebase functions:kits:install --package @dacks_developer/stripe-firestore-sync-kit@next --force --no-configure
```

`--no-configure` does not ask for the region, so set `FUNCTION_DEFAULT_REGION` in the instance's `.env` file (step 4 below) before you deploy. `--force` also accepts the confirmation for a package that is not one of Firebase's own kits, so check the package name before you run it.

To try a change that is not released, write the installable folder from a clone of this repository instead, and install it with `--no-audit --no-fund`:

1. In this repository, run `npm ci && npm run build`.
2. Make an empty project folder and write the installable kit into it with `npm run kit:bundle -- PROJECT/function-kits/stripe/source`. Then install and build there, with nothing to edit:

   ```sh
   npm ci --no-audit --no-fund
   npm run build
   ```

   The folder carries an `.npmrc` that keeps a later plain `npm install` from sending an audit request.

3. Write `firebase.json` with the kit entry. The shape is from Firebase CLI 15.37.0; this repository now pins 16.0.1:

```json
{
  "functions": [
    {
      "kit": "stripe",
      "source": "function-kits/stripe/source",
      "instances": { "stripe": "function-kits/stripe/config-stripe" }
    }
  ],
  "firestore": { "rules": "firestore.rules" },
  "emulators": {
    "functions": { "port": 5001 },
    "firestore": { "port": 8080 },
    "singleProjectMode": true
  }
}
```

4. Write the text settings in `function-kits/stripe/config-stripe/.env`. Deploy reads this file; the emulator reads it too, and it writes any missing defaults into `.env.local`, which deploy does not read:

```text
SUBSCRIPTION_PRICE_IDS=price_REPLACE_ME
PAYMENT_PRICE_IDS=
CHECKOUT_SUCCESS_URLS=http://localhost:3000/done
CHECKOUT_CANCEL_URLS=http://localhost:3000/cancel
PORTAL_RETURN_URLS=http://localhost:3000/account
ENFORCE_APP_CHECK=off
CALLABLE_MAX_INSTANCES=10
FUNCTION_DEFAULT_REGION=us-central1
```

5. Write the secrets in `function-kits/stripe/source/.secret.local` with the plain names. Use a test-mode key (`sk_test_`) and the signing secret of a test endpoint (`whsec_`). `ERASED_MARK_KEY` is a random secret of at least 16 characters that you make up: it names the marks of erased users. Never commit this file.

```text
STRIPE_API_KEY=sk_test_REPLACE_ME
STRIPE_WEBHOOK_SECRET=whsec_REPLACE_ME
ERASED_MARK_KEY=REPLACE_ME_with_a_random_value
```

6. Merge the package's `firestore.rules` into the project's own rules file. A rules deploy replaces what is there, so do not copy over another file. Before you merge, check your own rules: Firestore grants a request when any rule allows it, so a broad allow in your file (for example on `{document=**}`) opens what the kit closes. Narrow any such rule first ([rules structure](https://firebase.google.com/docs/firestore/security/rules-structure)).
7. Start the emulators: `firebase emulators:start --only functions,firestore --project demo-<name>`. Wait for `All emulators ready`.
8. Check the webhook with a test event signed with the signing secret, using the scheme in [Stripe's webhook documentation](https://docs.stripe.com/webhooks#verify-manually): a `credit_note.created` event should be answered 200 `skipped`, and a wrong signature 400. Check the callables: a call without sign-in is refused with `unauthenticated`.

Settings and secrets are read when a request arrives. A missing or wrong value makes the function answer `misconfigured` without saying which setting. Look in the log of the function: its `misconfigured` entry names the setting, never its value.

## One Stripe account for each Firebase project

Use one Stripe account (or sandbox) for each Firebase project. Stripe sends every event of an account to every endpoint on it, and a user id is the same kind of value in every app, so two deployments on one account can store each other's subscriptions. The function kit has no setting that tells the apps apart: sharing an account is possible only with the library functions, whose `customerMetadata` setting is described in the installation guide, so give each function kit its own account.

## First deploy

The webhook endpoint needs the address of the deployed function, and the function needs the endpoint's signing secret. So the first deploy goes in this order:

1. Write the settings in the instance's `.env` file (step 4 of the setup) and create the secrets (step 5). Create each secret before the first deploy: a deploy that finds no secret of that name creates an empty one, which has no value to read. The endpoint does not exist yet, so give `STRIPE_WEBHOOK_SECRET` a placeholder of the right shape, `whsec_REPLACE_ME`. The kit answers `misconfigured` for any other shape.
2. Deploy the instance: `firebase deploy --only functions:<instance>`.
3. Create the webhook endpoint in Stripe at the address of `kit-<instance>-stripeWebhook`, with the event types of the [installation guide](installation-guide.md#3-the-webhook-endpoint), and copy its signing secret, which starts with `whsec_`.
4. Replace the value of `STRIPE_WEBHOOK_SECRET` with that secret: `firebase functions:secrets:set` for a name of your own, or a new version of the secret for a `kit-<instance>-` name, without a trailing line break. Then deploy the instance again, because a changed secret reaches the functions only on a deploy. While one endpoint replaces another, the value can hold both signing secrets separated by a space; set the single new secret again once the old endpoint is disabled.
5. Send the events that arrived while the placeholder was in place again: resend the failed deliveries from the Stripe Dashboard, or run the backfill of the installation guide for that period.

## Region

The kit sets no region of its own. Its functions take the region from the `FUNCTION_DEFAULT_REGION` setting of the instance: an install by name asks for it, and the folder of the steps above reads it from the `.env` file. To change it, edit that value and deploy again; see [the region section of the kit page](function-kit.md#region).

## App Check and the cap on instances

`ENFORCE_APP_CHECK` is `off` by default. **Turn it on before going live.**

While it is off, anyone who can sign in to your app's Firebase project can call `createCheckoutSession` and `createPortalSession` from any program, not only from your app, as often as they like. Calls can create customers and sessions in your Stripe account. How exposed that is depends on who can sign up: with open or anonymous sign-up, anyone can.

To turn it on:

1. Set up [App Check](https://firebase.google.com/docs/app-check) in your app and release that version, so that its calls carry a token. Calls from versions without it will be refused.
2. Check that your users' calls arrive with valid tokens ([monitor requests](https://firebase.google.com/docs/app-check/monitor-functions-metrics)).
3. Set `ENFORCE_APP_CHECK=on` in the instance's `.env` file (step 4 of the setup) and deploy the functions again.
4. Check the refusal: after the deploy, call `createCheckoutSession` from a program with no App Check token. It should answer `unauthenticated`. A call with a valid token should still work.

With it on, both callable functions answer `unauthenticated` to a call whose token is missing or not verified ([App Check for Cloud Functions](https://firebase.google.com/docs/app-check/cloud-functions)). The kit reads the setting on each call; only `on` turns it on.

`CALLABLE_MAX_INSTANCES` caps the instances of each of the two callable functions, 10 by default. When a function is at its cap, new requests wait and can then be refused with `429` ([manage functions](https://firebase.google.com/docs/functions/manage-functions)), so raise it if real users meet that. The cap is not a limit on calls: one instance serves many requests, and one user can use all of it.

`WEBHOOK_MAX_INSTANCES` is optional and not set by default. A whole number from 1 to 999 in the instance's `.env` file caps the instances of the webhook function after the next deploy; unset, empty or any other value leaves the function as it was, without a cap from the kit. Read [a burst of events](operations.md#a-burst-of-events-from-stripe) before you set it.

`ENABLE_CONFIRM_CHECKOUT` is optional and not set by default, and the kit then deploys the three functions above and nothing else. `on` in the instance's `.env` file adds a fourth callable, `confirmCheckoutSession`, after the next deploy (`kit-<instance>-confirmCheckoutSession`). A success page calls it with `{ sessionId }`, and it stores the subscription of that session at once instead of waiting for the webhook, as [the installation guide](installation-guide.md) describes. It reads `STRIPE_API_KEY`, `ERASED_MARK_KEY` and `CONFIRM_PAYMENTS` (below), and it counts toward `CALLABLE_MAX_INSTANCES`. Any value other than `on` leaves it out.

`CONFIRM_PAYMENTS` is optional and not set by default (off), and only the confirm function reads it. Like the other optional settings it goes in the instance's `.env` file, so a deploy needs no value for it. With `ENABLE_CONFIRM_CHECKOUT` on and `CONFIRM_PAYMENTS` set to `on`, `confirmCheckoutSession` also confirms a completed one-off payment session of the signed-in user: it reads the payment from Stripe again, stores it as the webhook would, and answers `{ paymentId }` instead of `{ subscriptionId }`. `ok` means the payment is stored, not that it is paid: its status can still be `processing`. Off, or unset, a payment session is answered `not_a_subscription`, as before, and a value other than `on` or `off` makes the function answer `misconfigured`. Nothing else changes, no new function is deployed and no parameter is added.

`ENABLE_SCHEDULED_BACKFILL` is optional and not set by default: the kit then deploys no scheduled function and no Cloud Scheduler job. `on` in the instance's `.env` file adds a scheduled function, `recoverMissedEvents` (`kit-<instance>-recoverMissedEvents`), after the next deploy. Every six hours it asks Stripe for the events of the last 30 days that Stripe still lists as undelivered and runs each one through the same handlers as the webhook; an event that was recorded before is left alone, so a run changes nothing the webhook has already done. Each run writes one log entry, `backfill`, with the counts `listed`, `applied`, `duplicates` and `failed` and the reason it stopped. The entry is a warning when `failed` is above zero. `applied` above zero run after run means the endpoint is not receiving those events: the backfill keeps finding what the webhook should have stored, so check the webhook endpoint. It reads `STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET` and `ERASED_MARK_KEY`, runs on one instance at a time, and is limited to 540 seconds a run; it stops itself at 480 seconds and logs its summary. It keeps the position it reached in one document, `stripeBackfillState/position`, and the next run goes on from there, so a large backlog is worked through over several runs. A full pass from the oldest event starts again once a day, and events that fail in three runs in a row are left behind by the position (the log entry `backfill_gave_up`, a warning) and tried again by the next full pass while Stripe still lists them. Merge the rules entry for that collection like the others: it is closed to every client. **What it costs:** Google Cloud Scheduler bills for each job after the free jobs of the account ([pricing](https://cloud.google.com/scheduler/pricing)), the function runs four times a day under the usual Cloud Functions charges ([pricing](https://firebase.google.com/pricing)), and every run reads the Events API of Stripe, which shares the rate limit of the account with your checkout ([rate limits](https://docs.stripe.com/rate-limits)). Handling an event can add Stripe reads. If you use a restricted key, it needs read access to Events while the backfill is on. Try it first with a test-mode key. Any value other than `on` leaves it out. To stop it after it was deployed, remove the setting and deploy again: Firebase asks before it deletes a deployed function ([manage functions](https://firebase.google.com/docs/functions/manage-functions)); then check in the Google Cloud console that its Cloud Scheduler job is gone. To recover events older than the last 30 days, or events Stripe no longer lists as undelivered, see [recover missed events](operations.md#recover-missed-events).

Neither setting limits calls per user, with App Check on or off. With `WEBHOOK_MAX_INSTANCES` unset, the webhook has no cap from the kit. It can be called by anyone and accepts only events signed with the signing secret.

Any other value of either setting makes both callable functions answer `misconfigured`.

## Required, and what the kit does not do

- Test and live use separate Firebase projects. This is required practice: stored records do not say which mode they came from, so one project must never receive both. The kit does not enforce it.
- The kit's checkout has two switches, for automatic tax and promotion codes ([the settings](function-kit.md#settings)), and no settings for a trial or a discount. Its other settings are the prices and the return pages. To use a trial or a discount, call the library's `createCheckoutSession` with its per-price `options` (see [the installation guide](installation-guide.md#checkout-options-per-price-optionspriceid)).
- The kit sets no custom claim, and its `stripeEntitlements` documents are closed to clients ([the function kit](function-kit.md#firestore-rules) shows an opt-in rule, and [what to gate on](installation-guide.md#what-to-gate-on) says which to use).
- The kit has no rate limiting. It has no App Check until `ENFORCE_APP_CHECK` is `on`.
- Refunds and disputes do not change entitlements. The kit writes the refund and dispute fields on the payment or invoice record. An entitlement changes only when Stripe sends `entitlements.active_entitlement_summary.updated`, or when the customer is deleted (`customer.deleted`), which empties its stored features.

## Secrets of a deployed instance

Each instance has secrets of its own. The code declares `STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET` and `ERASED_MARK_KEY`, and the Firebase CLI stores them for a kit as:

- `kit-<instance>-STRIPE_API_KEY`
- `kit-<instance>-STRIPE_WEBHOOK_SECRET`
- `kit-<instance>-ERASED_MARK_KEY`

So installing the kit leaves a `STRIPE_WEBHOOK_SECRET` that your project already has as it is, and two instances do not share a secret. An instance that is already deployed keeps the secrets it reads: there is nothing to move.

When the CLI asks you for a secret, during the install or a deploy, it stores your answer under these names. Use a test-mode key (`sk_test_`) and the signing secret of a test endpoint (`whsec_`).

### Choose the names, or deploy without prompts

`firebase functions:secrets:set` cannot write the names above: it turns `kit-stripe-STRIPE_API_KEY` into `KIT_STRIPE_STRIPE_API_KEY`, which is another secret, even where an error message of the CLI suggests that command. In a script or a CI job, point the instance at names of your own instead. Add these lines to the `.env` file in the instance's config folder:

```text
FIREBASE_SECRET_REF_STRIPE_API_KEY=SHOP_STRIPE_API_KEY
FIREBASE_SECRET_REF_STRIPE_WEBHOOK_SECRET=SHOP_STRIPE_WEBHOOK_SECRET
FIREBASE_SECRET_REF_ERASED_MARK_KEY=SHOP_ERASED_MARK_KEY
```

Check that each name is free with `firebase functions:secrets:get <name>`: setting a name that exists adds a new version, and every function that reads that name takes the new value. Then set them and deploy:

```sh
firebase functions:secrets:set SHOP_STRIPE_API_KEY
firebase functions:secrets:set SHOP_STRIPE_WEBHOOK_SECRET
firebase functions:secrets:set SHOP_ERASED_MARK_KEY
firebase deploy --only functions:<instance>
```

### Change a value

For a name of your own, run `firebase functions:secrets:set` again. For a `kit-<instance>-` name, add a new version of the secret in [Secret Manager](https://console.cloud.google.com/security/secret-manager), without a trailing line break. Either way, deploy the instance again: its functions take the new value then.

`firebase functions:secrets:prune` destroys the versions of secrets managed by the Firebase CLI that no deployed function uses, so check which functions use a secret before you run it.

## Function names, updating and uninstalling

A kit instance deploys its functions with the prefix `kit-<instance>-`: for an instance named `stripe`, `kit-stripe-stripeWebhook`, `kit-stripe-createCheckoutSession` and `kit-stripe-createPortalSession`. Register the address of `kit-<instance>-stripeWebhook` as the webhook endpoint in Stripe, enable the event types listed under [Events to enable](installation-guide.md#3-the-webhook-endpoint), and call the two callable functions by their prefixed names. The [kit page](function-kit.md#function-names) lists the commands to deploy, update and uninstall an instance, and what stays after an uninstall. The uninstall commands remove the instance's functions and its config folder; the secrets stay until you destroy them; the kit page lists the commands for the instance's own secrets.
