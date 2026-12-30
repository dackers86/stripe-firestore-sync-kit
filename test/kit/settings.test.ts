import { describe, expect, it } from 'vitest';
import {
  KitSettingError,
  parseCallableSettings,
  parseCheckoutOptions,
  parseConfirmSettings,
  parseWebhookSettings,
  unknownSwitchValues,
  type RawSettings,
} from '../../src/kit/settings.js';

// Made-up key-shaped strings, built at run time: no key is written in the repository.
const key = ['sk', 'test', 'x'.repeat(24)].join('_');
const signing = ['whsec', 'y'.repeat(32)].join('_');
const MARK = 'MARKER9f2c';

const good: RawSettings = {
  STRIPE_API_KEY: key,
  STRIPE_WEBHOOK_SECRET: signing,
  ERASED_MARK_KEY: 'made-up-erasure-key-for-tests',
  SUBSCRIPTION_PRICE_IDS: 'price_monthly price_yearly',
  PAYMENT_PRICE_IDS: 'price_once',
  CHECKOUT_SUCCESS_URLS: 'https://app.example/done http://localhost:3000/done',
  CHECKOUT_CANCEL_URLS: 'https://app.example/cancel',
  PORTAL_RETURN_URLS: 'https://app.example/account',
  PORTAL_CONFIGURATION_ID: '',
  AUTOMATIC_TAX: 'off',
  ALLOW_PROMOTION_CODES: 'off',
  CONFIRM_PAYMENTS: 'off',
  EVENT_RETENTION_DAYS: 30,
};

type Parse = (raw: RawSettings) => unknown;

function refused(
  change: Partial<Record<keyof RawSettings, unknown>>,
  parse: Parse = parseCallableSettings,
): KitSettingError {
  try {
    parse({ ...good, ...change } as RawSettings);
  } catch (error) {
    expect(error).toBeInstanceOf(KitSettingError);
    return error as KitSettingError;
  }
  throw new Error('the settings were accepted');
}

function expectRefusal(error: KitSettingError, name: keyof RawSettings): void {
  expect(error.setting).toBe(name);
  expect(error.message).toBe(`the setting ${name} is missing or not valid`);
  expect(JSON.stringify(error) + String(error.stack)).not.toContain(MARK);
  expect(error.cause).toBeUndefined();
}

