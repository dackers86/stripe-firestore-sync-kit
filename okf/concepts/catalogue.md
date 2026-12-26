---
type: Reference
title: Product and price catalogue
description: How the kit keeps Stripe products and prices in Firestore from events and from a one-off sync, and how Checkout can sell a price from that catalogue.
status: draft
generated: { by: process:documentation, at: "2026-11-21T12:00:00Z" }
stale_after: "2027-02-20T00:00:00Z"
sources:
  - id: stripe-product
    resource: https://docs.stripe.com/api/products/object
    title: The Product object (Stripe API reference)
  - id: stripe-product-list
    resource: https://docs.stripe.com/api/products/list
    title: List all products (Stripe API reference)
  - id: stripe-price
    resource: https://docs.stripe.com/api/prices/object
    title: The Price object (Stripe API reference)
  - id: stripe-price-list
    resource: https://docs.stripe.com/api/prices/list
    title: List all prices (Stripe API reference)
  - id: stripe-event-types
    resource: https://docs.stripe.com/api/events/types
    title: Types of events (Stripe API reference)
tags: [catalogue, checkout, firestore]
---
# Product and price catalogue

The catalogue is optional. Nothing here runs unless the handlers are passed to the webhook handler, the sync is called, or a lookup is passed to the checkout function.

## Events

`createCatalogueHandlers({ stripe, catalogue })` handles `product.created`, `product.updated`, `product.deleted`, `price.created`, `price.updated` and `price.deleted`.[^stripe-event-types] The event only says which object changed. The handler fetches the product or price again and writes what Stripe says now, so a stale or replayed body cannot set a name, an amount or an active flag.

| What happens | How it is recorded |
| --- | --- |
| A product or price is created or updated | The fetched state is written. |
| It is archived (`active` false) | The state is written with `active` false. A product is "currently available for purchase" only while it is active, and a price "can be used for new purchases" only while it is active.[^stripe-product][^stripe-price] |
| Stripe no longer has it (a deleted product, or the error `resource_missing`) | On a deletion event (`product.deleted`, `price.deleted`) a tombstone is written over the fields it had: `active` false, `deleted` true. On any other event the stored record is left as it is, so a key that cannot see the object does not mark it deleted. A deleted object is never revived by a later event. |

The documents are `stripeProducts/{id}` (`name`, `active`, `description`, `defaultPriceId`, `images`, `created`, `deleted`, `observedAt`, `revision`) and `stripePrices/{id}` (`productId`, `active`, `currency`, `unitAmount`, `currencyOptions`, `type`, `interval`, `intervalCount`, `billingScheme`, `usageType`, `tiersMode`, `tiers`, `lookupKey`, `created`, `deleted`, `observedAt`, `revision`). `billingScheme` is `per_unit` or `tiered`, `usageType` is `licensed` or `metered` for a recurring price, and for a tiered price `tiersMode` is `graduated` or `volume` and `tiers` lists each tier as `upTo` (null for the last), `unitAmount` and `flatAmount`, so an application can show how a price is charged.[^stripe-price] Stripe sends the tiers only when they are expanded, so the kit asks for them on every retrieve and list of prices. `currencyOptions` maps each currency code of a price with currency options to its `unitAmount` (null for a tiered price); it is asked for in the same way. The display document does not carry it. A field that Stripe did not send is stored as null. Product metadata and the price nickname are not kept. Product images are kept as https urls, up to 8. A name is cut to 200 characters and a description to 500, with control characters replaced.

Every write merges and stores a new random `revision`. The handler reads the record's revision before it fetches, and a write is accepted only on that revision, in one transaction; no clock is compared. Else it fetches again, up to five times, then the delivery fails and Stripe sends it again. A record written by an earlier version has no `revision`; it reads as the time it was written, so stored documents need no migration. A tombstone replaces a record that is not deleted whatever its revision, and a deleted record is never written again. A repeat delivery is answered by the event record and does no work. An object of the other mode is skipped with a code: `live_object` when the key is in test mode, `mode_mismatch` when it is in live mode. An object that is not the one the event named, and a body with no product or price id, are skipped with `object_mismatch` and `no_object_id`. If a fetch or a write fails, nothing is recorded and the answer is 500, so Stripe delivers the event again.

