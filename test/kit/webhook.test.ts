import { getApps } from 'firebase-admin/app';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerWebhook } from '../../src/kit/webhook.js';
import { eventBody, FAKE_SECRET, header } from '../support/sign.js';
import { fakeRequest, fakeResponse } from '../support/fake-function.js';
import { createFakeDb } from './support/fake-db.js';
import { createFakeClients } from './support/fake-clients.js';

const env = {
  STRIPE_API_KEY: ['sk', 'test', 'x'.repeat(24)].join('_'),
  STRIPE_WEBHOOK_SECRET: FAKE_SECRET,
  ERASED_MARK_KEY: 'made-up-erasure-key-for-tests',
  SUBSCRIPTION_PRICE_IDS: 'price_monthly',
  CHECKOUT_SUCCESS_URLS: 'https://app.example/done',
  CHECKOUT_CANCEL_URLS: 'https://app.example/cancel',
  PORTAL_RETURN_URLS: 'https://app.example/account',
  EVENT_RETENTION_DAYS: '30',
};
const stub = (change: Record<string, string | undefined> = {}) => {
  for (const [name, value] of Object.entries({ ...env, ...change })) vi.stubEnv(name, value);
};
afterEach(() => {
  vi.unstubAllEnvs();
});

function deps() {
  const db = createFakeDb();
  const fake = createFakeClients();
  const logs: unknown[] = [];
  const database = vi.fn(() => db);
  return {
    db,
    logs,
    database,
    use: { database, clients: fake.clients, log: (entry: unknown) => logs.push(entry) },
  };
}
const signed = () => {
  const body = eventBody({
    type: 'payment_intent.succeeded',
    data: { object: { id: 'pi_test_0001' } },
  });
  const signature = header(FAKE_SECRET, Math.floor(Date.now() / 1000), body);
  return fakeRequest({ headers: { 'stripe-signature': signature }, rawBody: body });
};

describe('the webhook function of the kit', () => {
  it('is exported with exactly the three secrets and no region of its own', async () => {
    const entry = await import('../../src/kit/index.js');
    // `confirmCheckoutSession` is an empty export unless ENABLE_CONFIRM_CHECKOUT is on: it deploys nothing.
    expect(Object.keys(entry).sort()).toEqual([
      'confirmCheckoutSession',
      'createCheckoutSession',
      'createPortalSession',
      'recoverMissedEvents',
      'stripeWebhook',
    ]);
    const endpoint = (entry.stripeWebhook as unknown as { __endpoint: Record<string, unknown> })
      .__endpoint;
    expect(endpoint['httpsTrigger']).toBeDefined();
    expect(endpoint['secretEnvironmentVariables']).toEqual([
      { key: 'STRIPE_API_KEY' },
      { key: 'STRIPE_WEBHOOK_SECRET' },
      { key: 'ERASED_MARK_KEY' },
    ]);
    // no region of its own: the region comes from the global options that the installer's wrapper sets
    expect(endpoint['region']).toBeUndefined();
    // the time limit is set and not left to the platform, so that the guide can state it
    expect(endpoint['timeoutSeconds']).toBe(60);
    expect(getApps()).toEqual([]);
  });

  it('states the time limit of both callables, above the 10 second limit of a Stripe try', async () => {
    const entry = await import('../../src/kit/index.js');
    for (const callable of [entry.createCheckoutSession, entry.createPortalSession]) {
      const endpoint = (callable as unknown as { __endpoint: Record<string, unknown> }).__endpoint;
      expect(endpoint['timeoutSeconds']).toBe(60);
    }
  });

  it('reads the settings per request and handles a signed event', async () => {
    stub();
    const { db, use } = deps();
    const response = fakeResponse();
    await answerWebhook(signed(), response, use);
    expect(response.body).toMatchObject({ outcome: 'applied' });
    expect(db.docs.has('stripePayments/pi_test_0001')).toBe(true);
  });

  it.each([
    ['STRIPE_API_KEY', undefined],
    ['STRIPE_WEBHOOK_SECRET', 'MARKER9f2c'],
    ['ERASED_MARK_KEY', 'MARKER9f2c'],
    ['EVENT_RETENTION_DAYS', '0'],
  ])(
    'answers the fixed error without naming %s, logs its name, and touches nothing',
    async (name, value) => {
      stub({ [name]: value });
      const { use, logs, database } = deps();
      const response = fakeResponse();
      await answerWebhook(signed(), response, use);
      expect(response.statusCode).toBe(500);
      expect(response.body).toEqual({ error: 'misconfigured' });
      expect(JSON.stringify(response.body)).not.toContain(name);
      expect(logs).toEqual([{ code: 'misconfigured', setting: name }]);
      expect(database).not.toHaveBeenCalled();
      expect(JSON.stringify([response.body, logs])).not.toContain('MARKER');
    },
  );

  // These belong to the callable functions. A wrong one must not stop Stripe's deliveries (#597).
  it.each([
    ['PORTAL_RETURN_URLS', 'not-a-url'],
    ['CHECKOUT_SUCCESS_URLS', ''],
    ['CHECKOUT_CANCEL_URLS', 'not-a-url'],
    ['SUBSCRIPTION_PRICE_IDS', undefined],
    ['PAYMENT_PRICE_IDS', 'price_a,price_b'],
    ['PORTAL_CONFIGURATION_ID', 'wrong'],
  ])('still handles a signed event when %s is wrong', async (name, value) => {
    stub({ [name]: value });
    const { db, use, logs } = deps();
    const response = fakeResponse();
    await answerWebhook(signed(), response, use);
    expect(response.body).toMatchObject({ outcome: 'applied' });
    expect(db.docs.has('stripePayments/pi_test_0001')).toBe(true);
    expect(JSON.stringify(logs)).not.toContain('misconfigured');
  });

  it('does not call an unexpected failure a wrong setting', async () => {
    vi.resetModules();
    vi.doMock('../../src/kit/params.js', () => ({
      readWebhookSettings: () => {
        throw new RangeError('unexpected');
      },
    }));
    const { answerWebhook: answer } = await import('../../src/kit/webhook.js');
    const { use, logs, database } = deps();
    await expect(answer(signed(), fakeResponse(), use)).rejects.toThrow(RangeError);
    expect(logs).toEqual([]);
    expect(database).not.toHaveBeenCalled();
    vi.doUnmock('../../src/kit/params.js');
    vi.resetModules();
  });

  it('passes the library log lines on, with codes only', async () => {
    stub();
    const { use, logs } = deps();
    await answerWebhook(fakeRequest({ headers: {} }), fakeResponse(), use);
    expect(logs).toEqual([{ code: 'missing_raw_body' }]);
  });
});
