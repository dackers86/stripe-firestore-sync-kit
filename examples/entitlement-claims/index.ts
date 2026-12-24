// Example: a Firebase custom claim that follows the customer's Stripe subscription, and how the app reads it. Try it with a test-mode key; the key sets the mode.
// Every REPLACE_ME value must be replaced before use. Keys and signing secrets come from Firebase secrets, never from this file.
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { defineSecret } from 'firebase-functions/params';
import { onCall, onRequest } from 'firebase-functions/v2/https';
import {
  createFirestoreErasedStore,
  createFirestoreEventStore,
  createFirestoreSubscriptionStore,
  createStripeSubscriptionSource,
  createSubscriptionClaims,
  createSubscriptionHandlers,
  createWebhookFunction,
} from '../../src/index.js';

initializeApp();

const stripeKey = defineSecret('STRIPE_KEY');
const webhookSecret = defineSecret('STRIPE_WEBHOOK_SECRET');
const erasedKey = defineSecret('ERASED_MARK_KEY'); // 16 or more characters; the erasure uses the same one

/** The claim the hook owns. An entitled user holds `true`, or the plan name when the price is listed in PLANS. */
const CLAIM_NAME = 'subscription';

/** Price id to plan name. Replace the placeholder with a test-mode price id from the Stripe Dashboard. */
const PLANS = { price_REPLACE_ME: 'pro' } as const;

/**
 * HTTP: the Stripe webhook endpoint. After the subscription sync stores a subscription's state, the claims hook sets the claim from all of the
 * user's stored subscriptions. The `subscriptions` store is the same object the sync writes to, so the hook reads what the sync stored.
 */
export const stripeWebhook = onRequest(
  { secrets: [stripeKey, webhookSecret, erasedKey] },
  (req, res) => {
    const db = getFirestore();
    const erased = createFirestoreErasedStore(db, { key: erasedKey.value() });
    const subscriptions = createFirestoreSubscriptionStore(db);
    const handlers = createSubscriptionHandlers({
      erased,
      source: createStripeSubscriptionSource(stripeKey.value()),
      store: subscriptions,
      afterWrite: createSubscriptionClaims({
        auth: getAuth(),
        subscriptions,
        claimName: CLAIM_NAME,
        plans: PLANS,
      }),
    });
    return createWebhookFunction({
      endpointSecret: () => webhookSecret.value(),
      store: createFirestoreEventStore(db),
      handlers,
    })(req, res);
  },
);

/**
 * Callable: the app reads the claim from the caller's verified ID token, never from the request body. A claim changes when the token is next
 * refreshed, so after a purchase the app can force a refresh of the ID token before it reads the claim again.
 */
export const readAccess = onCall((request) => {
  const claim: unknown = request.auth?.token[CLAIM_NAME];
  const plan = typeof claim === 'string' ? claim : null;
  return { entitled: claim === true || plan !== null, plan };
});
