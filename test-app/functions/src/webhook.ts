// Feature: the webhook handler. Event types without a handler are skipped.
import { getFirestore } from 'firebase-admin/firestore';
import { onRequest } from 'firebase-functions/v2/https';
import {
  createFirestoreEventStore,
  createWebhookFunction,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';
import { handlers } from './handlers.js';
import { log, secrets, webhookSecret } from './shared.js';

export const stripeWebhook = onRequest({ secrets }, (req, res) =>
  createWebhookFunction({
    endpointSecret: () => webhookSecret.value(),
    store: createFirestoreEventStore(getFirestore()),
    handlers: handlers(),
    log,
  })(req, res),
);
