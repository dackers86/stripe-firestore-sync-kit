// Feature: the queued endpoint and its worker.
import { getFirestore } from 'firebase-admin/firestore';
import { getFunctions } from 'firebase-admin/functions';
import { onRequest } from 'firebase-functions/v2/https';
import { onTaskDispatched } from 'firebase-functions/tasks';
import * as kit from '@dacks_developer/stripe-firestore-sync-kit/lib';
import { handlers } from './handlers.js';
import { log, secrets, stripeKey, webhookSecret } from './shared.js';

export const queuedWebhook = onRequest({ secrets }, async (req, res) => {
  const handle = kit.createQueuedWebhookHandler({
    endpointSecret: webhookSecret.value(),
    mode: kit.stripeKeyMode(stripeKey.value()),
    ledger: kit.createFirestoreEventLedger(getFirestore()),
    queue: {
      enqueue: async (job) => {
        await getFunctions().taskQueue('eventWorker').enqueue(job);
      },
    },
    log,
  });
  const answer = await handle({ method: req.method, headers: req.headers, rawBody: req.rawBody });
  res.status(answer.status).json(answer.body);
});

export const eventWorker = onTaskDispatched(
  { secrets, retryConfig: { maxAttempts: 3, minBackoffSeconds: 2 } },
  async (task) => {
    await kit.createEventWorker({
      ledger: kit.createFirestoreEventLedger(getFirestore()),
      handlers: handlers(),
      log,
    })(task.data);
  },
);
