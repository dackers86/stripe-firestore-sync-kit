import { describe, expect, it } from 'vitest';
import { PRICE_RECURRING } from './support/fake-subscription-sheet-stripe.js';
import { PRICE, UID, setupSheet } from './support/subscription-sheet-setup.js';

const OTHER = 'price_recurring2';
const PENDING = { ok: false, code: 'payment_pending' };

/** Two prices of one group, no trial, with a customer that exists once the first call has run. */
const build = (options: { cancel?: boolean } = {}) => {
  const t = setupSheet(
    { prices: { [PRICE]: PRICE_RECURRING, [OTHER]: { ...PRICE_RECURRING, id: OTHER } } },
    {
      prices: { [PRICE]: 'subscription', [OTHER]: 'subscription' },
      priceGroups: { plan: [PRICE, OTHER] },
    },
  );
  if (options.cancel === false) delete t.fake.client.subscriptions.cancelUnpaid;
  return t;
};

describe('createSubscriptionSheet: two prices of one group opened at once', () => {
  it('ends what each call made, answers payment_pending, and lets the next tap through', async () => {
    const t = build();
    const [a, b] = await Promise.all([
      t.sheet({ uid: UID, priceId: PRICE }),
      t.sheet({ uid: UID, priceId: OTHER }),
    ]);
    expect([a, b]).toEqual([PENDING, PENDING]);
    expect(t.fake.held.map((h) => h.subscription.status)).toEqual([
      'incomplete_expired',
      'incomplete_expired',
    ]);

    const next = await t.sheet({ uid: UID, priceId: OTHER });
    expect(next).toMatchObject({ ok: true, intentType: 'payment' });
    expect(t.fake.createCalls).toHaveLength(3);
    // the ended subscription is in the list, so the new key differs and Stripe does not hand back the ended one
    expect(t.fake.createCalls[2]?.idempotencyKey).not.toBe(t.fake.createCalls[1]?.idempotencyKey);
    const open = t.fake.held.filter((h) => h.subscription.status === 'incomplete');
    expect(open).toHaveLength(1);
  });

  it('never hands the sheet of both prices out', async () => {
    const t = build();
    const answers = await Promise.all([
      t.sheet({ uid: UID, priceId: PRICE }),
      t.sheet({ uid: UID, priceId: OTHER }),
    ]);
    expect(answers.filter((x) => x.ok)).toHaveLength(0);
  });

  it('leaves a subscription whose payment has been started', async () => {
    const t = build();
    t.fake.started.add('sub_fake1');
    t.fake.started.add('sub_fake2');
    const [a, b] = await Promise.all([
      t.sheet({ uid: UID, priceId: PRICE }),
      t.sheet({ uid: UID, priceId: OTHER }),
    ]);
    expect([a, b]).toEqual([PENDING, PENDING]);
    expect(t.fake.held.map((h) => h.subscription.status)).toEqual(['incomplete', 'incomplete']);
  });

  it('answers payment_pending when the client cannot end a subscription', async () => {
    const t = build({ cancel: false });
    const [a, b] = await Promise.all([
      t.sheet({ uid: UID, priceId: PRICE }),
      t.sheet({ uid: UID, priceId: OTHER }),
    ]);
    expect([a, b]).toEqual([PENDING, PENDING]);
    expect(t.fake.cancelCalls).toEqual([]);
  });

  it('answers payment_pending when ending the subscription fails', async () => {
    const t = build();
    t.fake.client.subscriptions.cancelUnpaid = () => Promise.reject(new Error('Stripe is down'));
    const [a, b] = await Promise.all([
      t.sheet({ uid: UID, priceId: PRICE }),
      t.sheet({ uid: UID, priceId: OTHER }),
    ]);
    expect([a, b]).toEqual([PENDING, PENDING]);
  });

  it('does not end a subscription a repeated request shares with another call', async () => {
    const t = build();
    const create = t.fake.client.subscriptions.create.bind(t.fake.client.subscriptions);
    let created = 0;
    t.fake.client.subscriptions.create = async (params, options) => {
      const made = await create(params, options);
      created += 1;
      // the other price's subscription appears once both same-price calls have theirs
      if (created === 2) t.fake.seed(params.customer, OTHER, 'incomplete', 'sub_other');
      return made;
    };
    const [a, b] = await Promise.all([
      t.sheet({ uid: UID, priceId: PRICE }),
      t.sheet({ uid: UID, priceId: PRICE }),
    ]);
    expect([a, b]).toEqual([PENDING, PENDING]);
    expect(t.fake.createCalls).toHaveLength(2);
    expect(t.fake.createCalls[0]?.idempotencyKey).toBe(t.fake.createCalls[1]?.idempotencyKey);
    expect(t.fake.cancelCalls).toEqual(['sub_fake1']); // the call that made it, never the call that was handed it
  });

  it('does not end a subscription it reused', async () => {
    const t = build();
    t.fake.seed('cus_fake1', PRICE, 'incomplete', 'sub_seed1');
    const retrieve = t.fake.client.subscriptions.retrieve.bind(t.fake.client.subscriptions);
    t.fake.client.subscriptions.retrieve = async (id) => {
      const read = await retrieve(id);
      if (id === 'sub_seed1') t.fake.seed('cus_fake1', OTHER, 'incomplete', 'sub_other');
      return read;
    };
    expect(await t.sheet({ uid: UID, priceId: PRICE })).toEqual(PENDING);
    expect(t.fake.cancelCalls).toEqual([]);
    expect(t.fake.held.find((h) => h.subscription.id === 'sub_seed1')?.subscription.status).toBe(
      'incomplete',
    );
  });

  it('leaves one price of a single call alone: no other price, no end', async () => {
    const t = build();
    expect(await t.sheet({ uid: UID, priceId: PRICE })).toMatchObject({ ok: true });
    expect(t.fake.cancelCalls).toEqual([]);
  });
});
