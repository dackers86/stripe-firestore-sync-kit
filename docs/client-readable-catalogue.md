# Client-readable price catalogue

The synced catalogue (`stripeProducts` and `stripePrices`) is private: the shipped `firestore.rules` deny every client read of it. A pricing page in a web or mobile app often needs product names, images and prices without a server call. This opt-in feature keeps a second, smaller collection of display documents that you can open to clients, and leaves the private catalogue closed. It is off unless you create the store, pass it in, and deploy the opt-in rules file.

## What a client can read

One document per product in `stripeCatalogueDisplay`, with the product id as the document id:

| Field            | Content                                                                                                                    |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `name`           | The product name.                                                                                                          |
| `description`    | The product description, or null.                                                                                          |
| `images`         | Up to 8 https image urls without credentials.                                                                              |
| `defaultPriceId` | The default price, when it is one of the shown prices; otherwise null.                                                     |
| `prices`         | Each shown price: `id`, `amount` (smallest currency unit), `currency`, `taxBehavior`, `type`, `interval`, `intervalCount`. |
| `metadata`       | Only the product metadata keys you list (see below). The field is missing when there is none.                              |

It holds no metadata unless you list its keys, no lookup keys, no customer data, no timestamps. It holds only objects in the mode of the key that writes it, test or live. A product is in it only while the product is active and not deleted and at least one price is shown. A price is shown only when it is active, not deleted, charged per unit with a whole amount, not metered, and not divided into groups of units. A tiered, usage-based or per-group price (10 per 5 units, say) has no single amount per unit, so it is left out. A product that is archived or deleted, or that loses its last shown price, has its document removed.

