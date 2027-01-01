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
  type EventsApi,
  type LogEntry,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';
import { stripeKeyMode } from '../api-key.js';
import { nextState, planRun, readState, writeState } from './backfill-state.js';
import { readWebhookSettings } from './params.js';
import { KitSettingError, signingSecrets, type SettingName } from './settings.js';
import { webhookHandlers, type KitClients, type KitDatabase } from './wire.js';

/** The function may run 540 seconds; a run stops itself at 480, so its summary is logged before the platform ends it. */
const BACKFILL_TIME_BUDGET_MS = 480_000;

export interface BackfillDeps {
  /** Called only once the settings are good. */
  readonly database: () => KitDatabase;
  readonly clients?: KitClients;
  /** Makes the events client from the API key. */
  readonly events: (apiKey: string) => EventsApi;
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
        }
      | { code: 'backfill_gave_up' },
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
  const now = Date.now();
  const state = await readState(db);
  const mode = stripeKeyMode(settings.apiKey);
  const plan = planRun(state, now, mode);
  const result = await createBackfill({
    events: deps.events(settings.apiKey),
    process,
    types: Object.keys(handlers),
    timeBudgetMs: BACKFILL_TIME_BUDGET_MS,
    ...(plan.resumeAfter === undefined ? {} : { resumeAfter: plan.resumeAfter }),
  })();
  deps.log({
    code: 'backfill',
    listed: result.listed,
    applied: result.applied,
    duplicates: result.duplicates,
    failed: result.failed,
    stopped: result.stopped,
  });
  const after = nextState(state, plan, now, result, mode);
  if (after.gaveUp !== undefined) deps.log({ code: 'backfill_gave_up' });
  await writeState(db, after.state);
}
