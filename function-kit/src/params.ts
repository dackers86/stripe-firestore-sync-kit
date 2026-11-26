/**
 * Every parameter and secret of the function kit, declared once. The names are permanent once released. Settings with several values are
 * text parameters, separated by spaces, so that an unset one reads as empty. Nothing is read while this module loads: call
 * `readSettings()` inside a request.
 */
import { defineInt, defineSecret, defineString } from 'firebase-functions/params';
import {
  KitSettingError,
  parseCallableSettings,
  parseSettings,
  type CallableSettings,
  type KitSettings,
  type SettingName,
} from './settings.js';

export const stripeApiKey = defineSecret('STRIPE_API_KEY');
export const stripeWebhookSecret = defineSecret('STRIPE_WEBHOOK_SECRET');
const subscriptionPriceIds = defineString('SUBSCRIPTION_PRICE_IDS', { default: '' });
const paymentPriceIds = defineString('PAYMENT_PRICE_IDS', { default: '' });
const checkoutSuccessUrls = defineString('CHECKOUT_SUCCESS_URLS', { default: '' });
const checkoutCancelUrls = defineString('CHECKOUT_CANCEL_URLS', { default: '' });
const portalReturnUrls = defineString('PORTAL_RETURN_URLS', { default: '' });
const portalConfigurationId = defineString('PORTAL_CONFIGURATION_ID', { default: '' });
const eventRetentionDays = defineInt('EVENT_RETENTION_DAYS', { default: 30 });
export const functionsRegion = defineString('FUNCTIONS_REGION', { default: 'us-central1' });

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
    FUNCTIONS_REGION: read('FUNCTIONS_REGION', functionsRegion),
  };
}

/** The checked settings of the webhook. Throws a `KitSettingError` that names the first setting that is missing or wrong, never its value. */
export function readSettings(): KitSettings {
  const STRIPE_API_KEY = read('STRIPE_API_KEY', stripeApiKey);
  const STRIPE_WEBHOOK_SECRET = read('STRIPE_WEBHOOK_SECRET', stripeWebhookSecret);
  return parseSettings({ ...callableValues(), STRIPE_API_KEY, STRIPE_WEBHOOK_SECRET });
}

/** The checked settings of a callable function: the signing secret is not read. */
export function readCallableSettings(): CallableSettings {
  return parseCallableSettings(callableValues());
}
