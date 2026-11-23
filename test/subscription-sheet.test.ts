import { describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../src/checkout/stripe-client.js';
import { PRICE, UID, setupSheet as setup } from './support/subscription-sheet-setup.js';

describe('createSubscriptionSheet: the answer', () => {
  it('creates an incomplete subscription for the user’s own customer and returns the first payment secret, the key secret and the customer id, and nothing else', async () => {
    const { fake, store, sheet, logs } = setup();
    const result = await sheet({ uid: UID, priceId: PRICE });
    expect(result).toEqual({
      ok: true,
      clientSecret: 'pi_fake_sub_fake1_secret_fake',
      intentType: 'payment',
      ephemeralKeySecret: 'ek_test_fakesecret1',
      customerId: 'cus_fake1',
    });
    expect(Object.keys(result).sort()).toEqual([
      'clientSecret',
      'customerId',
      'ephemeralKeySecret',
      'intentType',
      'ok',
    ]);
    expect(await store.get(UID)).toBe('cus_fake1');
    expect(fake.createCalls).toHaveLength(1);
    expect(fake.createCalls[0]?.params).toEqual({
      customer: 'cus_fake1',
      items: [{ price: PRICE, quantity: 1 }],
      payment_behavior: 'default_incomplete',
      payment_settings: { save_default_payment_method: 'on_subscription' },
      metadata: { firebaseUid: UID },
    });
    expect(fake.keyCalls).toEqual([
      { params: { customer: 'cus_fake1' }, apiVersion: STRIPE_API_VERSION },
    ]);
    expect(logs).toEqual([{ code: 'subscription_sheet_created' }]);
  });

  it('takes the quantity from the config and nothing but the user id and the price id from the request', async () => {
    const { fake, sheet } = setup({}, { quantities: { [PRICE]: 3 } });
    const request = {
      uid: UID,
      priceId: PRICE,
      quantity: 99,
      customer: 'cus_other',
      trial_period_days: 400,
      metadata: { firebaseUid: 'someone-else' },
      payment_behavior: 'allow_incomplete',
    } as { uid: string; priceId: string };
    expect((await sheet(request)).ok).toBe(true);
    const params = fake.createCalls[0]?.params;
    expect(params?.items).toEqual([{ price: PRICE, quantity: 3 }]);
    expect(params?.customer).toBe('cus_fake1');
    expect(params?.metadata).toEqual({ firebaseUid: UID });
    expect(params).not.toHaveProperty('trial_period_days');
  });

  it('never grants access itself: it has no entitlement, claim or subscription store, and the subscription it makes is incomplete', async () => {
    const { fake, sheet } = setup();
    await sheet({ uid: UID, priceId: PRICE });
    expect(fake.held[0]?.subscription.status).toBe('incomplete');
  });
});
