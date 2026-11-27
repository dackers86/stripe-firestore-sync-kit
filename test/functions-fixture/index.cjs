// A tiny functions codebase for the Cloud Functions emulator: it wires the kit's own handlers, built into dist, to the Firebase Auth triggers, exactly as an
// installer would. It runs only inside the emulators started by `npm run test:integration`; nothing here is deployed.
const functions = require('firebase-functions/v1');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { createHash } = require('node:crypto');
const {
  createCustomerOnUserCreated,
  createCustomerOnUserDeleted,
  createFirestoreCustomerStore,
  createFirestoreEventStore,
  createFirestorePaymentStore,
  createPaymentHandlers,
  createWebhookHandler,
} = require('../../dist/index.cjs');

initializeApp();
// The mapping goes to a collection named with the run id that `npm run test:integration` gives the emulators (the same name as fixtureCustomerCollection() in
// test/integration/support.ts), so it never touches the default `stripeCustomers` collection or another run's.
const runId = process.env.KIT_IT_RUN_ID ?? 'local';
const customerCollection = `fixtureCustomers_${runId}`;
const store = createFirestoreCustomerStore(getFirestore(), { collection: customerCollection });
// The handler cancels subscriptions before it removes the mapping: a fake Stripe in this process has a customer with nothing to cancel, so no network
// call is made.
const nothing = { list: () => Promise.resolve([]), cancel: () => Promise.resolve() };
const onUserDeleted = createCustomerOnUserDeleted({
  store,
  stripe: {
    customers: { retrieve: () => Promise.resolve({ deleted: false }) },
    checkout: { sessions: { list: () => Promise.resolve([]), expire: () => Promise.resolve() } },
    subscriptionSchedules: nothing,
    subscriptions: nothing,
  },
});

exports.onUserDeleted = functions.auth.user().onDelete(async (user) => {
  await onUserDeleted({ data: { uid: user.uid } });
});

// The user-created trigger, with a fake Stripe in this process: customers.create answers a customer id made from the user id, so no network call is made.
const onUserCreated = createCustomerOnUserCreated({
  store,
  stripe: {
    customers: {
      create: async (params) => ({ id: `cus_fixture_${params.metadata.firebaseUid}` }),
    },
  },
});

exports.onUserCreated = functions.auth.user().onCreate(async (user) => {
  await onUserCreated({ data: { uid: user.uid } });
});

// The webhook function: the kit's own handler with the payment handlers, a fake Stripe source that answers a succeeded payment for the id it is asked about,
// and the real Firestore stores under collections that only this fixture uses, all named with the run id like the customer mapping above. The signing secret is derived the same way in test/integration/functions-wiring.test.ts.
const endpointSecret = `whsec_${createHash('sha256').update('kit-functions-fixture').digest('hex').slice(0, 32)}`;
const handleWebhook = createWebhookHandler({
  endpointSecret,
  store: createFirestoreEventStore(getFirestore(), { collection: `fixtureWebhookEvents_${runId}` }),
  handlers: createPaymentHandlers({
    erased: false, // the fixture erases nobody
    stripe: {
      paymentIntents: {
        retrieve: async (id) => ({
          id,
          status: 'succeeded',
          amount: 1900,
          currency: 'gbp',
          livemode: false,
          created: 1798790000,
          customer: null,
          metadata: { firebaseUid: 'user_functions_fixture' },
          last_payment_error: null,
        }),
      },
    },
    payments: createFirestorePaymentStore(getFirestore(), {
      collection: `fixtureWebhookPayments_${runId}`,
    }),
  }),
});

exports.stripeWebhook = functions.https.onRequest(async (req, res) => {
  const result = await handleWebhook({
    method: req.method,
    headers: req.headers,
    rawBody: req.rawBody,
  });
  res.status(result.status).json(result.body);
});
