/**
 * The wiring of the kit: checked settings, a database and Stripe clients become the handlers. Everything comes from the library's public
 * exports. Nothing here reads a parameter or starts an app, so tests give their own database and clients.
 */
import {
  composeHandlers,
  createEntitlementHandlers,
  createEntitlementsStripeClient,
  createFirestoreEntitlementStore,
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
  type EventHandler,
  type WebhookFunctionOptions,
} from 'stripe-firestore-sync-kit';
import type { KitSettings } from './settings.js';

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
  clients: KitClients = libraryClients,
): Record<string, EventHandler> {
  return composeHandlers(
    createSubscriptionHandlers({
      source: clients.subscriptions(apiKey),
      store: createFirestoreSubscriptionStore(db),
    }),
    createInvoiceHandlers({
      stripe: clients.invoices(apiKey),
      invoices: createFirestoreInvoiceStore(db),
    }),
    createPaymentHandlers({
      stripe: clients.payments(apiKey),
      payments: createFirestorePaymentStore(db),
    }),
    createFlagHandlers({
      stripe: clients.flags(apiKey),
      flags: createFirestorePaymentFlagStore(db),
      invoiceFlags: createFirestorePaymentFlagStore(db, { collection: 'stripeInvoices' }),
    }),
    createEntitlementHandlers({
      stripe: clients.entitlements(apiKey),
      entitlements: createFirestoreEntitlementStore(db),
    }),
  );
}

export function webhookFunction(
  settings: KitSettings,
  db: KitDatabase,
  clients: KitClients = libraryClients,
  log?: WebhookFunctionOptions['log'],
): ReturnType<typeof createWebhookFunction> {
  return createWebhookFunction({
    endpointSecret: settings.webhookSecret,
    store: createFirestoreEventStore(db),
    ttlDays: settings.eventRetentionDays,
    handlers: webhookHandlers(settings.apiKey, db, clients),
    ...(log === undefined ? {} : { log }),
  });
}