describe('function kit settings', () => {
  it('turns good settings into what the webhook takes, and nothing else', () => {
    expect(parseWebhookSettings(good)).toEqual({
      apiKey: key,
      webhookSecret: signing,
      erasedMarkKey: 'made-up-erasure-key-for-tests',
      eventRetentionDays: 30,
    });
  });

  it('turns good settings into what the callable functions take', () => {
    expect(parseCallableSettings(good)).toEqual({
      apiKey: key,
      prices: {
        price_monthly: 'subscription',
        price_yearly: 'subscription',
        price_once: 'payment',
      },
      successUrls: ['https://app.example/done', 'http://localhost:3000/done'],
      cancelUrls: ['https://app.example/cancel'],
      returnUrls: ['https://app.example/account'],
      eventRetentionDays: 30,
    });
  });

  it('keeps a portal configuration id when one is given', () => {
    expect(parseCallableSettings({ ...good, PORTAL_CONFIGURATION_ID: 'bpc_abc123' })).toMatchObject(
      {
        portalConfiguration: 'bpc_abc123',
      },
    );
  });

  it('accepts values separated by any white space and needs only one of the price settings', () => {
    const parsed = parseCallableSettings({
      ...good,
      SUBSCRIPTION_PRICE_IDS: '  \n price_a\t price_a ',
      PAYMENT_PRICE_IDS: '',
    });
    expect(parsed.prices).toEqual({ price_a: 'subscription' });
    expect(
      parseCallableSettings({ ...good, SUBSCRIPTION_PRICE_IDS: '', PAYMENT_PRICE_IDS: 'price_b' })
        .prices,
    ).toEqual({ price_b: 'payment' });
  });

  const several = ['CHECKOUT_SUCCESS_URLS', 'CHECKOUT_CANCEL_URLS', 'PORTAL_RETURN_URLS'] as const;

  it.each(several)('refuses %s left unset, empty or blank with the fixed error', (name) => {
    for (const value of [undefined, '', '   ', null, 7, ['https://app.example/x']]) {
      const error = refused({ [name]: value });
      expect(error.setting).toBe(name);
      expect(error.message).toBe(`the setting ${name} is missing or not valid`);
    }
  });

  it('refuses both price settings left unset or empty', () => {
    for (const value of [undefined, '', '  ']) {
      const error = refused({ SUBSCRIPTION_PRICE_IDS: value, PAYMENT_PRICE_IDS: value });
      expect(error.setting).toBe('SUBSCRIPTION_PRICE_IDS');
    }
  });

  it.each([
    ['STRIPE_API_KEY', ''],
    ['STRIPE_API_KEY', undefined],
    ['STRIPE_API_KEY', ['pk', 'test', 'z'.repeat(24)].join('_')],
    ['STRIPE_API_KEY', MARK],
    ['SUBSCRIPTION_PRICE_IDS', `price_ok ${MARK}`],
    ['SUBSCRIPTION_PRICE_IDS', 'price_a,price_b'],
    ['PAYMENT_PRICE_IDS', 7],
    ['CHECKOUT_SUCCESS_URLS', `http://${MARK}.example/x`],
    ['CHECKOUT_CANCEL_URLS', `https://app.example/x#${MARK}`],
    ['PORTAL_RETURN_URLS', `https://user:${MARK}@app.example/x`],
    ['PORTAL_RETURN_URLS', 'https://app.example/x not-a-url'],
    ['PORTAL_CONFIGURATION_ID', MARK],
    ['EVENT_RETENTION_DAYS', 0],
    ['EVENT_RETENTION_DAYS', 366],
    ['EVENT_RETENTION_DAYS', 1.5],
    ['EVENT_RETENTION_DAYS', Number.NaN],
    ['EVENT_RETENTION_DAYS', undefined],
  ] as const)('refuses a wrong %s and never repeats its value', (name, value) => {
    expectRefusal(refused({ [name]: value }), name);
  });

  it('accepts several signing secrets in the webhook secret, and refuses a list with a wrong one', () => {
    const second = ['whsec', 'z'.repeat(32)].join('_');
    expect(() =>
      parseWebhookSettings({ ...good, STRIPE_WEBHOOK_SECRET: `${signing} ${second}` }),
    ).not.toThrow();
    expectRefusal(
      refused({ STRIPE_WEBHOOK_SECRET: `${signing} ${MARK}` }, parseWebhookSettings),
      'STRIPE_WEBHOOK_SECRET',
    );
  });

  it.each([
    ['STRIPE_API_KEY', MARK],
    ['STRIPE_WEBHOOK_SECRET', ''],
    ['STRIPE_WEBHOOK_SECRET', MARK],
    ['ERASED_MARK_KEY', ''],
    ['ERASED_MARK_KEY', MARK],
    ['ERASED_MARK_KEY', undefined],
    ['EVENT_RETENTION_DAYS', 0],
    ['EVENT_RETENTION_DAYS', 366],
    ['EVENT_RETENTION_DAYS', undefined],
  ] as const)('refuses a wrong %s for the webhook the same way', (name, value) => {
    expectRefusal(refused({ [name]: value }, parseWebhookSettings), name);
  });

  it('refuses a price id that is in both price settings', () => {
    expect(refused({ PAYMENT_PRICE_IDS: 'price_monthly' }).setting).toBe('PAYMENT_PRICE_IDS');
  });
});

