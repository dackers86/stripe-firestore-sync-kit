// Example: a scheduled function that recovers the webhook events that failed, for example after an outage longer than Stripe's retries.
// Copy it into your own functions. Try it with a test-mode key; the key sets the mode.
// Every REPLACE_ME value must be replaced before use. Keys and signing secrets come from Firebase secrets, never from this file.
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { info } from 'firebase-functions/logger';
import { defineSecret } from 'firebase-functions/params';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import {
  composeHandlers,
  createBackfill,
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
