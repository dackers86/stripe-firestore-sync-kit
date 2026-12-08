// Feature: payments, invoices, subscriptions, claims, refunds and disputes, entitlements, catalogue and customer records.
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import * as kit from '@dacks_developer/stripe-firestore-sync-kit/lib';
import { erasedStore, log, stripeKey } from './shared.js';

export function handlers() {
  const db = getFirestore();
  const key = stripeKey.value();
  const erased = erasedStore();
  const subscriptions = kit.createFirestoreSubscriptionStore(db);
  const subscriptionSync = {
    erased,
    source: kit.createStripeSubscriptionSource(key),
    store: subscriptions,
    unlinked: kit.createFirestoreUnlinkedStore(db),
    afterWrite: kit.createSubscriptionClaims({ auth: getAuth(), subscriptions }),
    log,
  };
  return kit.composeHandlers(
    kit.createSubscriptionHandlers(subscriptionSync),
    kit.createUnlinkedAttachHandlers(subscriptionSync),
    kit.createInvoiceHandlers({
      erased,
      stripe: kit.createInvoiceStripeClient(key),
      invoices: kit.createFirestoreInvoiceStore(db),
    }),
    kit.createPaymentHandlers({
      erased,
      stripe: kit.createPaymentStripeClient(key),
      payments: kit.createFirestorePaymentStore(db),
    }),
    kit.createSessionHandlers({
      erased,
      stripe: kit.createSessionStripeClient(key),
      sessions: kit.createFirestoreSessionStore(db),
      trials: kit.createFirestoreTrialStore(db),
    }),
    kit.createFlagHandlers({
      erased,
      stripe: kit.createFlagStripeClient(key),
      flags: kit.createFirestorePaymentFlagStore(db),
      invoiceFlags: kit.createFirestorePaymentFlagStore(db, { collection: 'stripeInvoices' }),
    }),
    kit.createEntitlementHandlers({
      erased,
      stripe: kit.createEntitlementsStripeClient(key),
      entitlements: kit.createFirestoreEntitlementStore(db),
    }),
    kit.createCatalogueHandlers({
      stripe: kit.createCatalogueStripeClient(key),
      catalogue: kit.createFirestoreCatalogueStore(db),
      display: kit.createFirestoreDisplayCatalogue(db),
    }),
    kit.createCustomerRecordHandlers({
      erased,
      stripe: kit.createCustomerRecordsStripeClient(key),
      customers: kit.createFirestoreCustomerRecordStore(db),
    }),
  );
}
