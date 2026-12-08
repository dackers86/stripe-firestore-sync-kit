// What every feature shares: the app, the secrets, the allowlists and the erased-user store.
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { defineSecret } from 'firebase-functions/params';
import { createFirestoreErasedStore } from '@dacks_developer/stripe-firestore-sync-kit/lib';

initializeApp();

export const stripeKey = defineSecret('STRIPE_KEY');
export const webhookSecret = defineSecret('STRIPE_WEBHOOK_SECRET');
export const erasedKey = defineSecret('ERASED_MARK_KEY');
export const secrets = [stripeKey, webhookSecret, erasedKey];

export const returnUrls = ['http://localhost:5000/done'];

export const log = (entry: unknown) => console.log('kit', JSON.stringify(entry));

// One erased-user store for the erasure and for every part that writes a record for a user.
export const erasedStore = () =>
  createFirestoreErasedStore(getFirestore(), { key: erasedKey.value() });

// The price allowlist is the document sampleConfig/prices: { "<price id>": "payment" | "subscription" }.
export async function allowedPrices(): Promise<Record<string, 'payment' | 'subscription'>> {
  const snapshot = await getFirestore().doc('sampleConfig/prices').get();
  return (snapshot.data() ?? {}) as Record<string, 'payment' | 'subscription'>;
}
