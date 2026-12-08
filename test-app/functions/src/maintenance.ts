// Features: the backfill of missed events and the catalogue sync, as task functions that only trusted code can start.
import { getFirestore } from 'firebase-admin/firestore';
import { onTaskDispatched } from 'firebase-functions/tasks';
import * as kit from '@dacks_developer/stripe-firestore-sync-kit/lib';
import { handlers } from './handlers.js';
import { log, secrets, stripeKey, webhookSecret } from './shared.js';

export const backfill = onTaskDispatched({ secrets }, async () => {
  const registry = handlers();
  const run = kit.createBackfill({
    events: kit.createStripeEventsApi(stripeKey.value()),
    process: kit.createEventProcessor({
      endpointSecret: webhookSecret.value(),
      store: kit.createFirestoreEventStore(getFirestore()),
      handlers: registry,
      log,
    }),
    types: Object.keys(registry),
  });
  log(await run());
});

export const catalogueSync = onTaskDispatched({ secrets }, async () => {
  const db = getFirestore();
  log(
    await kit.syncCatalogue({
      stripe: kit.createCatalogueStripeClient(stripeKey.value()),
      catalogue: kit.createFirestoreCatalogueStore(db),
      display: kit.createFirestoreDisplayCatalogue(db),
    }),
  );
});
