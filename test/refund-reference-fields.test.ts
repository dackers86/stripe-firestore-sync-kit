import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFirestorePaymentFlagStore } from '../src/payments/firestore-payment-flags.js';
import { createFlagHandlers } from '../src/payments/flag-handlers.js';
import { createFlagStripeClient } from '../src/payments/flag-stripe-client.js';
import { createWebhookHandler } from '../src/webhook/handler.js';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';
import { FAKE_SECRET, header } from './support/sign.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const NOW_MS = Date.parse('2026-11-26T12:00:00Z');

/** A synthetic refund event: the reference fields of five payment methods and the `application` property. */
const FIXTURE = JSON.parse(
  readFileSync(
    new URL('./fixtures/synthetic/refund-with-reference-fields.json', import.meta.url),
    'utf8',
  ),
) as {
  synthetic: string;
  type: string;
  data: {
    object: Record<string, unknown> & { id: string; charge: string; payment_intent: string };
  };
};
const REFUND = FIXTURE.data.object;

beforeEach(resetSdk);

function setup() {
  const refunds = { retrieve: vi.fn().mockResolvedValue(REFUND) };
  sdk.resources['refunds'] = refunds;
  sdk.resources['charges'] = {
    retrieve: vi.fn().mockResolvedValue({
      id: REFUND.charge,
      payment_intent: REFUND.payment_intent,
      amount: 1900,
      amount_refunded: 500,
      refunded: false,
      livemode: false,
    }),
  };
  const db = createFakePaymentDb();
  db.docs.set(`stripePayments/${REFUND.payment_intent}`, { firebaseUid: 'user_1' });
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: createMemoryEventStore(),
    now: () => NOW_MS,
    handlers: createFlagHandlers({
      erased: false,
      stripe: createFlagStripeClient(TEST_KEY),
      flags: createFirestorePaymentFlagStore(db),
      now: () => NOW_MS,
    }),
  });
  const deliver = (type: string) => {
    const rawBody = JSON.stringify({ ...FIXTURE, type });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, NOW_MS / 1000, rawBody) },
      rawBody,
    });
  };
  const stored = () => db.docs.get(`stripePayments/${REFUND.payment_intent}`);
  return { deliver, stored, refunds };
}

describe('a refund with reference fields and the application property', () => {
  it('is labelled as synthetic and carries the fields', () => {
    expect(FIXTURE.synthetic).toContain('made up');
    expect(REFUND).toHaveProperty('application');
    expect(REFUND).toHaveProperty('destination_details.klarna.reference_status');
  });

  for (const type of ['refund.failed', 'charge.refund.updated']) {
    it(`is accepted from ${type}: answered 200, applied, and the payment is flagged`, async () => {
      const t = setup();
      const response = await t.deliver(type);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ received: true, outcome: 'applied' });
      expect(t.refunds.retrieve).toHaveBeenCalledWith(REFUND.id);
      expect(t.stored()).toMatchObject({
        refunded: true,
        amountRefunded: 500,
        fullyRefunded: false,
      });
    });
  }

  it('stores neither the references nor the application', async () => {
    const t = setup();
    await t.deliver('refund.failed');
    const text = JSON.stringify(t.stored());
    expect(text).not.toContain('synthetic-reference');
    expect(text).not.toContain('ca_test_synthetic');
  });
});
