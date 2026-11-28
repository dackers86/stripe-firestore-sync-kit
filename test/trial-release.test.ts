import { describe, expect, it, vi } from 'vitest';
import { createCheckoutSession } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import type { TrialStore } from '../src/checkout/types.js';
import { createMemoryErasedStore } from '../src/erasure/erased-memory-store.js';
import { createSessionHandlers } from '../src/payments/session-handlers.js';
import type { WebhookEvent } from '../src/webhook/handler.js';
import { createFakeStripe } from './support/fake-stripe.js';

const SUB = 'price_fakeSubscription1';
const UID = 'user_1';
const expiredEvent = {
  id: 'evt_1',
  type: 'checkout.session.expired',
  data: { object: { id: 'cs_test_1' } },
} as unknown as WebhookEvent;

function checkoutWith(trials: TrialStore, now?: () => number) {
  const fake = createFakeStripe(now === undefined ? {} : { clock: now });
  const checkout = createCheckoutSession({
    ...(now === undefined ? {} : { now, sleep: () => Promise.resolve() }),
    stripe: fake.client,
    store: createMemoryCustomerStore(),
    trials,
    prices: { [SUB]: 'subscription' },
    options: { [SUB]: { trialDays: 14 } },
    successUrls: ['https://app.example.test/done'],
    cancelUrls: ['https://app.example.test/back'],
  });
  return { ...fake, checkout };
}

function handlers(
  metadata: Record<string, string> | null,
  trials?: TrialStore,
  erased = createMemoryErasedStore(),
) {
  const apply = vi.fn(() => Promise.resolve('written'));
  const registry = createSessionHandlers({
    stripe: {
      checkout: {
        sessions: {
          retrieve: () =>
            Promise.resolve({
              id: 'cs_test_1',
              status: 'expired',
              mode: 'subscription',
              livemode: false,
              created: 1,
              expires_at: 2,
              metadata,
            }),
        },
      },
    },
    sessions: { revision: () => Promise.resolve('absent'), apply } as never,
    erased,
    ...(trials === undefined ? {} : { trials }),
  });
  return { handle: registry['checkout.session.expired'], apply, erased };
}

describe('Checkout marks the session that claimed a trial', () => {
  it('puts the price of the claimed trial in the session metadata, and only for the session that claimed it', async () => {
    const t = checkoutWith(createMemoryTrialStore());
    await t.checkout({ uid: UID, priceId: SUB });
    await t.client.checkout.sessions.expire('cs_test_fake1');
    await t.checkout({ uid: UID, priceId: SUB }); // the trial is used: no trial, no mark
    expect(t.sessionCalls[0]?.metadata).toMatchObject({
      firebaseUid: UID,
      trialPriceId: SUB,
      trialClaimId: expect.any(String) as unknown,
    });
    expect(t.sessionCalls[0]?.subscription_data?.metadata).toEqual({ firebaseUid: UID });
    expect(t.sessionCalls[1]?.metadata).not.toHaveProperty('trialPriceId');
  });
});

