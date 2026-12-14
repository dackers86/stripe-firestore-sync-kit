/**
 * The wiring of the kit: checked settings, a database and Stripe clients become the handlers. Everything comes from the library's public
 * exports. Nothing here reads a parameter or starts an app, so tests give their own database and clients.
 */
import {
  composeHandlers,
  createEntitlementHandlers,
  createEntitlementsStripeClient,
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
  createStripeSubscriptionSource,
  createSubscriptionHandlers,
  createWebhookFunction,
  type ErasedUserStore,
  type EventHandler,
  type WebhookFunctionOptions,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';
import type { WebhookSettings } from './settings.js';

/** The Stripe clients of the webhook, each made from the API key. */
export interface KitClients {
  readonly subscriptions: typeof createStripeSubscriptionSource;
  readonly invoices: typeof createInvoiceStripeClient;
  readonly payments: typeof createPaymentStripeClient;
  readonly flags: typeof createFlagStripeClient;
  readonly entitlements: typeof createEntitlementsStripeClient;
}

export const libraryClients: KitClients = {
  subscriptions: createStripeSubscriptionSource,
  invoices: createInvoiceStripeClient,
  payments: createPaymentStripeClient,
  flags: createFlagStripeClient,
  entitlements: createEntitlementsStripeClient,
};

/** A Firestore database: what every store of the webhook asks for. The invoice, flag and entitlement stores ask for the same as the payment store. */
export type KitDatabase = Parameters<typeof createFirestoreSubscriptionStore>[0] &
  Parameters<typeof createFirestorePaymentStore>[0];

/** The five handler groups: subscriptions, invoices, payments, refund and dispute flags, entitlements. */
export function webhookHandlers(
  apiKey: string,
  db: KitDatabase,
  erased: ErasedUserStore | false,
  clients: KitClients = libraryClients,
): Record<string, EventHandler> {
  return composeHandlers(
    createSubscriptionHandlers({
      source: clients.subscriptions(apiKey),
      erased,
      store: createFirestoreSubscriptionStore(db),
    }),
    createInvoiceHandlers({
      stripe: clients.invoices(apiKey),
      erased,
      invoices: createFirestoreInvoiceStore(db),
    }),
    createPaymentHandlers({
      stripe: clients.payments(apiKey),
      erased,
      payments: createFirestorePaymentStore(db),
    }),
    createFlagHandlers({
      stripe: clients.flags(apiKey),
      erased,
      flags: createFirestorePaymentFlagStore(db),
      invoiceFlags: createFirestorePaymentFlagStore(db, { collection: 'stripeInvoices' }),
    }),
    createEntitlementHandlers({
      stripe: clients.entitlements(apiKey),
      erased,
      entitlements: createFirestoreEntitlementStore(db),
    }),
  );
}

export function webhookFunction(
  settings: WebhookSettings,
  db: KitDatabase,
  clients: KitClients = libraryClients,
  log?: WebhookFunctionOptions['log'],
): ReturnType<typeof createWebhookFunction> {
  return createWebhookFunction({
    endpointSecret: settings.webhookSecret,
    store: createFirestoreEventStore(db),
    ttlDays: settings.eventRetentionDays,
    // The erasure of the app marks a user in this store; an event for a marked user then writes nothing.
    handlers: webhookHandlers(
      settings.apiKey,
      db,
      createFirestoreErasedStore(db, { key: settings.erasedMarkKey }),
      clients,
    ),
    ...(log === undefined ? {} : { log }),
  });
}
