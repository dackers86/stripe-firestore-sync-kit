import { describe, expect, it } from 'vitest';
import * as kit from '../src/index.js';
import type { EventHandler, WebhookEvent } from '../src/webhook/handler.js';
import { isModeObject, modeRefusal } from '../src/mode.js';

type Mode = 'live' | 'test';
const MODES: Mode[] = ['test', 'live'];
/** Every value an object's `livemode` may arrive with, including missing and malformed ones. */
const VALUES: unknown[] = [false, true, undefined, null, 'false', 'true', 0, 1, {}];
const matches = (mode: Mode, value: unknown): boolean => value === (mode === 'live');

describe('the shared mode check', () => {
  for (const mode of MODES) {
    for (const value of VALUES) {
      const wanted = matches(mode, value)
        ? undefined
        : mode === 'test' && value === true
          ? 'live_object'
          : 'mode_mismatch';
      it(`${mode} key, livemode ${value === undefined ? 'missing' : JSON.stringify(value)}: ${wanted ?? 'accepted'}`, () => {
        expect(isModeObject(value, mode)).toBe(wanted === undefined);
        expect(modeRefusal(value, mode)).toBe(wanted);
      });
    }
  }
});

/** A store that records every method called on it, apart from the reads. */
function recorder(writes: string[]): never {
  return new Proxy(
    {},
    {
      get: (_target, name: string) =>
        name === 'then'
          ? undefined
          : () => {
              if (name === 'listForCustomer') {
                return Promise.resolve({ records: [{ id: 'sub_1' }], truncated: false });
              }
              if (name === 'list') return Promise.resolve({ records: [], truncated: false });
              if (name === 'revision' || name.endsWith('Revision'))
                return Promise.resolve('absent'); // a read
              if (name.startsWith('get') || name.startsWith('is'))
                return Promise.resolve(undefined);
              writes.push(name);
              return Promise.resolve('written');
            },
    },
  ) as never;
}

const resolved = (value: object) => () => Promise.resolve(value);
const event = (mode: Mode, type: string, object: object): WebhookEvent => ({
  id: 'evt_1',
  type,
  livemode: mode === 'live',
  data: { object },
});

const meta = { firebaseUid: 'user_1' };

interface Case {
  readonly type: string;
  readonly object: object;
  handlers(mode: Mode, livemode: unknown, writes: string[]): Record<string, EventHandler>;
}

const subscriptionSource = (mode: Mode, livemode: unknown) =>
  ({
    mode,
    retrieve: resolved({
      id: 'sub_1',
      customerId: 'cus_1',
      uid: 'user_1',
      status: 'active',
      priceIds: ['price_1'],
      currentPeriodEnd: 1,
      cancelAtPeriodEnd: false,
      livemode,
    }),
  }) as never;

const invoice = (livemode: unknown) => ({
  id: 'in_1',
  livemode,
  status: 'paid',
  amount_due: 1,
  amount_paid: 1,
  currency: 'gbp',
  created: 1,
  customer: 'cus_1',
  subscription: 'sub_1',
  subscription_metadata: meta,
});

const intent = (livemode: unknown) => ({
  id: 'pi_1',
  livemode,
  status: 'succeeded',
  amount: 1,
  currency: 'gbp',
  created: 1,
  customer: 'cus_1',
  metadata: meta,
});

const charge = (livemode: unknown) => ({
  id: 'ch_1',
  livemode,
  payment_intent: 'pi_1',
  amount: 1,
  amount_refunded: 1,
  refunded: true,
});

