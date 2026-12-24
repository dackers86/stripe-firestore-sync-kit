import { describe, expect, it } from 'vitest';
import { createCheckoutSession } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createPaymentSheet } from '../src/payment-sheet/create-payment-sheet.js';
import { createSubscriptionSheet } from '../src/payment-sheet/create-subscription-sheet.js';
import { createPortalSession } from '../src/portal/create-session.js';
import { createFakeStripe } from './support/fake-stripe.js';
import { createFakePaymentSheetStripe } from './support/fake-payment-sheet-stripe.js';
import { createFakePortalStripe } from './support/fake-portal-stripe.js';
import { createFakeSubscriptionSheetStripe } from './support/fake-subscription-sheet-stripe.js';
import { PRICE, UID } from './support/subscription-sheet-setup.js';

/** A Stripe error as the library throws it: its class name and type, the HTTP status and the code, and a message that must never be logged. */
const stripeError = (type: string, statusCode: number, code?: string) =>
  Object.assign(new Error('secret message for cus_leak123 and sk_test_leak'), {
    name: type,
    type,
    statusCode,
    ...(code === undefined ? {} : { code }),
  });

const CASES = [
  [
    'a key without the permission',
    stripeError('StripePermissionError', 403, 'secret_key_required'),
    'upstream_rejected',
    'secret_key_required',
  ],
  [
    'a revoked key',
    stripeError('StripeAuthenticationError', 401, 'api_key_expired'),
    'upstream_rejected',
    'api_key_expired',
  ],
  [
    'a missing portal configuration',
    stripeError('StripeInvalidRequestError', 400),
    'upstream_rejected',
    undefined,
  ],
  [
    'a rate limit',
    stripeError('StripeRateLimitError', 429, 'rate_limit'),
    'upstream_error',
    'rate_limit',
  ],
  [
    'a lock timeout',
    stripeError('StripeInvalidRequestError', 400, 'lock_timeout'),
    'upstream_error',
    'lock_timeout',
  ],
  ['an outage', stripeError('StripeAPIError', 500), 'upstream_error', undefined],
  ['a lost connection', stripeError('StripeConnectionError', 0), 'upstream_error', undefined],
] as const;

type Logged = { code: string; errorClass?: string; errorCode?: string };

/** What a log line may hold: the fixed code, and the class and code of the Stripe error as plain tokens. */
function expectedLog(code: string, error: Error & { code?: string }): Logged {
  return {
    code,
    errorClass: error.name,
    ...(error.code === undefined ? {} : { errorCode: error.code }),
  };
}

async function portalWith(error: Error) {
  const fake = createFakePortalStripe();
  const store = createMemoryCustomerStore();
  await store.putIfAbsent(UID, 'cus_fake1');
  const logs: Logged[] = [];
  const portal = createPortalSession({
    erased: false,
    store,
    returnUrls: ['https://app.example.test/account'],
    log: (entry) => logs.push(entry),
    stripe: {
      ...fake.client,
      billingPortal: { sessions: { create: () => Promise.reject(error) } },
    },
  });
  return { logs, run: () => portal({ uid: UID }) };
}

function paymentSheetWith(error: Error) {
  const fake = createFakePaymentSheetStripe();
  const logs: Logged[] = [];
  const sheet = createPaymentSheet({
    erased: false,
    store: createMemoryCustomerStore(),
    prices: { price_oneoff1: 'payment' },
    log: (entry) => logs.push(entry),
    stripe: { ...fake.client, ephemeralKeys: { create: () => Promise.reject(error) } },
  });
  return { logs, run: () => sheet({ uid: UID, priceId: 'price_oneoff1' }) };
}

function subscriptionSheetWith(error: Error) {
  const { client } = createFakeSubscriptionSheetStripe();
  const logs: Logged[] = [];
  const sheet = createSubscriptionSheet({
    erased: false,
    store: createMemoryCustomerStore(),
    prices: { [PRICE]: 'subscription' },
    log: (entry) => logs.push(entry),
    sleep: () => Promise.resolve(),
    stripe: { ...client, ephemeralKeys: { create: () => Promise.reject(error) } },
  });
  return { logs, run: () => sheet({ uid: UID, priceId: PRICE }) };
}

function checkoutWith(error: Error) {
  const fake = createFakeStripe({ failSession: error });
  const logs: Logged[] = [];
  const checkout = createCheckoutSession({
    stripe: fake.client,
    store: createMemoryCustomerStore(),
    prices: { price_sub1: 'subscription' },
    successUrls: ['https://app.example.test/ok'],
    cancelUrls: ['https://app.example.test/no'],
    sleep: () => Promise.resolve(),
    log: (entry) => logs.push(entry),
  });
  return { logs, run: () => checkout({ uid: UID, priceId: 'price_sub1' }) };
}

const SURFACES = [
  ['checkout', checkoutWith],
  ['portal', portalWith],
  ['payment sheet', paymentSheetWith],
  ['subscription sheet', subscriptionSheetWith],
] as const;

describe.each(SURFACES)('a Stripe fault in the %s', (_surface, make) => {
  it.each(CASES)('is told apart and logged as fixed tokens for %s', async (_name, error, code) => {
    const t = await make(error);
    expect(await t.run()).toEqual({ ok: false, code });
    expect(t.logs).toContainEqual(expectedLog(code, error));
    // Nothing of the message, and no id or key, is in any line.
    expect(JSON.stringify(t.logs)).not.toMatch(/leak|secret message/);
  });

  it('logs no Stripe fields when the fault is not a Stripe error', async () => {
    const t = await make(new Error('down'));
    expect(await t.run()).toEqual({ ok: false, code: 'upstream_error' });
    expect(t.logs).toContainEqual({ code: 'upstream_error', errorClass: 'Error' });
  });
});
