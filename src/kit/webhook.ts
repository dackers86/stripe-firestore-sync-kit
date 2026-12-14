/**
 * One webhook request: the settings are read now and the library does the rest. A wrong setting answers a fixed error; only the log
 * names the setting, because anyone can call this address.
 */
import type {
  createWebhookFunction,
  LogEntry,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';
import { readWebhookSettings } from './params.js';
import { KitSettingError, type WebhookSettings, type SettingName } from './settings.js';
import { webhookFunction, type KitClients, type KitDatabase } from './wire.js';

export interface WebhookDeps {
  /** Called only once the settings are good. */
  readonly database: () => KitDatabase;
  readonly clients?: KitClients;
  readonly log: (entry: LogEntry | { code: 'misconfigured'; setting: SettingName }) => void;
}

type Wrapped = ReturnType<typeof createWebhookFunction>;

export async function answerWebhook(
  request: Parameters<Wrapped>[0],
  response: Parameters<Wrapped>[1],
  deps: WebhookDeps,
): Promise<void> {
  let settings: WebhookSettings;
  try {
    settings = readWebhookSettings();
  } catch (error) {
    if (!(error instanceof KitSettingError)) throw error;
    deps.log({ code: 'misconfigured', setting: error.setting });
    response.status(500).json({ error: 'misconfigured' });
    return;
  }
  await webhookFunction(settings, deps.database(), deps.clients, deps.log)(request, response);
}