Product ids of your own are kept: Stripe allows letters, numbers, `_` and `-` ([create a product](https://docs.stripe.com/api/products/create)). Prices are kept only with a `price_` id, so an old plan with an id of your own is left out: the handlers skip its events with `unsupported_id`, and `syncCatalogue` counts it in `refused`.

`taxBehavior` is the price's [tax behaviour](https://docs.stripe.com/tax/products-prices-tax-codes-tax-behavior): `inclusive` when `amount` includes tax, `exclusive` when tax is added to it, `unspecified` when it is not set on the price (Stripe Tax then applies your account's default), and null when the kit has no value. A price synced by an earlier version shows null until a price event or `syncCatalogue` writes it again. It says how to label the amount; it does not give a tax rate or a total.

## Publish chosen product metadata

Features, a sort order or a trial length for your price page can live in [product metadata](https://docs.stripe.com/metadata). None of it is published by default. List the keys to publish, at most 50, when you create the display catalogue:

`createFirestoreDisplayCatalogue(db, { publicMetadataKeys: ['features', 'order'] })`

**Warning: every value of a listed key becomes public.** With the opt-in rules anyone can read it, for every product that has the key. List only keys made to be shown, and never a key that holds an internal note, a cost, or anything about a person.

- Pass the same display catalogue to `createCatalogueHandlers`, `syncCatalogue` and `refreshDisplayCatalogue`. The handlers and the sync keep the listed keys, and no other metadata, in the private product record. A write without the display catalogue drops them, and the next display refresh then leaves them out.
- Values are copied as plain text: line breaks and runs of spaces become one space, an empty value is left out, and at most 500 characters are kept.
- After you add a key, run `syncCatalogue` with the display catalogue, because a product written earlier does not have the value yet.
- After you remove a key, a document loses it when it is next refreshed: run `refreshDisplayCatalogue` through the whole collection. `syncCatalogue` covers active products only, and the refresh keeps the document of a product Stripe no longer knows (see below).
- Only product metadata is published, not price metadata.

## Set it up

```ts
import {
  createCatalogueHandlers,
  createFirestoreCatalogueStore,
  createFirestoreDisplayCatalogue,
  syncCatalogue,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';

const display = createFirestoreDisplayCatalogue(db); // db: your Firestore database
const handlers = createCatalogueHandlers({
  stripe: catalogueStripeClient,
  catalogue: createFirestoreCatalogueStore(db),
  display, // refreshed after each product or price event
});
// and once, to fill it: syncCatalogue({ stripe, catalogue, display })
```

`display.refresh(productId)` rebuilds one document from the private catalogue and writes it or removes it. It replaces the whole document and is safe to repeat. If it fails the handler throws, so the webhook is retried. Collection names can be changed with `collection`, `productsCollection` and `pricesCollection`; the display collection must differ from the private ones. The rules file names the default display collection, so change it there too if you rename it.

The scheduled refresh, `refreshDisplayCatalogue`, rebuilds each document too, so it must be given the same `publicMetadataKeys` as the handlers and the sync; without them it removes the published metadata. The example `refreshCatalogueDaily` has a list for this, and it must match yours.

The sync lists only active items, so it does not remove the display document of a product that was archived while no event reached the kit. It does not write one for it either: with a display, the sync and each price event read the product of a price again before the document is rebuilt, so an archived product is not brought back by its prices that are still active. Events do that. Two refreshes of the same product that run at the same moment can write in either order; the next event or sync for that product repairs it.

## Repairing drift on a schedule

Events and the sync leave one gap: a product archived while no event reached the kit keeps its display document. `refreshDisplayCatalogue` closes it in small steps. It does not remove the document of a product that was deleted while no event reached the kit (see below). Each call checks at most `maxProducts` display documents (1 to 100, default 25), in document id order, starting after the cursor you give it:

```ts
import {
  createCatalogueStripeClient,
  refreshDisplayCatalogue,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';

const stripe = createCatalogueStripeClient(process.env.STRIPE_SECRET_KEY); // the key sets the mode
let after: string | undefined; // keep this between runs, for example in your scheduler's state
const result = await refreshDisplayCatalogue({ stripe, display, maxProducts: 25, after });
after = result.nextCursor; // undefined: the end was reached, start again from the beginning next time
```

For each document it fetches the product and its active prices from Stripe (two calls, so a call makes at most `2 * maxProducts`). An archived product loses its document, a changed name or price is rewritten, and a document that is already right is not written. The result counts `checked`, `written`, `removed`, `unchanged`, `failed` and `skipped`, and lists the ids in `gone`. A product that Stripe or the database fails on is counted and left as it was; the loop goes on, and the product is looked at again on the next pass. The call reads and writes only the display collection.

It uses only objects in the mode of the client's key ([test and live keys](https://docs.stripe.com/keys)). A product in the other mode is counted in `skipped` and its document stays as it is; a price in the other mode is left out of the document and counted there too. `createCatalogueStripeClient` sets the mode; a client you build yourself needs `mode: 'live'` for a live key, or every live product is skipped.

Stripe answers a deleted product and an id it does not know in the same way, so a key of the wrong account cannot be told from a deletion. The refresh therefore keeps the document and returns the id in `gone`. When you know the product was deleted, remove its document with `display.replace(id, null)`.

Limits: it never adds a product that has no document (events and the sync do that), at most 100 active prices are read per product, and nothing runs it for you. A catalogue of N documents is covered after `ceil(N / maxProducts)` calls: with 25 per call and a run every hour, 600 products take a day. Run it from your own scheduler, such as Cloud Scheduler calling a function; the kit does not deploy one.

## Open it to clients (opt-in)

`firestore.catalogue-display.rules` is the shipped `firestore.rules` plus one block, and nothing else changes:

```
match /stripeCatalogueDisplay/{id} {
  allow read: if true;
  allow write: if false;
}
```

Deploy that file instead of `firestore.rules`, or copy the block into your own rules. The kit writes with the Admin SDK, which bypasses the rules, so clients never need write access.

**The trade-off.** `allow read: if true` lets anyone with your project's public config read every display document, signed in or not, and run a list query over the whole collection. That is what a public price list is, but it means the names, descriptions, image urls, prices and listed metadata values of every active product are public. Do not put anything in a Stripe product name, description, image or listed metadata value that you would not put on a public page. Reads also cost Firestore reads, and a client can read the whole collection. To limit that, serve the page from a cache or a function instead and leave the collection closed (the default). Rules do not filter fields: a client that can read a document reads all of it.

## A plan that is archived but still held

An archived price leaves the display. A subscriber who still holds that price therefore finds no plan name in `stripeCatalogueDisplay`, and a client cannot read the name of the plan they hold. The private catalogue keeps it: an archived price stays in `stripePrices` with `active: false`, and its product stays in `stripeProducts` with the `active` value it had (`false` only when the product itself was archived). A deleted product or price is marked `deleted: true` and keeps its name too. Only your server reads those collections, through the Admin SDK, which the rules do not restrict.

Show the name from a function that checks the subscriber first, and return the name only:

```ts
// db: your Firestore database; uid: the signed-in user's id; subscriptionId: from the client, checked below
async function planName(uid: string, subscriptionId: string): Promise<string | null> {
  const sub = await db.collection('stripeSubscriptions').doc(subscriptionId).get();
  if (!sub.exists || sub.get('uid') !== uid) return null; // not this user's subscription
  const priceId = (sub.get('priceIds') as string[] | undefined)?.[0];
  if (priceId === undefined) return null;
  const price = await db.collection('stripePrices').doc(priceId).get();
  const productId = price.get('productId') as string | undefined;
  if (productId === undefined) return null;
  const product = await db.collection('stripeProducts').doc(productId).get();
  return (product.get('name') as string | undefined) ?? null;
}
```

The example reads the default collection names; if you changed `stripeSubscriptions`, `stripePrices` or `stripeProducts`, use your names. A price or product the kit never synced has no document, so the function returns null: show a generic name then.

## Checked

Unit tests cover the projection (which products and prices are left out, the tax behaviour, the listed metadata keys), the store with a fake database, and the bounded refresh (removal, rewrite, no write when unchanged, batch size, cursor, a failing product, objects of the other mode, a product Stripe does not know). The Firestore emulator tests prove that, with the opt-in rules, a client can read the display collection, cannot create, change or delete in it, and cannot read or write `stripeProducts` or `stripePrices`, and that with the shipped rules the display collection is closed. A separate emulator test pages through a display collection with the refresh and checks that the private collections are untouched. A deployed project is not tested. The rules follow the structure in [the Firebase guide to security rules](https://firebase.google.com/docs/firestore/security/get-started).
