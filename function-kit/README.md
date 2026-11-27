# Function kit

Status: in development

The ready-made kit beside the library; [the setup page](../docs/function-kit-setup.md) shows how to install it. It exports `stripeWebhook`, which handles subscriptions, invoices, payments, refund and dispute flags and entitlements, and the callables `createCheckoutSession` and `createPortalSession` for a signed-in user. The callable functions do no rate limiting, and require App Check only when it is turned on. Use separate Firebase projects for test and live: records do not store the mode, so one project must never hold both.

## Install

The kit is not on a registry, and it does not install as packed: its dependency on the library is a path into the repository (`file:..`). Until publication, point it at the library's package file. Look up neither package name in a registry.

1. In the repository: `npm ci && npm run build && npm pack`, then `(cd function-kit && npm pack)`. This gives `stripe-firestore-sync-kit-0.0.1.tgz` and `function-kit-0.0.1.tgz`.
2. In your Firebase project folder, unpack the kit and put the library's file inside it (`REPO` is the repository folder):

```sh
mkdir -p function-kits/stripe/source
tar -xzf REPO/function-kit/function-kit-0.0.1.tgz -C function-kits/stripe/source --strip-components=1
cp REPO/stripe-firestore-sync-kit-0.0.1.tgz function-kits/stripe/source/
```

3. In `function-kits/stripe/source`, repoint the dependency, switch off npm's audit and funding requests for this folder, and install:

```sh
npm pkg set dependencies.stripe-firestore-sync-kit=file:./stripe-firestore-sync-kit-0.0.1.tgz
printf 'audit=false\nfund=false\n' > .npmrc
npm install --no-audit --no-fund
```

Keep the `.npmrc`: a later plain `npm install` in this folder, such as one a tool runs, would otherwise send an audit request. Then follow the [setup page](../docs/function-kit-setup.md) (in the repository) for `firebase.json`, settings, secrets and rules.

## App Check and the cap on instances

| Setting                  | Default | Values                   |
| ------------------------ | ------- | ------------------------ |
| `ENFORCE_APP_CHECK`      | `off`   | `on` or `off`            |
| `CALLABLE_MAX_INSTANCES` | `10`    | a whole number, 1 to 999 |

**Turn App Check on before going live.** The [setup guide](../docs/function-kit-setup.md#app-check-and-the-cap-on-instances) says how, what stays exposed while it is off, and what the cap does not do. Any other value of either setting makes both callable functions answer `misconfigured`; the webhook reads neither.

## Wrong or missing settings

A function with a missing or wrong setting answers the fixed error `misconfigured` and does nothing else. The caller is not told which setting: the webhook answers 500 `{"error":"misconfigured"}` and a callable function fails with `failed-precondition`, with no details. The name of the setting, never its value, is in the log of the function.

## Firestore rules

The kit never deploys rules. Merge [the rules](rules/firestore.rules) into the rules file of the project: a rules deploy replaces the rules of the project with that file ([manage rules](https://firebase.google.com/docs/rules/manage-deploy)). They let a signed-in user read their own payment, invoice, subscription and customer records, close every other collection and close writes to every client.

## Time-to-live for event records

Event records carry `expiresAt`. Without a time-to-live policy on that field they are kept for ever. Create it once for each project ([time-to-live](https://firebase.google.com/docs/firestore/ttl)):

```sh
gcloud firestore fields ttls update expiresAt --collection-group=stripeEvents --enable-ttl --database='(default)' --project=PROJECT_ID
```

## Erasing a user

The function kit has no erasure function and no user-deleted trigger. Erasing a user in your app does not cancel their subscriptions here: they keep billing. Cancel them in your app before or during erasure, or add a function of your own with the library's `createUserErasure`, which cancels them by default (this cannot be undone). The library's erasure page explains it. Give that function `erased: createFirestoreErasedStore(db, { key })` with the value of the kit's `ERASED_MARK_KEY` secret and the default collection: the webhook then writes nothing for a user it marks. With another key or collection, or with `erased: false`, events can write the user's records again. The callable functions do not read the marks, so a sign-in token from before the erasure can still start a checkout until it expires.

## Refunds and disputes

**Refunds and disputes do not change access.** The kit writes the refund and dispute fields on the payment or invoice record (`refunded`, `amountRefunded`, `fullyRefunded`, `disputed` and the dispute status). It changes no access: payment status, subscription records and entitlements follow only what Stripe reports. Your app must remove access itself, using these fields, when a refund or dispute should end a purchase. Stripe's [refunds](https://docs.stripe.com/refunds) reference describes the refund and dispute events; it does not say how an app should treat access.

## Logs

The kit logs fixed codes and the Stripe event id and type, and the subscription id on subscription lines. It never logs a key, a secret, a signature, a request body or personal data. Those ids identify Stripe objects, so keep the function logs access-controlled.

## Development

Run its tests from the repository root with `npm test`. `npm run build` writes its code to `function-kit/lib`, and `npm run kit:check`, which `npm run pack:install` runs, then checks what the package would contain and its Node engine, and loads it from the packed files. The package is private. Its dependency on the library is a path to this repository (`file:..`), and no install from a package registry is run for either of the two packages. The registry version of the dependency comes back only at publication.
