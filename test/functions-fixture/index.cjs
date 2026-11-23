// A tiny functions codebase for the Cloud Functions emulator: it wires the kit's own handlers, built into dist, to the Firebase Auth triggers, exactly as an
// installer would. It runs only inside the emulators started by `npm run test:integration`; nothing here is deployed.
const functions = require('firebase-functions/v1');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const {
  createCustomerOnUserDeleted,
  createFirestoreCustomerStore,
} = require('../../dist/index.cjs');

initializeApp();
const store = createFirestoreCustomerStore(getFirestore());
const onUserDeleted = createCustomerOnUserDeleted({ store });

exports.onUserDeleted = functions.auth.user().onDelete(async (user) => {
  await onUserDeleted({ data: { uid: user.uid } });
});
