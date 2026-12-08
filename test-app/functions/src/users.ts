// Features: a customer created on sign-up, and the erasure of a user's data when the user is deleted.
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { onUserCreated, onUserDeleted } from 'firebase-functions/identity';
import * as kit from '@dacks_developer/stripe-firestore-sync-kit/lib';
import { erasedStore, log, secrets, stripeKey } from './shared.js';

export const userCreated = onUserCreated({ secrets }, (event) =>
  kit.createCustomerOnUserCreated({
    stripe: kit.createStripeClient(stripeKey.value()),
    store: kit.createFirestoreCustomerStore(getFirestore()),
    erased: erasedStore(),
    log,
  })(event),
);

export const userDeleted = onUserDeleted({ secrets, retry: true }, async (event) => {
  const db = getFirestore();
  await kit.createUserErasure({
    db,
    store: kit.createFirestoreCustomerStore(db),
    stripe: kit.createErasureStripeClient(stripeKey.value()),
    claims: { auth: getAuth() },
    erased: erasedStore(),
    log,
  })({ data: { uid: event.data!.uid } });
});
