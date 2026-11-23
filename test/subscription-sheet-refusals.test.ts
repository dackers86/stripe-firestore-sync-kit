import { describe, expect, it } from 'vitest';
import { PRICE_RECURRING } from './support/fake-subscription-sheet-stripe.js';
import { PRICE, UID, setupSheet as setup } from './support/subscription-sheet-setup.js';
import type { createFakeSubscriptionSheetStripe } from './support/fake-subscription-sheet-stripe.js';

const touched = (fake: ReturnType<typeof createFakeSubscriptionSheetStripe>): number =>
  fake.customerCalls.length +
  fake.priceCalls.length +
  fake.keyCalls.length +
  fake.listCalls.length +
  fake.createCalls.length;

describe('createSubscriptionSheet: refusals before Stripe is touched', () => {
  it('refuses a missing or malformed user id with unauthenticated', async () => {
    const { fake, sheet } = setup();
    for (const uid of [undefined, '', ' ', 'a b', 'a\nb', 'x'.repeat(129), 5, null]) {
      expect(await sheet({ uid: uid as never, priceId: PRICE })).toEqual({
        ok: false,
        code: 'unauthenticated',
      });
    }
    expect(touched(fake)).toBe(0);
  });

  it('refuses a missing or non-text price id with invalid_request', async () => {
    const { fake, sheet } = setup();
    for (const priceId of [undefined, '', 5, null, {}, ['price_recurring1']]) {
      expect(await sheet({ uid: UID, priceId })).toEqual({ ok: false, code: 'invalid_request' });
    }
    expect(touched(fake)).toBe(0);
  });

  it('refuses a price that is not on the allowlist, also names that exist on every object', async () => {
    const { fake, sheet } = setup();
    for (const priceId of [
      'price_other',
      '__proto__',
      'constructor',
      'toString',
      'hasOwnProperty',
    ]) {
      expect(await sheet({ uid: UID, priceId })).toEqual({ ok: false, code: 'price_not_allowed' });
    }
    expect(touched(fake)).toBe(0);
  });

  it('refuses a price sold in payment mode with price_not_supported', async () => {
    const { fake, sheet } = setup();
    expect(await sheet({ uid: UID, priceId: 'price_oneoff1' })).toEqual({
      ok: false,
      code: 'price_not_supported',
    });
    expect(touched(fake)).toBe(0);
  });
});

describe('createSubscriptionSheet: what Stripe says about the price', () => {
  const refused = async (price: unknown, code: string) => {
    const { fake, sheet } = setup({ prices: { [PRICE]: price as never } });
    expect(await sheet({ uid: UID, priceId: PRICE })).toEqual({ ok: false, code });
    expect(fake.createCalls).toEqual([]);
    expect(fake.customerCalls).toEqual([]); // no customer is made for a price that cannot be sold
  };

  it('refuses a price Stripe does not have, an archived price, a one-off price and a metered price', async () => {
    await refused(null, 'price_not_supported');
    await refused({ ...PRICE_RECURRING, active: false }, 'price_not_supported');
    await refused({ ...PRICE_RECURRING, active: undefined }, 'price_not_supported');
    await refused({ ...PRICE_RECURRING, recurring: null }, 'price_not_supported');
    await refused(
      { ...PRICE_RECURRING, recurring: { usage_type: 'metered' } },
      'price_not_supported',
    );
  });

  it('refuses a live-mode price, and anything that is not an explicit test-mode price', async () => {
    await refused({ ...PRICE_RECURRING, livemode: true }, 'live_mode_refused');
    await refused({ ...PRICE_RECURRING, livemode: undefined }, 'live_mode_refused');
    await refused({ ...PRICE_RECURRING, livemode: 'false' }, 'live_mode_refused');
    await refused({ ...PRICE_RECURRING, livemode: null }, 'live_mode_refused');
  });

  it('accepts a licensed price and a recurring price that states no usage type', async () => {
    for (const recurring of [{ usage_type: 'licensed' }, {}]) {
      const { sheet } = setup({ prices: { [PRICE]: { ...PRICE_RECURRING, recurring } } });
      expect((await sheet({ uid: UID, priceId: PRICE })).ok).toBe(true);
    }
  });
});
