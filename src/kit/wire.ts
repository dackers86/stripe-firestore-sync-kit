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
import { signingSecrets, type WebhookSettings } from './settings.js';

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

type MadeClients = { readonly [Group in keyof KitClients]: ReturnType<KitClients[Group]> };

// Per instance. The API key is the only setting a client is made from, so only the set of the latest key is kept.
const madeClients = new WeakMap<KitClients, { apiKey: string; set: MadeClients }>();

/** The clients for this key: the ones already made, or a new set when the key is another one. */
function clientsFor(apiKey: string, clients: KitClients): MadeClients {
  const last = madeClients.get(clients);
  if (last?.apiKey === apiKey) return last.set;
  const set: MadeClients = {
    subscriptions: clients.subscriptions(apiKey),
    invoices: clients.invoices(apiKey),
    payments: clients.payments(apiKey),
    flags: clients.flags(apiKey),
    entitlements: clients.entitlements(apiKey),
  };
  madeClients.set(clients, { apiKey, set });
  return set;
}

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
  const made = clientsFor(apiKey, clients);
  return composeHandlers(
    createSubscriptionHandlers({
      source: made.subscriptions,
      erased,
      store: createFirestoreSubscriptionStore(db),
    }),
    createInvoiceHandlers({
      stripe: made.invoices,
      erased,
      invoices: createFirestoreInvoiceStore(db),
    }),
    createPaymentHandlers({
      stripe: made.payments,
      erased,
      payments: createFirestorePaymentStore(db),
    }),
    createFlagHandlers({
      stripe: made.flags,
      erased,
      flags: createFirestorePaymentFlagStore(db),
      payments: createFirestorePaymentStore(db),
      invoiceFlags: createFirestorePaymentFlagStore(db, { collection: 'stripeInvoices' }),
    }),
    createEntitlementHandlers({
      stripe: made.entitlements,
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
    endpointSecret: signingSecrets(settings.webhookSecret),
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
