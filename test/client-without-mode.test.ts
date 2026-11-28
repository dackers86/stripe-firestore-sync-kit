import { describe, expect, it } from 'vitest';
import { createCheckoutSession } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createPaymentHandlers } from '../src/payments/handlers.js';
import { createWebhookHandler, type WebhookRequest } from '../src/webhook/handler.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

// A Stripe client that a caller builds without the kit's factories names no mode. The kit then counts it as test mode. That fails closed for
// live objects, and it does not check the key: a test-mode object is accepted even when the key behind the client is live. So such a client
// must not be used with a live key. These tests pin both directions.

const NOW_MS = Date.parse('2026-11-26T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);

/** A client with no mode, as a caller might build it. */
function modeLessPayments(livemode: boolean) {
  return {
    erased: false as const,
    stripe: {
      paymentIntents: {
        retrieve: () =>
          Promise.resolve({
            id: 'pi_madeup_1',
            livemode,
            amount: 1000,
            currency: 'gbp',
            status: 'succeeded',
            metadata: { firebaseUid: 'user_madeup_1' },
            created: NOW_S,
          }),
      },
    },
    payments: {
      revision: () => Promise.resolve('absent'),
      apply: () => Promise.resolve(undefined),
    },
  };
}

function sendPaymentEvent(livemode: boolean, handlers: Record<string, unknown>) {
  const store = createMemoryEventStore();
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store,
    handlers: handlers as never,
    now: () => NOW_MS,
  });
  const body = eventBody({
    id: `evt_madeup_${livemode ? 'live' : 'test'}`,
    type: 'payment_intent.succeeded',
    livemode,
    data: { object: { id: 'pi_madeup_1', object: 'payment_intent', livemode } },
  });
  const request: WebhookRequest = {
    method: 'POST',
    headers: { 'stripe-signature': header(FAKE_SECRET, NOW_S, body) },
    rawBody: body,
  };
  return handle(request);
}

describe('a Stripe client with no mode, built by the caller', () => {
  it('refuses a live-mode event: the webhook answers 400 live_event_refused', async () => {
    const handlers = createPaymentHandlers(modeLessPayments(true) as never);
    expect(await sendPaymentEvent(true, handlers)).toEqual({
      status: 400,
      body: { error: 'live_event_refused' },
    });
  });

  it('accepts a test-mode event even when the key behind the client is live (so do not use one with a live key)', async () => {
    const handlers = createPaymentHandlers(modeLessPayments(false) as never);
    const answer = await sendPaymentEvent(false, handlers);
    expect(answer.status).toBe(200);
  });
});

describe('a Checkout call with a client that names no mode', () => {
  function checkoutWith(livemode: boolean) {
    const stripe = {
      customers: { create: () => Promise.resolve({ id: 'cus_madeup_1' }) },
      subscriptions: { list: () => Promise.resolve({ data: [] }) },
      checkout: {
        sessions: {
          create: () =>
            Promise.resolve({
              id: 'cs_madeup_1',
              url: 'https://checkout.stripe.com/c/pay/cs_x',
              livemode,
            }),
        },
      },
    };
    return createCheckoutSession({
      stripe,
      store: createMemoryCustomerStore(),
      prices: { price_madeup_1: 'payment' },
      successUrls: ['https://app.example.test/done'],
      cancelUrls: ['https://app.example.test/back'],
    } as never);
  }

  it('refuses a live-mode Checkout session with live_mode_refused', async () => {
    const checkout = checkoutWith(true);
    const result = await checkout({ uid: 'user_madeup_1', priceId: 'price_madeup_1' });
    expect(result).toEqual({ ok: false, code: 'live_mode_refused' });
  });

  it('accepts a test-mode Checkout session even when the key behind the client is live', async () => {
    const checkout = checkoutWith(false);
    const result = await checkout({ uid: 'user_madeup_1', priceId: 'price_madeup_1' });
    expect(result.ok).toBe(true);
  });
});
