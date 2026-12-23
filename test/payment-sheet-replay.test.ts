import { describe, expect, it } from 'vitest';
import { createPaymentSheet } from '../src/payment-sheet/create-payment-sheet.js';
import type { PaymentSheetStripeClient } from '../src/payment-sheet/types.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createFakePaymentSheetStripe } from './support/fake-payment-sheet-stripe.js';

const NOW = Date.parse('2026-12-21T12:00:00Z');

/** Like Stripe, the fake replays an intent for a used key; `retrieve` gives the status it has now. */
function setup() {
  const fake = createFakePaymentSheetStripe();
  const status = new Map<string, string>();
  const made: string[] = [];
  const client: PaymentSheetStripeClient = {
    ...fake.client,
    paymentIntents: {
      async create(params, options) {
        const intent = await fake.client.paymentIntents.create(params, options);
        made.push(intent.id);
        return { ...intent, client_secret: `${intent.id}_secret_fake` };
      },
      retrieve: (id) => Promise.resolve({ status: status.get(id) ?? 'requires_payment_method' }),
    },
  };
  const sheet = createPaymentSheet({
    erased: false,
    stripe: client,
    store: createMemoryCustomerStore(),
    prices: { price_oneoff1: 'payment' },
    now: () => NOW,
  });
  const call = () => sheet({ uid: 'uid-fake-001', priceId: 'price_oneoff1' });
  return { ...fake, status, made, call };
}

describe('the payment sheet inside one ten-minute window', () => {
  it.each(['succeeded', 'canceled'])('does not hand out an intent that is %s', async (end) => {
    const s = setup();
    await s.call();
    s.status.set('pi_fake1', end);
    expect(await s.call()).toMatchObject({ ok: true, clientSecret: 'pi_fake2_secret_fake' });
    expect(await s.call()).toMatchObject({ ok: true, clientSecret: 'pi_fake2_secret_fake' });
    expect(s.createdIntents()).toBe(2);
    s.status.set('pi_fake2', end);
    expect(await s.call()).toMatchObject({ ok: true, clientSecret: 'pi_fake3_secret_fake' });
  });

  it('answers payment_pending for an intent that is processing, and makes no second intent', async () => {
    const s = setup();
    await s.call();
    s.status.set('pi_fake1', 'processing');
    expect(await s.call()).toEqual({ ok: false, code: 'payment_pending' });
    expect(await s.call()).toEqual({ ok: false, code: 'payment_pending' });
    expect(s.createdIntents()).toBe(1);
    // once the payment fails, the same intent can be paid again
    s.status.set('pi_fake1', 'requires_payment_method');
    expect(await s.call()).toMatchObject({ ok: true, clientSecret: 'pi_fake1_secret_fake' });
  });

  it('keeps one intent for a double tap', async () => {
    const s = setup();
    expect(await s.call()).toEqual(await s.call());
    expect(s.createdIntents()).toBe(1);
  });

  it('gives up after ten used intents instead of looping', async () => {
    const s = setup();
    for (let i = 1; i <= 20; i += 1) s.status.set(`pi_fake${String(i)}`, 'succeeded');
    expect(await s.call()).toEqual({ ok: false, code: 'upstream_error' });
    expect(s.made).toHaveLength(10);
  });
});
