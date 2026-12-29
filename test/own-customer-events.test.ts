import { describe, expect, it, vi } from 'vitest';
import { createEntitlementHandlers } from '../src/entitlements/handlers.js';
import { createInvoiceHandlers } from '../src/invoices/handlers.js';
import { createPaymentHandlers } from '../src/payments/handlers.js';
import type { WebhookEvent } from '../src/webhook/handler.js';

const OWN = { app: 'mine' };
const event = (type: string, object: Record<string, unknown>) =>
  ({ id: 'evt_1', type, data: { object } }) as unknown as WebhookEvent;

type Customer = {
  id: string;
  deleted?: boolean;
  livemode?: boolean;
  metadata?: Record<string, string> | null;
};
const owned: Customer = {
  id: 'cus_1',
  livemode: false,
  metadata: { firebaseUid: 'user_1', app: 'mine' },
};
const foreign: Customer = {
  id: 'cus_1',
  livemode: false,
  metadata: { firebaseUid: 'user_1', app: 'other' },
};
const plain: Customer = { id: 'cus_1', livemode: false, metadata: { firebaseUid: 'user_1' } };
const deleted: Customer = { id: 'cus_1', deleted: true, metadata: null };

function customers(answer: Customer | Error) {
  const retrieve = vi.fn((id: string) =>
    answer instanceof Error ? Promise.reject(answer) : Promise.resolve({ ...answer, id }),
  );
  return { retrieve };
}

const store = () => ({
  revision: vi.fn(() => Promise.resolve('r')),
  apply: vi.fn(() => Promise.resolve('written' as const)),
});

function invoiceRig(customer: Customer | Error, customerMetadata: unknown = OWN) {
  const invoices = store();
  const c = customers(customer);
  const handlers = createInvoiceHandlers({
    stripe: {
      invoices: {
        retrieve: () =>
          Promise.resolve({
            id: 'in_1',
            status: 'open',
            amount_due: 100,
            amount_paid: 0,
            currency: 'gbp',
            livemode: false,
            created: 1,
            customer: 'cus_1',
            subscription: 'sub_1',
            subscription_metadata: { firebaseUid: 'user_1' },
          }),
      },
      customers: c,
    },
    invoices: invoices as never,
    erased: false,
    customerMetadata,
  } as never);
  const run = () => handlers['invoice.paid']?.(event('invoice.paid', { id: 'in_1' }));
  return { run, invoices, c };
}

function paymentRig(customer: Customer | Error, customerMetadata: unknown = OWN) {
  const payments = store();
  const c = customers(customer);
  const handlers = createPaymentHandlers({
    stripe: {
      paymentIntents: {
        retrieve: () =>
          Promise.resolve({
            id: 'pi_1',
            status: 'succeeded',
            amount: 100,
            currency: 'gbp',
            livemode: false,
            created: 1,
            customer: 'cus_1',
            metadata: { firebaseUid: 'user_1' },
          }),
      },
      customers: c,
    },
    payments: payments as never,
    erased: false,
    customerMetadata,
  } as never);
  const run = () =>
    handlers['payment_intent.succeeded']?.(event('payment_intent.succeeded', { id: 'pi_1' }));
  return { run, payments, c };
}

function entitlementRig(customer: Customer | Error, customerMetadata: unknown = OWN) {
  const entitlements = { ...store(), clearCustomer: vi.fn(() => Promise.resolve(0)) };
  const c = customers(customer);
  const handlers = createEntitlementHandlers({
    stripe: {
      customers: c,
      entitlements: {
        listActive: () => Promise.resolve({ lookupKeys: ['sso'], truncated: false }),
      },
    },
    entitlements: entitlements as never,
    erased: false,
    customerMetadata,
  } as never);
  const type = 'entitlements.active_entitlement_summary.updated';
  const run = () => handlers[type]?.(event(type, { customer: 'cus_1' }));
  return { run, entitlements, c };
}

const rigs = [
  ['invoice', invoiceRig, (r: ReturnType<typeof invoiceRig>) => r.invoices],
  ['payment', paymentRig, (r: ReturnType<typeof paymentRig>) => r.payments],
  ['entitlement', entitlementRig, (r: ReturnType<typeof entitlementRig>) => r.entitlements],
] as const;

describe.each(rigs)('the %s handler and customerMetadata', (_name, rig, stored) => {
  it("skips another app's customer as not_own_customer and writes nothing", async () => {
    const r = rig(foreign);
    expect(await r.run()).toEqual({ skipped: 'not_own_customer' });
    expect(stored(r as never).apply).not.toHaveBeenCalled();
  });

  it('skips a customer without the entries, and one that Stripe says is deleted', async () => {
    expect(await rig(plain).run()).toEqual({ skipped: 'not_own_customer' });
    const gone = rig(deleted);
    if (_name !== 'entitlement') {
      expect(await gone.run()).toEqual({ skipped: 'not_own_customer' });
    }
  });

  it('stores the record of a customer that carries every entry', async () => {
    const r = rig(owned);
    expect(await r.run()).toBeUndefined();
    expect(stored(r as never).apply).toHaveBeenCalledOnce();
  });

  it('does not fetch the customer for the check when the setting is empty', async () => {
    const r = rig(foreign, {});
    await r.run();
    if (_name !== 'entitlement') expect(r.c.retrieve).not.toHaveBeenCalled();
    expect(stored(r as never).apply).toHaveBeenCalledOnce();
  });
});

describe('the setting needs a client that can fetch the customer', () => {
  it('refuses a config with customerMetadata and no customers.retrieve, for invoices and payments', () => {
    const stripe = (extra: object) =>
      ({
        invoices: { retrieve: () => Promise.reject(new Error('unused')) },
        paymentIntents: { retrieve: () => Promise.reject(new Error('unused')) },
        ...extra,
      }) as never;
    expect(() =>
      createInvoiceHandlers({
        stripe: stripe({}),
        invoices: store(),
        erased: false,
        customerMetadata: OWN,
      }),
    ).toThrow(TypeError);
    expect(() =>
      createPaymentHandlers({
        stripe: stripe({}),
        payments: store(),
        erased: false,
        customerMetadata: OWN,
      }),
    ).toThrow(TypeError);
  });

  it('refuses a setting that is not valid', () => {
    expect(() =>
      createEntitlementHandlers({
        stripe: {
          customers: customers(owned),
          entitlements: { listActive: () => Promise.reject(new Error('x')) },
        },
        entitlements: store() as never,
        erased: false,
        customerMetadata: { firebaseUid: 'x' },
      } as never),
    ).toThrow(TypeError);
  });
});