describe('an expired Checkout session frees the trial it claimed', () => {
  it('releases the claim, so the user is offered the trial again, and still records the session', async () => {
    const trials = createMemoryTrialStore();
    await trials.claim(UID, SUB, 'claim_test');
    const h = handlers({ firebaseUid: UID, trialPriceId: SUB, trialClaimId: 'claim_test' }, trials);
    expect(await h.handle?.(expiredEvent)).toBeUndefined();
    expect(h.apply).toHaveBeenCalledTimes(1);
    expect(await trials.claim(UID, SUB, 'claim_test')).toBe(true); // it was free again
  });

  it('replays the whole path: a session claims the trial, expires, and the next session has the trial again', async () => {
    const trials = createMemoryTrialStore();
    const t = checkoutWith(trials);
    await t.checkout({ uid: UID, priceId: SUB });
    const first = t.sessionCalls[0];
    const h = handlers(first?.metadata ?? null, trials);
    await t.client.checkout.sessions.expire('cs_test_fake1');
    await h.handle?.(expiredEvent);
    await t.checkout({ uid: UID, priceId: SUB });
    expect(t.sessionCalls[1]?.subscription_data?.trial_period_days).toBe(14);
  });

  it('releases nothing for a session without the mark, with a bad price id, or when no trial store was given', async () => {
    const trials = createMemoryTrialStore();
    await trials.claim(UID, SUB, 'claim_test');
    for (const metadata of [{ firebaseUid: UID }, { firebaseUid: UID, trialPriceId: 'nope' }]) {
      expect(await handlers(metadata, trials).handle?.(expiredEvent)).toBeUndefined();
    }
    expect(
      await handlers({ firebaseUid: UID, trialPriceId: SUB, trialClaimId: 'claim_test' }).handle?.(
        expiredEvent,
      ),
    ).toBeUndefined();
    expect(await trials.claim(UID, SUB, 'claim_test')).toBe(false); // still used
  });

  it('is retried, not recorded, when the release fails', async () => {
    const broken: TrialStore = {
      claim: () => Promise.resolve(true),
      releaseClaim: () => Promise.reject(new Error('store down')),
    };
    const h = handlers({ firebaseUid: UID, trialPriceId: SUB, trialClaimId: 'claim_test' }, broken);
    await expect(h.handle?.(expiredEvent)).rejects.toThrow('store down');
    expect(h.apply).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the record changes during every fetch', () => Promise.resolve('conflict'), 'kept changing'],
    ['the write fails', () => Promise.reject(new Error('store down')), 'store down'],
  ])('releases nothing in a delivery that fails because %s', async (_, write, message) => {
    const trials = createMemoryTrialStore();
    await trials.claim(UID, SUB, 'claim_test');
    const h = handlers({ firebaseUid: UID, trialPriceId: SUB, trialClaimId: 'claim_test' }, trials);
    h.apply.mockImplementation(write);
    await expect(h.handle?.(expiredEvent)).rejects.toThrow(message);
    expect(await trials.claim(UID, SUB, 'claim_test')).toBe(false); // still held, so no other session can take it
  });

  it('gives no second trial when a failed delivery is sent again after the next checkout', async () => {
    const trials = createMemoryTrialStore();
    let time = Date.parse('2026-11-28T10:00:00Z');
    const t = checkoutWith(trials, () => time);
    const checkout = async () => {
      time += 3_600_000;
      await t.checkout({ uid: UID, priceId: SUB });
      return t.sessionCalls.at(-1)?.subscription_data?.trial_period_days;
    };
    expect(await checkout()).toBe(14);
    await t.client.checkout.sessions.expire('cs_test_fake1');
    const h = handlers(t.sessionCalls[0]?.metadata ?? null, trials);
    h.apply.mockImplementationOnce(() => Promise.reject(new Error('store down')));
    await expect(h.handle?.(expiredEvent)).rejects.toThrow('store down');
    expect(await checkout()).toBeUndefined(); // the claim is still held
    await h.handle?.(expiredEvent); // sent again: it frees the claim of session 1, which no later session took
    t.pay('cs_test_fake2', 'trialing');
    for (const subscription of t.subscriptions)
      (subscription as { status: string }).status = 'canceled';
    expect(await checkout()).toBe(14); // the one trial, still unused
    expect(t.sessionCalls.filter((call) => call.subscription_data?.trial_period_days)).toHaveLength(
      2, // session 1, which expired unused, and this one
    );
  });

  it('does not touch the trial of an erased user', async () => {
    const trials = createMemoryTrialStore();
    await trials.claim(UID, SUB, 'claim_test');
    const erased = createMemoryErasedStore();
    await erased.mark(UID);
    const h = handlers(
      { firebaseUid: UID, trialPriceId: SUB, trialClaimId: 'claim_test' },
      trials,
      erased,
    );
    expect(await h.handle?.(expiredEvent)).toEqual({ skipped: 'user_erased' });
    expect(await trials.claim(UID, SUB, 'claim_test')).toBe(false);
  });
});