const CASES: Record<string, Case> = {
  payment: {
    type: 'payment_intent.succeeded',
    object: { id: 'pi_1' },
    handlers: (mode, livemode, writes) =>
      kit.createPaymentHandlers({
        erased: false,
        stripe: { mode, paymentIntents: { retrieve: resolved(intent(livemode)) } } as never,
        payments: recorder(writes),
      }),
  },
  session: {
    type: 'checkout.session.expired',
    object: { id: 'cs_test_1' },
    handlers: (mode, livemode, writes) =>
      kit.createSessionHandlers({
        erased: false,
        stripe: {
          mode,
          checkout: {
            sessions: {
              retrieve: resolved({
                id: 'cs_test_1',
                livemode,
                status: 'expired',
                mode: 'payment',
                created: 1,
                expires_at: 2,
                metadata: meta,
              }),
            },
          },
        } as never,
        sessions: recorder(writes),
      }),
  },
  refund: {
    type: 'charge.refunded',
    object: { id: 'ch_1' },
    handlers: (mode, livemode, writes) =>
      kit.createFlagHandlers({
        erased: false,
        stripe: {
          mode,
          charges: { retrieve: resolved(charge(livemode)) },
          disputes: { retrieve: resolved({}) },
          paymentIntents: { retrieve: resolved(intent(livemode)) },
        } as never,
        flags: recorder(writes),
      }),
  },
  dispute: {
    type: 'charge.dispute.created',
    object: { id: 'dp_1' },
    handlers: (mode, livemode, writes) =>
      kit.createFlagHandlers({
        erased: false,
        stripe: {
          mode,
          charges: { retrieve: resolved(charge(livemode)) },
          disputes: {
            retrieve: resolved({ id: 'dp_1', livemode, charge: 'ch_1', payment_intent: 'pi_1' }),
          },
          paymentIntents: { retrieve: resolved(intent(livemode)) },
        } as never,
        flags: recorder(writes),
      }),
  },
  invoice: {
    type: 'invoice.paid',
    object: { id: 'in_1' },
    handlers: (mode, livemode, writes) =>
      kit.createInvoiceHandlers({
        erased: false,
        stripe: { mode, invoices: { retrieve: resolved(invoice(livemode)) } } as never,
        invoices: recorder(writes),
      }),
  },
  'upcoming invoice': {
    type: 'invoice.upcoming',
    object: { parent: { subscription_details: { subscription: 'sub_1' } } },
    handlers: (mode, livemode, writes) =>
      kit.createInvoiceHandlers({
        erased: false,
        stripe: {
          mode,
          invoices: {
            retrieve: resolved({}),
            createPreview: resolved(invoice(livemode)),
          },
        } as never,
        invoices: recorder(writes),
      }),
  },
  product: {
    type: 'product.updated',
    object: { id: 'prod_1' },
    handlers: (mode, livemode, writes) =>
      kit.createCatalogueHandlers({
        stripe: {
          mode,
          products: {
            retrieve: resolved({
              id: 'prod_1',
              livemode,
              name: 'n',
              active: true,
              description: null,
              images: [],
              metadata: {},
              default_price: null,
              updated: 1,
            }),
          },
          prices: { retrieve: resolved({}) },
        } as never,
        catalogue: recorder(writes),
      }),
  },
  price: {
    type: 'price.updated',
    object: { id: 'price_1' },
    handlers: (mode, livemode, writes) =>
      kit.createCatalogueHandlers({
        stripe: {
          mode,
          products: { retrieve: resolved({}) },
          prices: {
            retrieve: resolved({
              id: 'price_1',
              livemode,
              product: 'prod_1',
              active: true,
              currency: 'gbp',
              unit_amount: 1,
              type: 'one_time',
              recurring: null,
              metadata: {},
              lookup_key: null,
              nickname: null,
              billing_scheme: 'per_unit',
              tiers_mode: null,
              created: 1,
            }),
          },
        } as never,
        catalogue: recorder(writes),
      }),
  },
  entitlements: {
    type: 'entitlements.active_entitlement_summary.updated',
    object: { customer: 'cus_1' },
    handlers: (mode, livemode, writes) =>
      kit.createEntitlementHandlers({
        erased: false,
        stripe: {
          mode,
          customers: { retrieve: resolved({ id: 'cus_1', livemode, metadata: meta }) },
          entitlements: { listActive: resolved({ lookupKeys: [], truncated: false }) },
        } as never,
        entitlements: recorder(writes),
      }),
  },
  'customer record': {
    type: 'customer.updated',
    object: { id: 'cus_1' },
    handlers: (mode, livemode, writes) =>
      kit.createCustomerRecordHandlers({
        erased: false,
        stripe: {
          mode,
          customers: { retrieve: resolved({ id: 'cus_1', livemode, metadata: meta }) },
        } as never,
        customers: recorder(writes),
      }),
  },
  'tax ID': {
    type: 'customer.tax_id.created',
    object: { customer: 'cus_1' },
    handlers: (mode, livemode, writes) =>
      kit.createCustomerRecordHandlers({
        erased: false,
        stripe: {
          mode,
          customers: { retrieve: resolved({ id: 'cus_1', livemode, metadata: meta }) },
          taxIds: { list: resolved({ data: [], hasMore: false }) },
        } as never,
        customers: recorder(writes),
      }),
  },
  subscription: {
    type: 'customer.subscription.updated',
    object: { id: 'sub_1' },
    handlers: (mode, livemode, writes) =>
      kit.createSubscriptionHandlers({
        erased: false,
        source: subscriptionSource(mode, livemode),
        store: recorder(writes),
        unlinked: recorder(writes),
      }),
  },
  'unlinked subscription': {
    type: 'customer.updated',
    object: { id: 'cus_1' },
    handlers: (mode, livemode, writes) =>
      kit.createUnlinkedAttachHandlers({
        erased: false,
        source: subscriptionSource(mode, livemode),
        store: recorder(writes),
        unlinked: recorder(writes),
      }),
  },
};

describe.each(Object.entries(CASES))('%s: key mode by object mode', (_name, entry) => {
  it.each(MODES)('%s key: writes only for an object of the same mode', async (mode) => {
    for (const value of VALUES) {
      const writes: string[] = [];
      const handler = entry.handlers(mode, value, writes)[entry.type];
      const result = await handler?.(event(mode, entry.type, entry.object));
      if (matches(mode, value)) {
        expect(writes, String(value)).not.toEqual([]);
        expect(result, String(value)).toBeUndefined();
      } else {
        expect(writes, String(value)).toEqual([]);
        expect(result?.skipped, String(value)).toBeDefined();
      }
    }
  });
});

describe('every handler of the kit', () => {
  it.each(Object.entries(CASES))('%s: carries the mode of its client', (_name, entry) => {
    for (const mode of MODES) {
      const handlers = entry.handlers(mode, mode === 'live', []);
      expect(Object.keys(handlers).length).toBeGreaterThan(0);
      for (const handler of Object.values(handlers)) {
        expect(handler).toHaveProperty('stripeMode', mode);
      }
    }
  });
});

describe('a one-off catalogue sync', () => {
  it.each(MODES)('%s key: writes only items of the same mode', async (mode) => {
    for (const value of VALUES) {
      const writes: string[] = [];
      const empty = resolved({ data: [], has_more: false });
      const product = { id: 'prod_1', livemode: value, name: 'n', images: [], metadata: {} };
      const result = await kit.syncCatalogue({
        stripe: {
          mode,
          products: {
            list: resolved({ data: [product], has_more: false }),
            retrieve: resolved(product),
          },
          prices: { list: empty, retrieve: () => Promise.resolve(null) },
        } as never,
        catalogue: recorder(writes),
      });
      expect(result.refused, String(value)).toBe(matches(mode, value) ? 0 : 1);
      expect(writes.length > 0, String(value)).toBe(matches(mode, value));
    }
  });
});