describe('function kit payment confirmation switch', () => {
  const raw = { STRIPE_API_KEY: key, ERASED_MARK_KEY: 'made-up-erasure-key-for-tests' };
  it('reads on, off and an empty value, which is off', () => {
    expect(parseConfirmSettings({ ...raw, CONFIRM_PAYMENTS: 'on' }).payments).toBe(true);
    expect(parseConfirmSettings({ ...raw, CONFIRM_PAYMENTS: 'off' }).payments).toBe(false);
    expect(parseConfirmSettings({ ...raw, CONFIRM_PAYMENTS: '' }).payments).toBe(false);
  });

  it.each(['yes', 'ON', 'true', ' on', '1'])('refuses %j and names the setting', (value) => {
    expect(() => parseConfirmSettings({ ...raw, CONFIRM_PAYMENTS: value })).toThrow(
      'the setting CONFIRM_PAYMENTS is missing or not valid',
    );
  });
});

describe('function kit checkout switches', () => {
  it('reads on and off, and an empty value as off', () => {
    expect(parseCheckoutOptions({ AUTOMATIC_TAX: 'on', ALLOW_PROMOTION_CODES: 'on' })).toEqual({
      automaticTax: true,
      allowPromotionCodes: true,
    });
    expect(parseCheckoutOptions({ AUTOMATIC_TAX: 'off', ALLOW_PROMOTION_CODES: '' })).toEqual({
      automaticTax: false,
      allowPromotionCodes: false,
    });
  });

  it.each(['yes', 'ON', 'true', ' on', '1', 'enabled'])('refuses %j for automatic tax', (value) => {
    expectRefusal(refusedCheckout({ AUTOMATIC_TAX: value }), 'AUTOMATIC_TAX');
  });

  it.each(['yes', 'Off', 'false', '0'])('refuses %j for promotion codes', (value) => {
    expectRefusal(refusedCheckout({ ALLOW_PROMOTION_CODES: value }), 'ALLOW_PROMOTION_CODES');
  });

  it('refuses a value that is not text, and names the setting', () => {
    expectRefusal(refusedCheckout({ AUTOMATIC_TAX: undefined }), 'AUTOMATIC_TAX');
  });
});

function refusedCheckout(change: Record<string, unknown>): KitSettingError {
  try {
    parseCheckoutOptions(
      Object.assign({ AUTOMATIC_TAX: 'off', ALLOW_PROMOTION_CODES: 'off' }, change),
    );
  } catch (error) {
    return error as KitSettingError;
  }
  throw new Error('the switch was accepted');
}

describe('unknownSwitchValues', () => {
  it('names nothing when the switches are unset, empty, on, off or a valid cap', () => {
    expect(unknownSwitchValues({})).toEqual([]);
    expect(
      unknownSwitchValues({
        ENABLE_CONFIRM_CHECKOUT: ' On ',
        ENABLE_SCHEDULED_BACKFILL: 'off',
        WEBHOOK_MAX_INSTANCES: '12',
      }),
    ).toEqual([]);
    expect(
      unknownSwitchValues({ ENABLE_SCHEDULED_BACKFILL: '', WEBHOOK_MAX_INSTANCES: '  ' }),
    ).toEqual([]);
  });

  it('names a switch with a value the kit does not know, never the value', () => {
    const named = unknownSwitchValues({
      ENABLE_CONFIRM_CHECKOUT: 'yes',
      ENABLE_SCHEDULED_BACKFILL: 'true',
      WEBHOOK_MAX_INSTANCES: 'abc',
    });
    expect(named).toEqual([
      'ENABLE_CONFIRM_CHECKOUT',
      'ENABLE_SCHEDULED_BACKFILL',
      'WEBHOOK_MAX_INSTANCES',
    ]);
    expect(unknownSwitchValues({ WEBHOOK_MAX_INSTANCES: '0' })).toEqual(['WEBHOOK_MAX_INSTANCES']);
    expect(unknownSwitchValues({ WEBHOOK_MAX_INSTANCES: '1000' })).toEqual([
      'WEBHOOK_MAX_INSTANCES',
    ]);
  });
});
