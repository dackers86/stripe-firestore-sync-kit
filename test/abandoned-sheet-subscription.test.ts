import { describe, expect, it, vi } from 'vitest';
import { createCheckoutSession, type CheckoutConfigInput } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import { createFakeStripe } from './support/fake-stripe.js';

const UID = 'uid-fake-001';
const PRICE = 'price_sub1';
const START = Date.parse('2026-12-30T12:00:00Z');

type Payment = { created: number; paymentStatus: string | null };

/** A sheet subscription that waits for its first payment, with the payment in the given state. */
function setup(
  payment: Payment | Error,
  over: Partial<CheckoutConfigInput> = {},
  extra: { withMethods?: boolean } = {},
) {
  let time = START;
  const fake = createFakeStripe({
    clock: () => time,
    subscriptions: [{ id: 'sub_sheet', status: 'incomplete', price: PRICE }],
  });
  const cancelled: string[] = [];
  const firstPayment = vi.fn((): Promise<Payment> =>
    payment instanceof Error ? Promise.reject(payment) : Promise.resolve(payment),
  );
  const cancelUnpaid = vi.fn((id: string) => {
    cancelled.push(id);
    const held = fake.subscriptions.find((s) => s.id === id);
    if (held !== undefined) held.status = 'canceled';
    return Promise.resolve();
  });
  const stripe =
    extra.withMethods === false
      ? fake.client
      : {
          ...fake.client,
          subscriptions: { ...fake.client.subscriptions, firstPayment, cancelUnpaid },
        };
  // the user is a known customer already: a new customer holds nothing, so nothing would be read
  const store = createMemoryCustomerStore();
  void store.putIfAbsent(UID, 'cus_fake1');
  const config: CheckoutConfigInput = {
    stripe,
    store,
    prices: { [PRICE]: 'subscription' },
    successUrls: ['https://app.example/ok'],
    cancelUrls: ['https://app.example/no'],
    now: () => time,
    sleep: () => Promise.resolve(),
    ...over,
  };
  const checkout = createCheckoutSession(config);
  const buy = () => checkout({ uid: UID, priceId: PRICE });
  return {
    fake,
    cancelled,
    firstPayment,
    cancelUnpaid,
    buy,
    later: (ms: number) => {
      time += ms;
    },
  };
}

const unpaid = (ageMinutes: number): Payment => ({
  created: Math.floor(START / 1000) - ageMinutes * 60,
  paymentStatus: 'requires_payment_method',
});
const pending = { ok: false, code: 'payment_pending' };

