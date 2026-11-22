# Client-readable price catalogue

The synced catalogue (`stripeProducts` and `stripePrices`) is private: the shipped `firestore.rules` deny every client read of it. A pricing page in a web or mobile app often needs product names, images and prices without a server call. This opt-in feature keeps a second, smaller collection of display documents that you can open to clients, and leaves the private catalogue closed. It is off unless you create the store, pass it in, and deploy the opt-in rules file.

## What a client can read

One document per product in `stripeCatalogueDisplay`, with the product id as the document id:

| Field            | Content                                                                                                     |
| ---------------- | ----------------------------------------------------------------------------------------------------------- |
| `name`           | The product name.                                                                                           |
| `description`    | The product description, or null.                                                                           |
| `images`         | Up to 8 https image urls without credentials.                                                               |
| `defaultPriceId` | The default price, when it is one of the shown prices; otherwise null.                                      |
| `prices`         | Each shown price: `id`, `amount` (smallest currency unit), `currency`, `type`, `interval`, `intervalCount`. |

It holds no metadata, no lookup keys, no customer data, no timestamps and no live-mode object (the kit writes test-mode objects only). A product is in it only while the product is active and not deleted and at least one price is shown. A price is shown only when it is active, not deleted, charged per unit with a whole amount, and not metered. A tiered or usage-based price has no single amount, so it is left out. A product that is archived or deleted, or that loses its last shown price, has its document removed.

## Set it up

```ts
import {
  createCatalogueHandlers,
  createFirestoreCatalogueStore,
  createFirestoreDisplayCatalogue,
  syncCatalogue,
} from 'stripe-firestore-sync-kit';

const display = createFirestoreDisplayCatalogue(db); // db: your Firestore database
const handlers = createCatalogueHandlers({
  stripe: catalogueStripeClient,
  catalogue: createFirestoreCatalogueStore(db),
  display, // refreshed after each product or price event
});
// and once, to fill it: syncCatalogue({ stripe, catalogue, display })
```

`display.refresh(productId)` rebuilds one document from the private catalogue and writes it or removes it. It replaces the whole document and is safe to repeat. If it fails the handler throws, so the webhook is retried. Collection names can be changed with `collection`, `productsCollection` and `pricesCollection`; the display collection must differ from the private ones. The rules file names the default display collection, so change it there too if you rename it.

The sync lists only active items, so it does not remove the display document of a product that was archived while no event reached the kit. Events do that. Two refreshes of the same product that run at the same moment can write in either order; the next event or sync for that product repairs it.

## Open it to clients (opt-in)

`firestore.catalogue-display.rules` is the shipped `firestore.rules` plus one block, and nothing else changes:

```
match /stripeCatalogueDisplay/{id} {
  allow read: if true;
  allow write: if false;
}
```

Deploy that file instead of `firestore.rules`, or copy the block into your own rules. The kit writes with the Admin SDK, which bypasses the rules, so clients never need write access.

**The trade-off.** `allow read: if true` lets anyone with your project's public config read every display document, signed in or not, and run a list query over the whole collection. That is what a public price list is, but it means the names, descriptions, image urls and prices of every active product are public. Do not put anything in a Stripe product name, description or image that you would not put on a public page. Reads also cost Firestore reads, and a client can read the whole collection. To limit that, serve the page from a cache or a function instead and leave the collection closed (the default). Rules do not filter fields: a client that can read a document reads all of it.

## Checked

Unit tests cover the projection (which products and prices are left out) and the store with a fake database. The Firestore emulator tests prove that, with the opt-in rules, a client can read the display collection, cannot create, change or delete in it, and cannot read or write `stripeProducts` or `stripePrices`, and that with the shipped rules the display collection is closed. A deployed project is not tested. The rules follow the structure in [the Firebase guide to security rules](https://firebase.google.com/docs/firestore/security/get-started).
