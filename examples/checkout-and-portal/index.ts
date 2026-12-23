// Example: Checkout, the customer portal and the Stripe webhook as Firebase functions, in Stripe test mode.
// Every REPLACE_ME value must be replaced before use. Keys and signing secrets come from Firebase secrets, never from this file.
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { defineSecret } from 'firebase-functions/params';
import { HttpsError, onCall, onRequest } from 'firebase-functions/v2/https';
import {
  composeHandlers,
  createCheckoutSession,
  createFirestoreCustomerStore,
  createFirestoreErasedStore,
  createFirestoreEventStore,
  createFirestoreInvoiceStore,
  createFirestoreSubscriptionStore,
  createInvoiceHandlers,
  createInvoiceStripeClient,
  createPortalSession,
  createPortalStripeClient,
  createStripeClient,
  createStripeSubscriptionSource,
  createSubscriptionHandlers,
  createWebhookFunction,
  type CheckoutConfigInput,
} from '../../src/index.js';

initializeApp();

const stripeKey = defineSecret('STRIPE_KEY');
const webhookSecret = defineSecret('STRIPE_WEBHOOK_SECRET');
const erasedKey = defineSecret('ERASED_MARK_KEY'); // 16 or more characters; the erasure uses the same one

/** The allowlist: each price the app may sell, with the Checkout mode it is sold in. A price id that is not listed is refused. */
const PRICES = { price_REPLACE_ME: 'subscription' } as const;

/** Where Stripe may send a customer back to. Exact matches only, so list every return page the app uses. */
const SUCCESS_URLS = ['https://REPLACE_ME.example/checkout/done'];
const CANCEL_URLS = ['https://REPLACE_ME.example/checkout/cancel'];
const RETURN_URLS = ['https://REPLACE_ME.example/account'];

/** Built per request, so the secret is read only when a function runs. */
function checkoutConfig(): CheckoutConfigInput {
  return {
    stripe: createStripeClient(stripeKey.value()),
    store: createFirestoreCustomerStore(getFirestore()),
    erased: createFirestoreErasedStore(getFirestore(), { key: erasedKey.value() }),
    prices: PRICES,
    successUrls: SUCCESS_URLS,
    cancelUrls: CANCEL_URLS,
  };
}

/** Callable: a signed-in user asks for a Checkout link for one allowlisted price. The user id comes from the verified sign-in, never from the request. */
export const createCheckout = onCall({ secrets: [stripeKey, erasedKey] }, async (request) => {
  const data = request.data as Record<string, unknown>;
  const checkout = createCheckoutSession(checkoutConfig());
  const result = await checkout({
    uid: request.auth?.uid,
    priceId: data['priceId'],
    successUrl: data['successUrl'],
    cancelUrl: data['cancelUrl'],
  });
  if (!result.ok) throw new HttpsError('failed-precondition', result.code);
  return { url: result.url };
});

/** Callable: a signed-in user with a Stripe customer gets a link to the billing portal. It never creates a customer. */
export const openPortal = onCall({ secrets: [stripeKey, erasedKey] }, async (request) => {
  const data = request.data as Record<string, unknown>;
  const portal = createPortalSession({
    stripe: createPortalStripeClient(stripeKey.value()),
    store: createFirestoreCustomerStore(getFirestore()),
    erased: createFirestoreErasedStore(getFirestore(), { key: erasedKey.value() }),
    returnUrls: RETURN_URLS,
  });
  const result = await portal({ uid: request.auth?.uid, returnUrl: data['returnUrl'] });
  if (!result.ok) throw new HttpsError('failed-precondition', result.code);
  return { url: result.url };
});

/** HTTP: the Stripe webhook endpoint. It verifies the signature, records each event once and answers repeats with 200. */
export const stripeWebhook = onRequest(
  { secrets: [stripeKey, webhookSecret, erasedKey] },
  (req, res) => {
    const db = getFirestore();
    const erased = createFirestoreErasedStore(db, { key: erasedKey.value() });
    const handlers = composeHandlers(
      createSubscriptionHandlers({
        erased,
        source: createStripeSubscriptionSource(stripeKey.value()),
        store: createFirestoreSubscriptionStore(db),
      }),
      createInvoiceHandlers({
        erased,
        stripe: createInvoiceStripeClient(stripeKey.value()),
        invoices: createFirestoreInvoiceStore(db),
      }),
    );
    return createWebhookFunction({
      endpointSecret: () => webhookSecret.value(),
      store: createFirestoreEventStore(db),
      handlers,
    })(req, res);
  },
);
