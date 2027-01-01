import { describe, expect, it } from 'vitest';
import { createFakePaymentSheetStripe } from './support/fake-payment-sheet-stripe.js';
import { createFakeStripe } from './support/fake-stripe.js';
import { createFakeSubscriptionSheetStripe } from './support/fake-subscription-sheet-stripe.js';
import { createIdempotencyLedger } from './support/idempotency.js';

const REFUSED = 'idempotency key reused with other parameters';

describe('the shared idempotency check', () => {
  it('accepts a new key, and the same key with the same parameters', () => {
    const ledger = createIdempotencyLedger();
    expect(ledger.check('k1', { a: 1 })).toBeUndefined();
    expect(ledger.check('k1', { a: 1 })).toBeUndefined();
    expect(ledger.check('k2', { a: 2 })).toBeUndefined();
  });

  it('refuses a used key sent with other parameters', () => {
    const ledger = createIdempotencyLedger();
    ledger.check('k1', { a: 1 });
    expect(ledger.check('k1', { a: 2 })?.message).toBe(REFUSED);
  });
});

describe('the fakes refuse a reused idempotency key with changed parameters', () => {
  it('fake-stripe: customers.create', async () => {
    const { client } = createFakeStripe();
    await client.customers.create({ metadata: { firebaseUid: 'a' } }, { idempotencyKey: 'k' });
    await expect(
      client.customers.create({ metadata: { firebaseUid: 'b' } }, { idempotencyKey: 'k' }),
    ).rejects.toThrow(REFUSED);
  });

  it('fake-stripe: customers.create answers the same customer for the same parameters', async () => {
    const { client } = createFakeStripe();
    const first = await client.customers.create(
      { metadata: { firebaseUid: 'a' } },
      { idempotencyKey: 'k' },
    );
    const again = await client.customers.create(
      { metadata: { firebaseUid: 'a' } },
      { idempotencyKey: 'k' },
    );
    expect(again.id).toBe(first.id);
  });

  it('fake-stripe: checkout.sessions.create', async () => {
    const { client } = createFakeStripe();
    const base = {
      customer: 'cus_1',
      mode: 'subscription',
      line_items: [{ price: 'price_1', quantity: 1 }],
      metadata: {},
    };
    await client.checkout.sessions.create(base as never, { idempotencyKey: 'k' });
    await expect(
      client.checkout.sessions.create({ ...base, customer: 'cus_2' } as never, {
        idempotencyKey: 'k',
      }),
    ).rejects.toThrow(REFUSED);
  });

  it('payment sheet: customers.create', async () => {
    const { client } = createFakePaymentSheetStripe();
    await client.customers.create({ metadata: { firebaseUid: 'a' } }, { idempotencyKey: 'k' });
    await expect(
      client.customers.create({ metadata: { firebaseUid: 'b' } }, { idempotencyKey: 'k' }),
    ).rejects.toThrow(REFUSED);
  });

  it('payment sheet: paymentIntents.create', async () => {
    const { client } = createFakePaymentSheetStripe();
    await client.paymentIntents.create({ amount: 100, currency: 'eur' } as never, {
      idempotencyKey: 'k',
    });
    await expect(
      client.paymentIntents.create({ amount: 200, currency: 'eur' } as never, {
        idempotencyKey: 'k',
      }),
    ).rejects.toThrow(REFUSED);
  });

  it('subscription sheet: customers.create', async () => {
    const { client } = createFakeSubscriptionSheetStripe();
    await client.customers.create({ metadata: { firebaseUid: 'a' } }, { idempotencyKey: 'k' });
    await expect(
      client.customers.create({ metadata: { firebaseUid: 'b' } }, { idempotencyKey: 'k' }),
    ).rejects.toThrow(REFUSED);
  });

  it('subscription sheet: subscriptions.create', async () => {
    const { client } = createFakeSubscriptionSheetStripe();
    const base = { customer: 'cus_1', items: [{ price: 'price_1' }], metadata: {} };
    await client.subscriptions.create(base as never, { idempotencyKey: 'k' });
    await expect(
      client.subscriptions.create({ ...base, customer: 'cus_2' } as never, { idempotencyKey: 'k' }),
    ).rejects.toThrow(REFUSED);
  });
});
