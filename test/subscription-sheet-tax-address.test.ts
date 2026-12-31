import { describe, expect, it, vi } from 'vitest';
import { PRICE, UID, setupSheet } from './support/subscription-sheet-setup.js';
import type { SubscriptionSheetStripeClient } from '../src/payment-sheet/subscription-types.js';

type Answer = Awaited<
  ReturnType<NonNullable<SubscriptionSheetStripeClient['customers']['retrieve']>>
>;

const ADDRESS = {
  line1: '1 Test Street',
  line2: null,
  city: 'Testville',
  state: 'CA',
  postal_code: '94080',
  country: 'US',
};

/** A sheet whose create call is refused each time, so that every call sends a create with its key. */
function sheetFor(automaticTax: boolean, answer: () => Promise<Answer>) {
  const made = setupSheet({
    failCreate: Object.assign(new Error('no address'), {
      statusCode: 400,
      code: 'customer_tax_location_invalid',
    }),
  });
  const retrieve = vi.fn(answer);
  const client = made.fake.client;
  const { sheet } = setupSheet(
    {},
    {
      automaticTax,
      stripe: { ...client, customers: { ...client.customers, retrieve } },
      store: made.store,
      log: (entry) => made.logs.push(entry),
    },
  );
  const keys = async () => {
    await sheet({ uid: UID, priceId: PRICE });
    return made.fake.createCalls.at(-1)?.idempotencyKey;
  };
  return { keys, logs: made.logs, fake: made.fake, retrieve, sheet };
}

describe('createSubscriptionSheet: the idempotency key with automatic tax and the customer address', () => {
  it('changes the key when the address is added or changed, so a saved refusal is not replayed', async () => {
    let answer: Answer = { deleted: false };
    const s = sheetFor(true, () => Promise.resolve(answer));
    const none = await s.keys();
    answer = { deleted: false, address: ADDRESS };
    const added = await s.keys();
    answer = { deleted: false, address: { ...ADDRESS, postal_code: '94105' } };
    const changed = await s.keys();
    answer = { deleted: false, address: ADDRESS, shippingAddress: ADDRESS };
    const shipped = await s.keys();
    expect(new Set([none, added, changed, shipped]).size).toBe(4);
  });

  it('keeps one key for one address, whatever the order of its fields, as for a double tap', async () => {
    let answer: Answer = { deleted: false, address: ADDRESS };
    const s = sheetFor(true, () => Promise.resolve(answer));
    const first = await s.keys();
    answer = { deleted: false, address: Object.fromEntries(Object.entries(ADDRESS).reverse()) };
    expect(await s.keys()).toBe(first);
  });

  it('never logs the address', async () => {
    const s = sheetFor(true, () => Promise.resolve({ deleted: false, address: ADDRESS }));
    await s.keys();
    expect(s.logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(s.logs)).not.toContain('Test Street');
  });

  it('leaves the key as it was, whatever the address, when tax is off', async () => {
    let answer: Answer = { deleted: false };
    const s = sheetFor(false, () => Promise.resolve(answer));
    const first = await s.keys();
    answer = { deleted: false, address: ADDRESS };
    expect(await s.keys()).toBe(first);
  });

  it('creates nothing when the address cannot be read', async () => {
    const s = sheetFor(true, () =>
      Promise.reject(Object.assign(new Error('down'), { statusCode: 500 })),
    );
    expect(await s.sheet({ uid: UID, priceId: PRICE })).toEqual({
      ok: false,
      code: 'upstream_error',
    });
    expect(s.fake.createCalls).toHaveLength(0);
  });
});
