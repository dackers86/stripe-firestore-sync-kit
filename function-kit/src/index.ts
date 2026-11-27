// The entry of the function kit: the functions an installed kit deploys. Nothing is read and no app is started while it loads.
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { info } from 'firebase-functions/logger';
import { onCall, onRequest } from 'firebase-functions/v2/https';
import { createPortalStripeClient, createStripeClient } from 'stripe-firestore-sync-kit';
import { answerCheckout } from './checkout.js';
import { answerPortal } from './portal.js';
import {
  callableMaxInstances,
  erasedMarkKey,
  functionsRegion,
  stripeApiKey,
  stripeWebhookSecret,
} from './params.js';
import { answerWebhook } from './webhook.js';

function database() {
  if (getApps().length === 0) initializeApp();
  return getFirestore();
}

export const stripeWebhook = onRequest(
  { region: functionsRegion, secrets: [stripeApiKey, stripeWebhookSecret, erasedMarkKey] },
  (request, response) =>
    answerWebhook(request, response, {
      database,
      log: (entry) => {
        info(entry);
      },
    }),
);

export const createCheckoutSession = onCall(
  { region: functionsRegion, secrets: [stripeApiKey], maxInstances: callableMaxInstances },
  (request) =>
    answerCheckout(request, {
      database,
      checkout: createStripeClient,
      log: (entry) => {
        info(entry);
      },
    }),
);

export const createPortalSession = onCall(
  { region: functionsRegion, secrets: [stripeApiKey], maxInstances: callableMaxInstances },
  (request) =>
    answerPortal(request, {
      database,
      portal: createPortalStripeClient,
      log: (entry) => {
        info(entry);
      },
    }),
);
