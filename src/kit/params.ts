/**
 * Every parameter and secret of the function kit, declared once. The names are permanent once released. Settings with several values are
 * text parameters, separated by spaces, so that an unset one reads as empty. Nothing is read while this module loads: call
 * `readSettings()` inside a request.
 */
import { defineInt, defineSecret, defineString } from 'firebase-functions/params';
import {
  appCheckEnforced,
  checkInstanceCap,
  KitSettingError,
  parseCallableSettings,
  parseCheckoutOptions,
  parseConfirmSettings,
  parseWebhookSettings,
  type CallableSettings,
  type CheckoutOptions,
  type ConfirmSettings,
  type WebhookSettings,
  type SettingName,
} from './settings.js';

export const stripeApiKey = defineSecret('STRIPE_API_KEY');
export const stripeWebhookSecret = defineSecret('STRIPE_WEBHOOK_SECRET');
export const erasedMarkKey = defineSecret('ERASED_MARK_KEY');
const subscriptionPriceIds = defineString('SUBSCRIPTION_PRICE_IDS', { default: '' });
const paymentPriceIds = defineString('PAYMENT_PRICE_IDS', { default: '' });
const checkoutSuccessUrls = defineString('CHECKOUT_SUCCESS_URLS', { default: '' });
const checkoutCancelUrls = defineString('CHECKOUT_CANCEL_URLS', { default: '' });
const portalReturnUrls = defineString('PORTAL_RETURN_URLS', { default: '' });
const portalConfigurationId = defineString('PORTAL_CONFIGURATION_ID', { default: '' });
const automaticTaxSwitch = defineString('AUTOMATIC_TAX', {
  default: 'off',
  description: 'Ask Stripe to calculate tax for each checkout session of the kit: on or off.',
  input: { select: { options: [{ value: 'off' }, { value: 'on' }] } },
});
const promotionCodesSwitch = defineString('ALLOW_PROMOTION_CODES', {
  default: 'off',
  description:
    'Let the buyer enter a promotion code in each checkout session of the kit: on or off.',
  input: { select: { options: [{ value: 'off' }, { value: 'on' }] } },
});
const confirmPaymentsSwitch = defineString('CONFIRM_PAYMENTS', {
  default: 'off',
  description:
    'Let the confirm function also confirm a one-off payment session: on or off. It only matters when the confirm function is deployed.',
  input: { select: { options: [{ value: 'off' }, { value: 'on' }] } },
});
const eventRetentionDays = defineInt('EVENT_RETENTION_DAYS', { default: 30 });
const enforceAppCheck = defineString('ENFORCE_APP_CHECK', {
  default: 'off',
  description:
    'Require a Firebase App Check token on the callable functions. Turn on before going live.',
  input: { select: { options: [{ value: 'off' }, { value: 'on' }] } },
});
export const callableMaxInstances = defineInt('CALLABLE_MAX_INSTANCES', {
  default: 10,
  description: 'The most instances that each callable function runs, from 1 to 999.',
  input: { text: { validationRegex: '^[1-9][0-9]{0,2}$' } },
});

function read<Value>(setting: SettingName, parameter: { value(): Value }): Value {
  try {
    return parameter.value();
  } catch {
    throw new KitSettingError(setting);
  }
}

function callableValues() {
  return {
    STRIPE_API_KEY: read('STRIPE_API_KEY', stripeApiKey),
    SUBSCRIPTION_PRICE_IDS: read('SUBSCRIPTION_PRICE_IDS', subscriptionPriceIds),
    PAYMENT_PRICE_IDS: read('PAYMENT_PRICE_IDS', paymentPriceIds),
    CHECKOUT_SUCCESS_URLS: read('CHECKOUT_SUCCESS_URLS', checkoutSuccessUrls),
    CHECKOUT_CANCEL_URLS: read('CHECKOUT_CANCEL_URLS', checkoutCancelUrls),
    PORTAL_RETURN_URLS: read('PORTAL_RETURN_URLS', portalReturnUrls),
    PORTAL_CONFIGURATION_ID: read('PORTAL_CONFIGURATION_ID', portalConfigurationId),
    EVENT_RETENTION_DAYS: read('EVENT_RETENTION_DAYS', eventRetentionDays),
  };
}

/**
 * The checked settings of the webhook, which reads only what it uses: the callable settings are not read. Throws a `KitSettingError`
 * that names the first setting that is missing or wrong, never its value.
 */
export function readWebhookSettings(): WebhookSettings {
  return parseWebhookSettings({
    STRIPE_API_KEY: read('STRIPE_API_KEY', stripeApiKey),
    STRIPE_WEBHOOK_SECRET: read('STRIPE_WEBHOOK_SECRET', stripeWebhookSecret),
    ERASED_MARK_KEY: read('ERASED_MARK_KEY', erasedMarkKey),
    EVENT_RETENTION_DAYS: read('EVENT_RETENTION_DAYS', eventRetentionDays),
  });
}

/** The checked settings of the optional confirm function: the API key, the erasure key and the payments switch, not the signing secret or any price or page. */
export function readConfirmSettings(): ConfirmSettings {
  return parseConfirmSettings({
    STRIPE_API_KEY: read('STRIPE_API_KEY', stripeApiKey),
    ERASED_MARK_KEY: read('ERASED_MARK_KEY', erasedMarkKey),
    CONFIRM_PAYMENTS: read('CONFIRM_PAYMENTS', confirmPaymentsSwitch),
  });
}

/** The checked settings of a callable function: the signing secret is not read. */
export function readCallableSettings(): CallableSettings {
  return parseCallableSettings(callableValues());
}

/** The checkout switches: read by the checkout function only. */
export function readCheckoutOptions(): CheckoutOptions {
  return parseCheckoutOptions({
    AUTOMATIC_TAX: read('AUTOMATIC_TAX', automaticTaxSwitch),
    ALLOW_PROMOTION_CODES: read('ALLOW_PROMOTION_CODES', promotionCodesSwitch),
  });
}

/** Whether the callable functions ask for App Check now. */
export function readAppCheckEnforced(): boolean {
  return appCheckEnforced(read('ENFORCE_APP_CHECK', enforceAppCheck));
}

/** Throws unless the cap on instances is unset or valid. The deployment takes the value itself; this reads it as it is written. */
export function readInstanceCap(): void {
  checkInstanceCap(process.env[callableMaxInstances.name]);
}