## The one-off sync

`syncCatalogue({ stripe, catalogue })` lists the active products and then the active prices, a page at a time, and writes each one the same way. The list calls take an `active` filter, a `limit` of 1 to 100 (the default here is 100) and the id of the last item as `starting_after`, and answer with `has_more`.[^stripe-product-list][^stripe-price-list] `maxItems` (default 1000) is the most products, and the most prices, one run reads. The run stops at exactly that many, in the middle of a page if need be, writes only the items up to the cap, and requests no further page. It says so (`stopped: 'max_items'`) only when at least one item was left unread; a catalogue of exactly `maxItems` items, or fewer, is `complete`. There is no cursor between runs: a later run starts again from the first page, writes the same documents and does not get past the limit. To sync a larger catalogue, set `maxItems` above the number of active products and above the number of active prices. An item of the other mode is counted as read, towards `maxItems`, and never written; it is counted as refused. An item whose stored record is a deleted one is not written either and is counted in `deletedRecords`, not in `products` or `prices`. The list only finds the items: each one is then read, fetched by its id and written like an event, in the same retry loop, so state that an event wrote in the meantime is kept. This needs a client with `retrieve` as well as `list`, and costs one more Stripe request per item. With `reconcile: true` (default false) the run also reads the ids of the stored active products and prices (`listActive` of the store, at most `maxItems` of each), fetches by id every one the active listing did not return and writes what Stripe says (an archive is stored; an item Stripe returns nothing for is left as it is, because only a deletion event writes a tombstone), then refreshes the display documents of those products; this repairs an archive whose event never reached the kit, at one more request per such item. A delete whose event never reached the kit is not repaired: Stripe returns nothing for the item, so it stays active as stored, and it is counted in `reconciled.gone` and listed by id in `reconciled.goneIds` for a look. The check is skipped when the run stopped at `maxItems` because the listing is then incomplete. The result then has `reconciled: { products, prices, gone: { products, prices }, goneIds: { products, prices }, complete }`, where `goneIds` lists the ids of the `gone` items (at most `maxItems` of each, as the store returned them), where `complete` is false when the check did not see every stored active item (a stored list was cut at `maxItems`, or the run stopped at `maxItems`).

It lists only active items. A product or price that was archived or deleted while no event reached the kit is not changed by the sync; the backfill of missed events recovers those. See [Backfill](/concepts/backfill.md).

## Checkout

`createCatalogueLookup(store)` returns a lookup that can be passed as `catalogue` to `createCheckoutSession`. The allowlist is checked first and always wins: an allowlisted price is sold in the mode the allowlist gives and the catalogue is not read, even if it lists that price as archived. Only for a price that is not on the allowlist is the catalogue read, and only for an id shaped like a price id. A price is sold when its document is active and not deleted and its product's document exists, is active and is not deleted; a one-time price is sold in payment mode and a recurring price in subscription mode, and any other type is not sold. Otherwise the answer is the same `price_not_allowed`. If the catalogue cannot be read the answer is `upstream_error` and Stripe is not called. With a catalogue the allowlist may be empty; without one it may not. See [Checkout session](/concepts/checkout-session.md).

## What the tests cover

With a fake Stripe client and a fake Firestore, and, for the stores, the sync and the lookup, on the Firestore emulator (a sync of two pages of 120 products and prices, an older observation refused, a deleted price kept deleted). Not verified: a live Stripe account. Stripe's pages do not say what a retrieve of a deleted product returns, so the client treats both a deleted object and `resource_missing` as gone, and the page for deleting a price was not read.

[^stripe-product]: The Product object (Stripe API reference, read 20 Nov 2026).
[^stripe-product-list]: List all products (Stripe API reference, read 20 Nov 2026).
[^stripe-price]: The Price object (Stripe API reference, read 20 Nov 2026).
[^stripe-price-list]: List all prices (Stripe API reference, read 20 Nov 2026).
[^stripe-event-types]: Types of events (Stripe API reference, read 20 Nov 2026).
