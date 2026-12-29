import { afterEach, describe, expect, it, vi } from 'vitest';

const NAMES = [
  'STRIPE_API_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'ERASED_MARK_KEY',
  'SUBSCRIPTION_PRICE_IDS',
  'PAYMENT_PRICE_IDS',
  'CHECKOUT_SUCCESS_URLS',
  'CHECKOUT_CANCEL_URLS',
  'PORTAL_RETURN_URLS',
  'PORTAL_CONFIGURATION_ID',
  'AUTOMATIC_TAX',
  'ALLOW_PROMOTION_CODES',
  'CONFIRM_PAYMENTS',
  'EVENT_RETENTION_DAYS',
  'ENFORCE_APP_CHECK',
  'CALLABLE_MAX_INSTANCES',
];

afterEach(() => {
  vi.doUnmock('firebase-functions/params');
  vi.resetModules();
  vi.unstubAllEnvs();
});

describe('function kit parameters', () => {
  it('declares exactly the designed names, kinds and defaults, and reads nothing while loading', async () => {
    const declared: [string, string, unknown][] = [];
    const read = vi.fn();
    const define = (kind: string) => (name: string, options?: { default?: unknown }) => {
      declared.push([name, kind, options?.default]);
      return { name, value: read };
    };
    vi.resetModules();
    vi.doMock('firebase-functions/params', () => ({
      defineSecret: define('secret'),
      defineString: define('text'),
      defineInt: define('whole number'),
    }));
    await import('../../src/kit/params.js');
    expect(declared).toEqual([
      ['STRIPE_API_KEY', 'secret', undefined],
      ['STRIPE_WEBHOOK_SECRET', 'secret', undefined],
      ['ERASED_MARK_KEY', 'secret', undefined],
      ['SUBSCRIPTION_PRICE_IDS', 'text', ''],
      ['PAYMENT_PRICE_IDS', 'text', ''],
      ['CHECKOUT_SUCCESS_URLS', 'text', ''],
      ['CHECKOUT_CANCEL_URLS', 'text', ''],
      ['PORTAL_RETURN_URLS', 'text', ''],
      ['PORTAL_CONFIGURATION_ID', 'text', ''],
      ['AUTOMATIC_TAX', 'text', 'off'],
      ['ALLOW_PROMOTION_CODES', 'text', 'off'],
      ['CONFIRM_PAYMENTS', 'text', 'off'],
      ['EVENT_RETENTION_DAYS', 'whole number', 30],
      ['ENFORCE_APP_CHECK', 'text', 'off'],
      ['CALLABLE_MAX_INSTANCES', 'whole number', 10],
    ]);
    expect(declared.map(([name]) => name)).toEqual(NAMES);
    expect(read).not.toHaveBeenCalled();
  });

  it('answers the fixed error, never a crash, when nothing is set', async () => {
    for (const name of NAMES) vi.stubEnv(name, undefined);
    const { readWebhookSettings, readCallableSettings } = await import('../../src/kit/params.js');
    const { KitSettingError } = await import('../../src/kit/settings.js');
    for (const read of [readWebhookSettings, readCallableSettings]) {
      expect(() => read()).toThrow(KitSettingError);
      expect(() => read()).toThrow('the setting STRIPE_API_KEY is missing or not valid');
    }
  });

  it('answers the fixed error that names a setting with several values when it is unset', async () => {
    for (const name of NAMES) vi.stubEnv(name, undefined);
    vi.stubEnv('STRIPE_API_KEY', ['sk', 'test', 'x'.repeat(24)].join('_'));
    const { readCallableSettings } = await import('../../src/kit/params.js');
    expect(() => readCallableSettings()).toThrow(
      'the setting SUBSCRIPTION_PRICE_IDS is missing or not valid',
    );
    vi.stubEnv('PAYMENT_PRICE_IDS', 'price_once');
    expect(() => readCallableSettings()).toThrow(
      'the setting CHECKOUT_SUCCESS_URLS is missing or not valid',
    );
  });

  it('names a parameter whose read throws', async () => {
    vi.resetModules();
    vi.doMock('firebase-functions/params', () => {
      const define = (name: string) => ({
        value: () => {
          if (name === 'CHECKOUT_CANCEL_URLS') throw new SyntaxError('Unexpected end of input');
          return '';
        },
      });
      return { defineSecret: define, defineString: define, defineInt: define };
    });
    const { readCallableSettings } = await import('../../src/kit/params.js');
    expect(() => readCallableSettings()).toThrow(
      'the setting CHECKOUT_CANCEL_URLS is missing or not valid',
    );
  });

  it('reads only its own four parameters for the webhook', async () => {
    const read: string[] = [];
    const values: Record<string, string | number> = {
      STRIPE_API_KEY: ['sk', 'test', 'x'.repeat(24)].join('_'),
      STRIPE_WEBHOOK_SECRET: ['whsec', 'y'.repeat(32)].join('_'),
      ERASED_MARK_KEY: 'made-up-erasure-key-for-tests',
      EVENT_RETENTION_DAYS: 30,
    };
    vi.resetModules();
    vi.doMock('firebase-functions/params', () => {
      const define = (name: string) => ({
        value: () => {
          read.push(name);
          return values[name];
        },
      });
      return { defineSecret: define, defineString: define, defineInt: define };
    });
    const { readWebhookSettings } = await import('../../src/kit/params.js');
    expect(readWebhookSettings().eventRetentionDays).toBe(30);
    expect(read.sort()).toEqual(Object.keys(values).sort());
  });
});
