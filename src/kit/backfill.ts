/**
 * One run of the optional scheduled backfill: the settings are read now, the events that Stripe still lists as undelivered go through the same
 * five handler groups as the webhook, and the run logs how many it listed, applied, found already recorded and failed. A wrong setting is
 * logged by name, never by value.
 */
import {
  createBackfill,
  createEventProcessor,
  createFirestoreErasedStore,
  createFirestoreEventStore,
  createStripeEventsApi,
  type EventsApi,
  type LogEntry,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';
import { readWebhookSettings } from './params.js';
import { KitSettingError, signingSecrets, type SettingName } from './settings.js';
import { webhookHandlers, type KitClients, type KitDatabase } from './wire.js';

export interface BackfillDeps {
  /** Called only once the settings are good. */
  readonly database: () => KitDatabase;
  readonly clients?: KitClients;
  /** The events client; tests give their own. */
  readonly events?: (apiKey: string) => EventsApi;
  readonly log: (
    entry:
      | LogEntry
      | { code: 'misconfigured'; setting: SettingName }
      | {
          code: 'backfill';
          listed: number;
          applied: number;
          duplicates: number;
          failed: number;
          stopped: string;
        },
  ) => void;
}

export async function runBackfill(deps: BackfillDeps): Promise<void> {
  let settings: ReturnType<typeof readWebhookSettings>;
  try {
    settings = readWebhookSettings();
  } catch (error) {
    if (!(error instanceof KitSettingError)) throw error;
    deps.log({ code: 'misconfigured', setting: error.setting });
    return;
  }
  const db = deps.database();
  const handlers = webhookHandlers(
    settings.apiKey,
    db,
    createFirestoreErasedStore(db, { key: settings.erasedMarkKey }),
    deps.clients,
  );
  const process = createEventProcessor({
    endpointSecret: signingSecrets(settings.webhookSecret),
    store: createFirestoreEventStore(db),
    ttlDays: settings.eventRetentionDays,
    handlers,
    log: deps.log,
  });
  const result = await createBackfill({
    events: (deps.events ?? createStripeEventsApi)(settings.apiKey),
    process,
    types: Object.keys(handlers),
  })();
  deps.log({
    code: 'backfill',
    listed: result.listed,
    applied: result.applied,
    duplicates: result.duplicates,
    failed: result.failed,
    stopped: result.stopped,
  });
}
