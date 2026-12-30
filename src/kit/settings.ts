/**
 * The settings of the function kit, checked together before a function does anything. The rules for keys, prices, return pages and the
 * signing secret are the library's own: each value is handed to the library function that takes it. A refusal names the setting and
 * never carries its value, nor the library's error.
 */
import {
  assertStripeApiKey,
  createFirestoreErasedStore,
  defineCheckoutConfig,
  definePortalConfig,
  defineWebhookConfig,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';

/** The values as the parameters give them. */
export interface RawSettings {
  readonly STRIPE_API_KEY: string;
  readonly STRIPE_WEBHOOK_SECRET: string;
  readonly ERASED_MARK_KEY: string;
  readonly SUBSCRIPTION_PRICE_IDS: string;
  readonly PAYMENT_PRICE_IDS: string;
  readonly CHECKOUT_SUCCESS_URLS: string;
  readonly CHECKOUT_CANCEL_URLS: string;
  readonly PORTAL_RETURN_URLS: string;
  readonly PORTAL_CONFIGURATION_ID: string;
  readonly AUTOMATIC_TAX: string;
  readonly ALLOW_PROMOTION_CODES: string;
  readonly CONFIRM_PAYMENTS: string;
  readonly EVENT_RETENTION_DAYS: number;
}

/** The last two decide who a callable function lets in and how far it scales; the webhook reads neither. */
export type SettingName = keyof RawSettings | 'ENFORCE_APP_CHECK' | 'CALLABLE_MAX_INSTANCES';

/** What the callable functions use. They bind neither the signing secret nor the erasure key, so neither is read nor checked for them. */
export interface CallableSettings {
  readonly apiKey: string;
  readonly prices: Readonly<Record<string, 'payment' | 'subscription'>>;
  readonly successUrls: readonly string[];
  readonly cancelUrls: readonly string[];
  readonly returnUrls: readonly string[];
  readonly portalConfiguration?: string;
  readonly eventRetentionDays: number;
}

/** What the webhook uses. It opens no checkout or portal session, so no price, page or portal setting is read or checked for it. */
export interface WebhookSettings {
  readonly apiKey: string;
  readonly webhookSecret: string;
  /** The secret that names the marks of erased users; the app's erasure must use the same one. */
  readonly erasedMarkKey: string;
  readonly eventRetentionDays: number;
}

export class KitSettingError extends Error {
  override readonly name = 'KitSettingError';
  constructor(readonly setting: SettingName) {
    super(`the setting ${setting} is missing or not valid`);
  }
}

const PAGE = 'https://kit.invalid/';
// Only the shape of a signing secret, for the library check of the retention days. It verifies nothing.
const STAND_IN_SECRET = ['whsec', '0'.repeat(32)].join('_');

// Stand-ins with the shape the library's checks ask for. No check calls them.
const unused = (): never => {
  throw new Error('a settings check made a call');
};
const stripe = {
  customers: { create: unused, retrieve: unused },
  checkout: { sessions: { create: unused, list: unused, expire: unused, update: unused } },
  subscriptions: { list: unused },
  billingPortal: { sessions: { create: unused } },
};
const store = { get: unused, putIfAbsent: unused, runOnce: unused };
const database = { collection: unused, runTransaction: unused };

function check(setting: SettingName, run: () => unknown): void {
  try {
    run();
  } catch {
    throw new KitSettingError(setting); // the cause is dropped on purpose: it may quote the value
  }
}

function text(raw: Partial<RawSettings>, setting: keyof RawSettings): string {
  const value: unknown = raw[setting];
  if (typeof value !== 'string') throw new KitSettingError(setting);
  return value;
}

const words = (value: string): string[] => value.split(/\s+/).filter((word) => word !== '');

function checkoutAccepts(prices: CallableSettings['prices'], successUrls: readonly string[]): void {
  defineCheckoutConfig({ stripe, store, prices, successUrls, cancelUrls: [PAGE] });
}

function priceIds(raw: Partial<RawSettings>, setting: keyof RawSettings): string[] {
  const ids = words(text(raw, setting));
  for (const id of ids)
    check(setting, () => {
      checkoutAccepts({ [id]: 'payment' }, [PAGE]);
    });
  return ids;
}

function pages(raw: Partial<RawSettings>, setting: keyof RawSettings): string[] {
  const urls = words(text(raw, setting));
  check(setting, () => definePortalConfig({ stripe, store, returnUrls: urls }));
  return urls;
}

type CallableRaw = Omit<
  RawSettings,
  | 'STRIPE_WEBHOOK_SECRET'
  | 'ERASED_MARK_KEY'
  | 'AUTOMATIC_TAX'
  | 'ALLOW_PROMOTION_CODES'
  | 'CONFIRM_PAYMENTS'
>;

function apiKeyOf(raw: Partial<RawSettings>): string {
  const apiKey = text(raw, 'STRIPE_API_KEY');
  check('STRIPE_API_KEY', () => {
    assertStripeApiKey(apiKey);
  });
  return apiKey;
}

function retentionDaysOf(raw: Partial<RawSettings>): number {
  const days: unknown = raw.EVENT_RETENTION_DAYS;
  if (typeof days !== 'number') throw new KitSettingError('EVENT_RETENTION_DAYS');
  check('EVENT_RETENTION_DAYS', () =>
    defineWebhookConfig({ endpointSecret: STAND_IN_SECRET, store, ttlDays: days }),
  );
  return days;
}

type WebhookRaw = Pick<
  RawSettings,
  'STRIPE_API_KEY' | 'STRIPE_WEBHOOK_SECRET' | 'ERASED_MARK_KEY' | 'EVENT_RETENTION_DAYS'
>;

/** The signing secrets in the value of `STRIPE_WEBHOOK_SECRET`: one, or several separated by spaces or commas while one endpoint replaces another. */
export function signingSecrets(value: string): string[] {
  return value.split(/[\s,]+/).filter((secret) => secret !== '');
}

/** What the optional confirm function uses: the API key, the key that names the marks of erased users, and the one switch for one-off payments. */
export interface ConfirmSettings {
  readonly apiKey: string;
  readonly erasedMarkKey: string;
  /** Whether a one-off payment session is confirmed too; off unless `CONFIRM_PAYMENTS` is `on`. */
  readonly payments: boolean;
}

export function parseConfirmSettings(
  raw: Pick<RawSettings, 'STRIPE_API_KEY' | 'ERASED_MARK_KEY' | 'CONFIRM_PAYMENTS'>,
): ConfirmSettings {
  const apiKey = apiKeyOf(raw);
  const erasedMarkKey = text(raw, 'ERASED_MARK_KEY');
  check('ERASED_MARK_KEY', () => createFirestoreErasedStore(database, { key: erasedMarkKey }));
  return { apiKey, erasedMarkKey, payments: switchOn(raw, 'CONFIRM_PAYMENTS') };
}

/** Whether `ENABLE_CONFIRM_CHECKOUT` asks for the confirm function: only the value `on`, whatever its case or spaces. Anything else leaves it out. */
export function confirmCheckoutEnabled(value: string | undefined): boolean {
  return value?.trim().toLowerCase() === 'on';
}

/** Whether `ENABLE_SCHEDULED_BACKFILL` asks for the scheduled backfill: only the value `on`, whatever its case or spaces. Anything else leaves it out. */
export function backfillEnabled(value: string | undefined): boolean {
  return value?.trim().toLowerCase() === 'on';
}

export function parseWebhookSettings(raw: WebhookRaw): WebhookSettings {
  const apiKey = apiKeyOf(raw);
  const webhookSecret = text(raw, 'STRIPE_WEBHOOK_SECRET');
  check('STRIPE_WEBHOOK_SECRET', () =>
    defineWebhookConfig({ endpointSecret: signingSecrets(webhookSecret), store }),
  );
  const eventRetentionDays = retentionDaysOf(raw);
  const erasedMarkKey = text(raw, 'ERASED_MARK_KEY');
  check('ERASED_MARK_KEY', () => createFirestoreErasedStore(database, { key: erasedMarkKey }));
  return { apiKey, webhookSecret, erasedMarkKey, eventRetentionDays };
}

/** The two switches of checkout: each is on or off. The portal and the webhook do not read them. */
export interface CheckoutOptions {
  readonly automaticTax: boolean;
  readonly allowPromotionCodes: boolean;
}

function switchOn(
  raw: Partial<RawSettings>,
  setting: 'AUTOMATIC_TAX' | 'ALLOW_PROMOTION_CODES' | 'CONFIRM_PAYMENTS',
): boolean {
  const value = text(raw, setting);
  if (value !== 'on' && value !== 'off' && value !== '') throw new KitSettingError(setting);
  return value === 'on';
}

/** Checks the two checkout switches; an unset one reads as off, and any value other than on or off is refused. */
export function parseCheckoutOptions(
  raw: Pick<RawSettings, 'AUTOMATIC_TAX' | 'ALLOW_PROMOTION_CODES'>,
): CheckoutOptions {
  return {
    automaticTax: switchOn(raw, 'AUTOMATIC_TAX'),
    allowPromotionCodes: switchOn(raw, 'ALLOW_PROMOTION_CODES'),
  };
}

const INSTANCES = /^[1-9][0-9]{0,2}$/;

/** -> whether App Check is enforced. Only "on" turns it on and only "off" or nothing leaves it off; anything else is refused. */
export function appCheckEnforced(value: string): boolean {
  if (value !== 'on' && value !== 'off' && value !== '')
    throw new KitSettingError('ENFORCE_APP_CHECK');
  return value === 'on';
}

/**
 * The cap on the instances of the webhook function, from the environment variable `WEBHOOK_MAX_INSTANCES` that the deploy reads from the
 * instance's `.env` file. A whole number from 1 to 999 sets it. Unset, empty or anything else leaves it out, so the platform's own limit applies
 * as before: a wrong value never changes the function and never stops a deploy.
 */
export function webhookInstanceCap(value: string | undefined): number | undefined {
  const text = value?.trim();
  return text !== undefined && INSTANCES.test(text) ? Number(text) : undefined;
}

/** The names of the settings read when the deploy loads the entry, whose value is set and is not one the kit knows. */
export type UnknownSwitch =
  'ENABLE_CONFIRM_CHECKOUT' | 'ENABLE_SCHEDULED_BACKFILL' | 'WEBHOOK_MAX_INSTANCES';

/**
 * The settings of the deploy step (the two switches and the webhook cap) that are set to a value the kit does not know: a switch is `on` or
 * `off`, a cap a whole number from 1 to 999, and empty or unset is fine. Those settings read a wrong value as off or unset and never stop a
 * deploy, so this only names them, so that the entry can warn. The value is never returned.
 */
export function unknownSwitchValues(
  env: Readonly<Record<string, string | undefined>>,
): UnknownSwitch[] {
  const named: UnknownSwitch[] = [];
  for (const name of ['ENABLE_CONFIRM_CHECKOUT', 'ENABLE_SCHEDULED_BACKFILL'] as const) {
    const value = env[name]?.trim().toLowerCase();
    if (value !== undefined && value !== '' && value !== 'on' && value !== 'off') named.push(name);
  }
  const cap = env['WEBHOOK_MAX_INSTANCES']?.trim();
  if (cap !== undefined && cap !== '' && !INSTANCES.test(cap)) named.push('WEBHOOK_MAX_INSTANCES');
  return named;
}

/** Refuses a cap on instances that is set and is not a whole number from 1 to 999. */
export function checkInstanceCap(value: string | undefined): void {
  if (value !== undefined && !INSTANCES.test(value))
    throw new KitSettingError('CALLABLE_MAX_INSTANCES');
}

export function parseCallableSettings(raw: CallableRaw): CallableSettings {
  const apiKey = apiKeyOf(raw);
  const prices: Record<string, 'payment' | 'subscription'> = {};
  for (const id of priceIds(raw, 'SUBSCRIPTION_PRICE_IDS')) prices[id] = 'subscription';
  for (const id of priceIds(raw, 'PAYMENT_PRICE_IDS')) {
    if (prices[id] === 'subscription') throw new KitSettingError('PAYMENT_PRICE_IDS');
    prices[id] = 'payment';
  }
  if (Object.keys(prices).length === 0) throw new KitSettingError('SUBSCRIPTION_PRICE_IDS');

  const successUrls = pages(raw, 'CHECKOUT_SUCCESS_URLS');
  const cancelUrls = pages(raw, 'CHECKOUT_CANCEL_URLS');
  const returnUrls = pages(raw, 'PORTAL_RETURN_URLS');

  const portalConfiguration = text(raw, 'PORTAL_CONFIGURATION_ID').trim();
  if (portalConfiguration !== '') {
    check('PORTAL_CONFIGURATION_ID', () =>
      definePortalConfig({ stripe, store, returnUrls, configuration: portalConfiguration }),
    );
  }

  const eventRetentionDays = retentionDaysOf(raw);

  return {
    apiKey,
    prices,
    successUrls,
    cancelUrls,
    returnUrls,
    ...(portalConfiguration === '' ? {} : { portalConfiguration }),
    eventRetentionDays,
  };
}
