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
  createEventProcessor,
  createFirestoreErasedStore,
  createFirestoreEventStore,
  createFirestoreInvoiceStore,
  createFirestoreSubscriptionStore,
  createInvoiceHandlers,
  createInvoiceStripeClient,
  createStripeEventsApi,
  createStripeSubscriptionSource,
  createSubscriptionHandlers,
} from '../../src/index.js';

initializeApp();

const stripeKey = defineSecret('STRIPE_API_KEY');
const webhookSecret = defineSecret('STRIPE_WEBHOOK_SECRET');
const erasedKey = defineSecret('ERASED_MARK_KEY'); // the same value the webhook uses

/**
 * Every six hours: lists the events of the last 30 days that Stripe still counts as undelivered, and runs each one through the same handlers
 * as the webhook. An event that was recorded before is skipped, so a run changes nothing the webhook has already done.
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
    const erased = createFirestoreErasedStore(db, { key: erasedKey.value() });
    // Keep this list the same as the webhook's handlers: an event of a type left out here is not recovered.
    const handlers = composeHandlers(
      createSubscriptionHandlers({
        source: createStripeSubscriptionSource(stripeKey.value()),
        erased,
        store: createFirestoreSubscriptionStore(db),
      }),
      createInvoiceHandlers({
        stripe: createInvoiceStripeClient(stripeKey.value()),
        erased,
        invoices: createFirestoreInvoiceStore(db),
      }),
    );
    const process = createEventProcessor({
      endpointSecret: webhookSecret.value(),
      store: createFirestoreEventStore(db), // the same collection as the webhook
      handlers,
    });
    const result = await createBackfill({
      events: createStripeEventsApi(stripeKey.value()),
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
