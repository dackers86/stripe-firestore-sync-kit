// Example: a scheduled function that recovers the webhook events that failed, for example after an outage longer than Stripe's retries.
// Copy it into your own functions. Try it with a test-mode key; the key sets the mode.
// Every REPLACE_ME value must be replaced before use. Keys and signing secrets come from Firebase secrets, never from this file.
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { info, warn } from 'firebase-functions/logger';
import { defineSecret } from 'firebase-functions/params';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import {
  composeHandlers,
  createBackfill,
  createCatalogueStripeClient,
  createFirestoreDisplayCatalogue,
  createEntitlementHandlers,
  createEntitlementsStripeClient,
  createEventProcessor,
  createFirestoreEntitlementStore,
  createFirestoreErasedStore,
  createFirestoreEventStore,
  createFirestoreInvoiceStore,
  createFirestorePaymentFlagStore,
  createFirestorePaymentStore,
  createFirestoreSubscriptionStore,
  createFlagHandlers,
  createFlagStripeClient,
  createInvoiceHandlers,
  createInvoiceStripeClient,
  createPaymentHandlers,
  createPaymentStripeClient,
  createStripeEventsApi,
  createStripeSubscriptionSource,
  createSubscriptionHandlers,
  refreshDisplayCatalogue,
} from '../../src/index.js';

initializeApp();

const stripeKey = defineSecret('STRIPE_API_KEY'); // the same secret the kit's webhook uses
const webhookSecret = defineSecret('STRIPE_WEBHOOK_SECRET');
const erasedKey = defineSecret('ERASED_MARK_KEY'); // the same value the webhook uses

/**
 * Every six hours: lists the events of the last 30 days that Stripe still counts as undelivered, and runs each one through the same five
 * handler groups as the webhook. An event that was recorded before is skipped, so a run changes nothing the webhook has already done.
 */
export const recoverMissedEvents = onSchedule(
  {
    schedule: 'every 6 hours',
    secrets: [stripeKey, webhookSecret, erasedKey],
    timeoutSeconds: 540,
    maxInstances: 1,
  },
  async () => {
    const db = getFirestore();
    const apiKey = stripeKey.value();
    const erased = createFirestoreErasedStore(db, { key: erasedKey.value() });
    // Keep these groups the same as the webhook's: an event of a type left out here is not recovered, and is then recorded as handled.
    const handlers = composeHandlers(
      createSubscriptionHandlers({
        source: createStripeSubscriptionSource(apiKey),
        erased,
        store: createFirestoreSubscriptionStore(db),
      }),
      createInvoiceHandlers({
        stripe: createInvoiceStripeClient(apiKey),
        erased,
        invoices: createFirestoreInvoiceStore(db),
      }),
      createPaymentHandlers({
        stripe: createPaymentStripeClient(apiKey),
        erased,
        payments: createFirestorePaymentStore(db),
      }),
      createFlagHandlers({
        stripe: createFlagStripeClient(apiKey),
        erased,
        flags: createFirestorePaymentFlagStore(db),
        payments: createFirestorePaymentStore(db),
        invoiceFlags: createFirestorePaymentFlagStore(db, { collection: 'stripeInvoices' }),
      }),
      createEntitlementHandlers({
        stripe: createEntitlementsStripeClient(apiKey),
        erased,
        entitlements: createFirestoreEntitlementStore(db),
      }),
    );
    const process = createEventProcessor({
      // The secret may hold more than one signing secret, separated by spaces or commas, as in the webhook.
      endpointSecret: webhookSecret
        .value()
        .split(/[\s,]+/)
        .filter(Boolean),
      store: createFirestoreEventStore(db), // the same collection as the webhook
      handlers,
    });
    const result = await createBackfill({
      events: createStripeEventsApi(apiKey),
      process,
      types: Object.keys(handlers),
    })();
    info('backfill', {
      listed: result.listed,
      applied: result.applied,
      duplicates: result.duplicates,
      failed: result.failed,
      stopped: result.stopped,
    });
  },
);

/**
 * The product metadata keys your project publishes (see docs/client-readable-catalogue.md, "Publish chosen product metadata"). The refresh
 * rebuilds each display document, so it must list the same keys as the handlers and syncCatalogue, or the metadata is removed each day.
 * REPLACE_ME: list your keys, or leave the list empty only if you publish no product metadata.
 */
const PUBLISHED_METADATA_KEYS: readonly string[] = [];

/** Pages of 100 products a daily run may read: 10 pages cover 1,000 products. The cursor is saved after each page, so a larger catalogue, or a run that stops at the time limit, finishes over several days. */
const MAX_CATALOGUE_PAGES = 10;

/**
 * Every day: checks the public price list (the display catalogue) against Stripe, product by product, and fixes what drifted. A product
 * that Stripe does not know (deleted, or an id of another account or mode) is logged as a warning, so you can look at it in the Dashboard. An archived product is removed from the list and is not logged.
 * Needs the display collection, see docs/client-readable-catalogue.md; a catalogue without one has nothing to refresh.
 */
export const refreshCatalogueDaily = onSchedule(
  {
    schedule: 'every 24 hours',
    secrets: [stripeKey],
    timeoutSeconds: 540,
    maxInstances: 1,
  },
  async () => {
    const db = getFirestore();
    const stripe = createCatalogueStripeClient(stripeKey.value()); // the key sets the mode
    const display = createFirestoreDisplayCatalogue(db, {
      publicMetadataKeys: PUBLISHED_METADATA_KEYS,
    });
    // The cursor lives outside the display collection, so the refresh never reads it as a product.
    const state = db.collection('kitOps').doc('catalogueRefresh');
    let after = ((await state.get()).get('after') as string | null | undefined) ?? undefined;
    let pages = 0;
    while (pages < MAX_CATALOGUE_PAGES) {
      const result = await refreshDisplayCatalogue({ stripe, display, maxProducts: 100, after });
      pages += 1;
      if (result.gone.length > 0) {
        warn('catalogue products Stripe does not know', { gone: [...result.gone] });
      }
      info('catalogue refresh page', {
        checked: result.checked,
        written: result.written,
        removed: result.removed,
        failed: result.failed,
      });
      after = result.nextCursor;
      // undefined means the end was reached: store null so the next run starts from the beginning.
      await state.set({ after: after ?? null });
      if (after === undefined) return;
    }
    warn('catalogue refresh stopped at its page limit; the next run continues from here', {
      pages,
    });
  },
);
