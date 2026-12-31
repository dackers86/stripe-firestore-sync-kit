import { describe, expect, it } from 'vitest';
import { PRICE_RECURRING } from './support/fake-subscription-sheet-stripe.js';
import { PRICE, UID, setupSheet } from './support/subscription-sheet-setup.js';

const OTHER = 'price_recurring2';
const PENDING = { ok: false, code: 'payment_pending' };
const HELD = { ok: false, code: 'already_subscribed' };

/** Two prices of one group. The user's customer exists, with a subscription to the first price already in `status`. */
const build = async (status: string, setting: boolean | 'unset' = true) => {
  const t = setupSheet(
    { prices: { [PRICE]: PRICE_RECURRING, [OTHER]: { ...PRICE_RECURRING, id: OTHER } } },
    {
      prices: { [PRICE]: 'subscription', [OTHER]: 'subscription' },
      priceGroups: { plan: [PRICE, OTHER] },
      ...(setting === 'unset' ? {} : { endUnpaidForAnotherPrice: setting }),
    },
  );
  const customer = await t.store.putIfAbsent(UID, 'cus_fake1');
  t.fake.seed(customer, PRICE, status);
  const ask = () => t.sheet({ uid: UID, priceId: OTHER });
  const statusOfSeed = () =>
    t.fake.held.find((h) => h.subscription.id === 'sub_seed1')?.subscription.status;
  return { ...t, customer, ask, statusOfSeed };
};

describe('createSubscriptionSheet: endUnpaidForAnotherPrice', () => {
  it.each(['unset', false] as const)('ends nothing when the setting is %s', async (setting) => {
    const t = await build('incomplete', setting);
    expect(await t.ask()).toEqual(PENDING);
    expect(t.fake.cancelCalls).toEqual([]);
    expect(t.fake.createCalls).toEqual([]);
  });

  it('ends the unpaid subscription and makes one for the price asked for', async () => {
    const t = await build('incomplete');
    expect(await t.ask()).toMatchObject({ ok: true, intentType: 'payment' });
    expect(t.fake.cancelCalls).toEqual(['sub_seed1']);
    expect(t.statusOfSeed()).toBe('incomplete_expired');
    const open = t.fake.held.filter((h) => h.subscription.status === 'incomplete');
    expect(open.map((h) => h.price)).toEqual([OTHER]);
  });

  it('keeps a subscription whose payment has been started', async () => {
    const t = await build('incomplete');
    t.fake.started.add('sub_seed1');
    expect(await t.ask()).toEqual(PENDING);
    expect(t.statusOfSeed()).toBe('incomplete');
    expect(t.fake.createCalls).toEqual([]);
  });

  it.each(['active', 'past_due', 'unpaid', 'paused', 'trialing'])(
    'never asks to end a %s subscription',
    async (status) => {
      const t = await build(status);
      expect(await t.ask()).toEqual(HELD);
      expect(t.fake.cancelCalls).toEqual([]);
      expect(t.statusOfSeed()).toBe(status);
    },
  );

  it('ends nothing while another subscription of the group is held', async () => {
    const t = await build('incomplete');
    t.fake.seed(t.customer, PRICE, 'active', 'sub_seed2');
    expect(await t.ask()).toEqual(HELD);
    expect(t.fake.cancelCalls).toEqual([]);
  });

  it.each([
    ['another user', 'uid-fake-002'],
    ['no user', null],
  ])('keeps a subscription that names %s', async (_name, owner) => {
    const t = await build('canceled');
    t.fake.seed(t.customer, PRICE, 'incomplete', 'sub_other', 'invoice', owner);
    expect(await t.ask()).toEqual(PENDING);
    expect(t.fake.cancelCalls).toEqual([]);
  });

  it.each([
    ['with another price on it', { priceIds: [PRICE, 'price_addon'] }],
    ['of another customer', { customerId: 'cus_other' }],
    ['of the other mode', { livemode: true }],
  ])('keeps a subscription %s', async (_name, change) => {
    const t = await build('incomplete');
    const retrieve = t.fake.client.subscriptions.retrieve.bind(t.fake.client.subscriptions);
    t.fake.client.subscriptions.retrieve = async (id) => {
      const read = await retrieve(id);
      return read === null ? null : { ...read, ...change };
    };
    expect(await t.ask()).toEqual(PENDING);
    expect(t.fake.cancelCalls).toEqual([]);
  });

  it('answers payment_pending when ending fails', async () => {
    const t = await build('incomplete');
    t.fake.client.subscriptions.cancelUnpaid = () => Promise.reject(new Error('Stripe is down'));
    expect(await t.ask()).toEqual(PENDING);
    expect(t.fake.createCalls).toEqual([]);
  });

  // The call for the first price may hand out the subscription the other call then ends: that sheet can no longer pay.
  it('never leaves two payable when two calls arrive at once', async () => {
    const t = await build('incomplete');
    await Promise.all([t.ask(), t.sheet({ uid: UID, priceId: PRICE })]);
    const open = t.fake.held.filter((h) => h.subscription.status === 'incomplete');
    expect(open.length).toBeLessThanOrEqual(1);
  });

  it('can go back to the first price, with a new subscription', async () => {
    const t = await build('incomplete');
    await t.ask();
    expect(await t.sheet({ uid: UID, priceId: PRICE })).toMatchObject({ ok: true });
    const open = t.fake.held.filter((h) => h.subscription.status === 'incomplete');
    expect(open.map((h) => h.price)).toEqual([PRICE]);
  });

  it.each(['yes', 1, null])('refuses the setting %s', (value) => {
    expect(() => setupSheet({}, { endUnpaidForAnotherPrice: value as never })).toThrow(
      'endUnpaidForAnotherPrice must be true or false',
    );
  });

  it('refuses the setting with a client that cannot end a subscription', async () => {
    const t = await build('incomplete');
    const stripe = { ...t.fake.client, subscriptions: { ...t.fake.client.subscriptions } };
    delete stripe.subscriptions.cancelUnpaid;
    expect(() => setupSheet({}, { stripe, endUnpaidForAnotherPrice: true })).toThrow(
      'endUnpaidForAnotherPrice needs stripe.subscriptions.cancelUnpaid',
    );
  });
});