describe('Checkout and an abandoned payment sheet subscription', () => {
  it('is off unless asked: the sheet subscription keeps Checkout waiting and nothing is read or cancelled', async () => {
    const t = setup(unpaid(600));
    expect(await t.buy()).toEqual(pending);
    expect(await t.buy()).toEqual(pending);
    expect(t.firstPayment).not.toHaveBeenCalled();
    expect(t.cancelled).toEqual([]);
  });

  it('cancels a subscription whose first payment was never started once it is old enough, then sells', async () => {
    const t = setup(unpaid(60), { cancelAbandonedAfterMinutes: 30 });
    const result = await t.buy();
    expect(result.ok).toBe(true);
    expect(t.cancelled).toEqual(['sub_sheet']);
    expect(t.fake.open()).toHaveLength(1);
  });

  it('keeps it while it is younger than the setting', async () => {
    const t = setup(unpaid(5), { cancelAbandonedAfterMinutes: 30 });
    expect(await t.buy()).toEqual(pending);
    expect(t.cancelled).toEqual([]);
    expect(t.fake.sessions).toHaveLength(0);
  });

  it('never cancels while a payment is in progress, needs the buyer, or has succeeded', async () => {
    for (const paymentStatus of [
      'processing',
      'requires_action',
      'requires_confirmation',
      'requires_capture',
      'succeeded',
      'canceled',
      null,
    ]) {
      const t = setup({ ...unpaid(600), paymentStatus }, { cancelAbandonedAfterMinutes: 30 });
      expect(await t.buy(), String(paymentStatus)).toEqual(pending);
      expect(t.cancelled, String(paymentStatus)).toEqual([]);
      expect(t.fake.sessions, String(paymentStatus)).toHaveLength(0);
    }
  });

  it('keeps the subscription when it cannot be read, and logs one fixed code with the fault class', async () => {
    const log = vi.fn();
    const unreadable = setup(new Error('down'), { cancelAbandonedAfterMinutes: 30, log });
    expect(await unreadable.buy()).toEqual(pending);
    expect(unreadable.cancelled).toEqual([]);
    expect(log).toHaveBeenCalledWith({ code: 'abandoned_cancel_failed', errorClass: 'Error' });
    expect(JSON.stringify(log.mock.calls)).not.toContain('down');
  });

  it('logs nothing when it simply waits: too young, or a payment is under way', async () => {
    const log = vi.fn();
    expect(await setup(unpaid(5), { cancelAbandonedAfterMinutes: 30, log }).buy()).toEqual(pending);
    expect(
      await setup(
        { ...unpaid(600), paymentStatus: 'processing' },
        { cancelAbandonedAfterMinutes: 30, log },
      ).buy(),
    ).toEqual(pending);
    expect(log.mock.calls.map(([entry]) => (entry as { code: string }).code)).not.toContain(
      'abandoned_cancel_failed',
    );
  });

  it('refuses the setting at config time when the client cannot read or cancel', () => {
    expect(() =>
      setup(unpaid(600), { cancelAbandonedAfterMinutes: 30 }, { withMethods: false }),
    ).toThrow('cancelAbandonedAfterMinutes needs a client with firstPayment and cancelUnpaid');
    // off: a plain client is fine
    expect(() => setup(unpaid(600), {}, { withMethods: false })).not.toThrow();
  });

  it('keeps the subscription when the cancel is refused', async () => {
    const log = vi.fn();
    const t = setup(unpaid(600), { cancelAbandonedAfterMinutes: 30, log });
    t.cancelUnpaid.mockRejectedValueOnce(new Error('payment intent is processing'));
    expect(await t.buy()).toEqual(pending);
    expect(log).toHaveBeenCalledWith({ code: 'abandoned_cancel_failed', errorClass: 'Error' });
    expect(t.fake.subscriptions[0]?.status).toBe('incomplete');
    expect(t.fake.sessions).toHaveLength(0);
  });

  it('answers already_subscribed when the subscription turned active before the cancel was made', async () => {
    const t = setup(unpaid(600), { cancelAbandonedAfterMinutes: 30 });
    t.cancelUnpaid.mockImplementationOnce(() => {
      const held = t.fake.subscriptions[0];
      if (held !== undefined) held.status = 'active';
      return Promise.resolve();
    });
    expect(await t.buy()).toEqual({ ok: false, code: 'already_subscribed', status: 'active' });
    expect(t.fake.sessions).toHaveLength(0);
  });

  it('leaves the trial claim as it was: a user who had the trial does not get it again', async () => {
    const trials = createMemoryTrialStore();
    expect(await trials.claim(UID, PRICE, 'earlier_claim')).toBe(true);
    const t = setup(unpaid(600), {
      cancelAbandonedAfterMinutes: 30,
      options: { [PRICE]: { trialDays: 7 } },
      trials,
    });
    expect((await t.buy()).ok).toBe(true);
    expect(t.cancelled).toEqual(['sub_sheet']);
    expect(t.fake.sessionCalls[0]?.subscription_data?.trial_period_days).toBeUndefined();
    expect(await trials.claim(UID, PRICE, 'another_claim')).toBe(false);
  });

  it('gives a user who never had the trial one claim and one trial', async () => {
    const trials = createMemoryTrialStore();
    const t = setup(unpaid(600), {
      cancelAbandonedAfterMinutes: 30,
      options: { [PRICE]: { trialDays: 7 } },
      trials,
    });
    expect((await t.buy()).ok).toBe(true);
    expect(t.fake.sessionCalls[0]?.subscription_data?.trial_period_days).toBe(7);
    expect(await trials.claim(UID, PRICE, 'another_claim')).toBe(false);
  });

  it('refuses a setting that is not a whole number of minutes from 10 to 1380', () => {
    for (const bad of [0, 9, 1381, 30.5, '30', Number.NaN, null]) {
      expect(
        () => setup(unpaid(1), { cancelAbandonedAfterMinutes: bad as never }),
        String(bad),
      ).toThrow('cancelAbandonedAfterMinutes must be a whole number from 10 to 1380');
    }
  });
});
