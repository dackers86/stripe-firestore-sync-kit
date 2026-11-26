import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as kit from '../src/index.js';

const constructed = vi.hoisted((): unknown[] => []);

// A fake in place of the Stripe library: it records the key of each client and can make no request.
vi.mock('stripe', () => ({
  default: function FakeStripe(key: unknown) {
    constructed.push(key);
  },
}));

/** Key-shaped fakes built at run time, so no key-shaped literal sits in the repository. */
const fake = (kind: string, mode: string): string =>
  [kind, mode, 'A1b2C3d4E5f6G7h8I9j0K1l2'].join('_');

const factories = Object.entries(kit).filter(([name]) =>
  /^create\w*(StripeClient|StripeSubscriptionSource|StripeEventsApi)$/.test(name),
) as unknown as [string, (...args: unknown[]) => { readonly mode: string }][];

beforeEach(() => {
  constructed.length = 0;
});

describe('every exported part that takes a Stripe key', () => {
  it('is covered here: all the factories that build a Stripe client from a key', () => {
    expect(factories.map(([name]) => name).sort()).toEqual([
      'createCatalogueStripeClient',
      'createCustomerRecordsStripeClient',
      'createEntitlementsStripeClient',
      'createErasureStripeClient',
      'createFlagStripeClient',
      'createInvoiceStripeClient',
      'createPaymentSheetStripeClient',
      'createPaymentStripeClient',
      'createPortalStripeClient',
      'createSessionStripeClient',
      'createStripeClient',
      'createStripeEventsApi',
      'createStripeSubscriptionSource',
      'createSubscriptionSheetStripeClient',
    ]);
  });

  describe.each(factories)('%s', (_name, create) => {
    it.each([
      ['sk', 'test'],
      ['sk', 'live'],
      ['rk', 'test'],
      ['rk', 'live'],
    ])('accepts a %s_%s key and takes the mode from it', (kind, mode) => {
      const key = fake(kind, mode);
      const client = create(key);
      expect(client.mode).toBe(mode);
      expect(new Set(constructed)).toEqual(new Set([key]));
    });

    it('cannot be set to a mode against its key, by an argument or afterwards', () => {
      const client = create(fake('sk', 'test'), { mode: 'live', livemode: true });
      expect(client.mode).toBe('test');
      expect(Reflect.set(client, 'mode', 'live')).toBe(false);
      expect(client.mode).toBe('test');
    });

    it('refuses anything else before a Stripe client exists, without echoing it', () => {
      for (const bad of [fake('pk', 'live'), fake('pk', 'test'), `${fake('rk', 'live')} `, '', 7]) {
        let message = '';
        try {
          create(bad);
        } catch (error) {
          message = (error as Error).message;
        }
        expect(message, String(bad)).toContain('secret or restricted key');
        expect(message).not.toContain('A1b2C3d4');
      }
      expect(constructed).toEqual([]);
    });
  });
});
