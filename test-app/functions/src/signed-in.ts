// Features: Checkout, the billing portal and both mobile payment sheets. The user id comes from the verified sign-in.
import { getFirestore } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import * as kit from '@dacks_developer/stripe-firestore-sync-kit/lib';
import { allowedPrices, erasedStore, log, returnUrls, secrets, stripeKey } from './shared.js';

const refuse = (code: string) => new HttpsError('failed-precondition', code);

export const checkout = onCall({ secrets }, async (request) => {
  const db = getFirestore();
  const result = await kit.createCheckoutSession({
    stripe: kit.createStripeClient(stripeKey.value()),
    store: kit.createFirestoreCustomerStore(db),
    prices: await allowedPrices(),
    successUrls: returnUrls,
    cancelUrls: returnUrls,
    trials: kit.createFirestoreTrialStore(db),
    erased: erasedStore(),
    log,
  })({
    uid: request.auth?.uid,
    priceId: request.data?.priceId,
    successUrl: request.data?.successUrl,
    cancelUrl: request.data?.cancelUrl,
  });
  if (!result.ok) throw refuse(result.code);
  return result;
});

export const portal = onCall({ secrets }, async (request) => {
  const result = await kit.createPortalSession({
    stripe: kit.createPortalStripeClient(stripeKey.value()),
    store: kit.createFirestoreCustomerStore(getFirestore()),
    returnUrls,
    erased: erasedStore(),
    log,
  })({ uid: request.auth?.uid, returnUrl: request.data?.returnUrl });
  if (!result.ok) throw refuse(result.code);
  return result;
});

export const paymentSheet = onCall({ secrets }, async (request) => {
  const result = await kit.createPaymentSheet({
    stripe: kit.createPaymentSheetStripeClient(stripeKey.value()),
    store: kit.createFirestoreCustomerStore(getFirestore()),
    prices: await allowedPrices(),
    erased: erasedStore(),
    log,
  })({ uid: request.auth?.uid, priceId: request.data?.priceId });
  if (!result.ok) throw refuse(result.code);
  return result;
});

export const subscriptionSheet = onCall({ secrets }, async (request) => {
  const db = getFirestore();
  const result = await kit.createSubscriptionSheet({
    stripe: kit.createSubscriptionSheetStripeClient(stripeKey.value()),
    store: kit.createFirestoreCustomerStore(db),
    prices: await allowedPrices(),
    trials: kit.createFirestoreTrialStore(db),
    erased: erasedStore(),
    log,
  })({ uid: request.auth?.uid, priceId: request.data?.priceId });
  if (!result.ok) throw refuse(result.code);
  return result;
});
