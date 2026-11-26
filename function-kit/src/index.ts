// The entry of the function kit: the functions an installed kit deploys. Nothing is read and no app is started while it loads.
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { info } from 'firebase-functions/logger';
import { onRequest } from 'firebase-functions/v2/https';
import { functionsRegion, stripeApiKey, stripeWebhookSecret } from './params.js';
import { answerWebhook } from './webhook.js';

function database() {
  if (getApps().length === 0) initializeApp();
  return getFirestore();
}

export const stripeWebhook = onRequest(
  { region: functionsRegion, secrets: [stripeApiKey, stripeWebhookSecret] },
  (request, response) =>
    answerWebhook(request, response, {
      database,
      log: (entry) => {
        info(entry);
      },
    }),
);
