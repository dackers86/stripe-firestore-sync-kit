import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerPortal } from '../../src/kit/portal.js';
import { createFakePortalStripe, type FakePortalOptions } from '../support/fake-portal-stripe.js';
import { createFirestoreCustomerStore } from '../../src/index.js';
import { createFakeDb } from './support/fake-db.js';

const env = {
  STRIPE_API_KEY: ['sk', 'test', 'x'.repeat(24)].join('_'),
  SUBSCRIPTION_PRICE_IDS: 'price_monthly',
  CHECKOUT_SUCCESS_URLS: 'https://app.example/done',
  CHECKOUT_CANCEL_URLS: 'https://app.example/cancel',
  PORTAL_RETURN_URLS: 'https://app.example/account https://app.example/other',
  PORTAL_CONFIGURATION_ID: 'bpc_abc123',
  EVENT_RETENTION_DAYS: '30',
};
const stub = (change: Record<string, string | undefined> = {}) => {
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', undefined);
  for (const [name, value] of Object.entries({ ...env, ...change })) vi.stubEnv(name, value);
};
afterEach(() => {
  vi.unstubAllEnvs();
});

async function setup(options: FakePortalOptions = {}, mapped = true) {
  const db = createFakeDb();
  if (mapped) await createFirestoreCustomerStore(db).putIfAbsent('user_test_1', 'cus_test_1');
  const stripe = createFakePortalStripe(options);
  const logs: unknown[] = [];
  const database = vi.fn(() => db);
  const portal = vi.fn(() => Object.assign(stripe.client, { mode: 'test' as const }));
  const deps = { database, portal, log: (entry: unknown) => logs.push(entry) };
  return { db, stripe, logs, database, portal, deps };
}
const request = (data: unknown, uid: string | null = 'user_test_1') => ({
  data,
  ...(uid === null ? {} : { auth: { uid } }),
});
const refusal = async (run: Promise<unknown>) => {
  const error = (await run.then(
    () => {
      throw new Error('answered');
    },
    (thrown: unknown) => thrown,
  )) as { code: string; message: string; details?: unknown };
  return [error.code, error.message, error.details];
};

describe('the portal callable of the kit', () => {
  it('answers the portal address for the customer of the signed-in user, with the configured portal', async () => {
    stub();
    const { deps, stripe, db } = await setup();
    const before = db.docs.size;
    const answer = await answerPortal(request({ customer: 'cus_other', uid: 'other' }), deps);
    expect(answer).toEqual({ url: 'https://billing.stripe.com/p/session/test_fake1' });
    expect(stripe.sessionCalls).toEqual([
      {
        customer: 'cus_test_1',
        return_url: 'https://app.example/account',
        configuration: 'bpc_abc123',
      },
    ]);
    expect(db.docs.size).toBe(before);
  });

  it('uses the portal default of Stripe when no configuration is set, and an allowed return page', async () => {
    stub({ PORTAL_CONFIGURATION_ID: undefined });
    const { deps, stripe } = await setup();
    await answerPortal(request({ returnUrl: 'https://app.example/other' }), deps);
    expect(stripe.sessionCalls).toEqual([
      { customer: 'cus_test_1', return_url: 'https://app.example/other' },
    ]);
  });

  it('never creates a customer', async () => {
    stub();
    const { deps, db, stripe } = await setup({}, false);
    expect(await refusal(answerPortal(request(null), deps))).toEqual([
      'failed-precondition',
      'no_customer',
      undefined,
    ]);
    expect([db.docs.size, stripe.sessionCalls.length]).toEqual([0, 0]);
  });

  it.each([
    [{ returnUrl: 'https://evil.example/x' }, 'invalid-argument', 'url_not_allowed'],
    [{ returnUrl: 7 }, 'invalid-argument', 'invalid_request'],
  ])('refuses %j as %s', async (data, code, message) => {
    stub();
    const { deps, stripe } = await setup();
    expect(await refusal(answerPortal(request(data), deps))).toEqual([code, message, undefined]);
    expect(stripe.sessionCalls).toEqual([]);
  });

  it('answers a failing Stripe call with a fixed code only', async () => {
    stub();
    const { deps, logs } = await setup({ failSession: new Error('MARKER9f2c') });
    const answer = await refusal(answerPortal(request(null), deps));
    expect(answer).toEqual(['unavailable', 'upstream_error', undefined]);
    expect(JSON.stringify(logs)).not.toContain('MARKER');
  });

  it('answers a request Stripe refused with failed-precondition and a fixed code', async () => {
    stub();
    const refused = Object.assign(new Error('MARKER4d1e'), {
      statusCode: 400,
      type: 'StripeInvalidRequestError',
    });
    const { deps, logs } = await setup({ failSession: refused });
    const answer = await refusal(answerPortal(request(null), deps));
    expect(answer).toEqual(['failed-precondition', 'upstream_rejected', undefined]);
    expect(JSON.stringify(logs)).not.toContain('MARKER');
  });

  it('with App Check on, refuses a call without a token and touches nothing; with one, answers', async () => {
    stub({ ENFORCE_APP_CHECK: 'on' });
    const { deps, database, portal } = await setup();
    expect(await refusal(answerPortal(request(null), deps))).toEqual([
      'unauthenticated',
      'unauthenticated',
      undefined,
    ]);
    expect([database.mock.calls.length, portal.mock.calls.length]).toEqual([0, 0]);
    const verified = { ...request(null), app: { appId: 'made-up' } };
    await expect(answerPortal(verified, deps)).resolves.toHaveProperty('url');
  });

  it('refuses a caller who is not signed in before anything is read or opened', async () => {
    stub({ STRIPE_API_KEY: undefined });
    const { deps, database, portal } = await setup();
    expect(await refusal(answerPortal(request(null, null), deps))).toEqual([
      'unauthenticated',
      'unauthenticated',
      undefined,
    ]);
    expect([database.mock.calls.length, portal.mock.calls.length]).toEqual([0, 0]);
  });

  it.each([
    ['PORTAL_RETURN_URLS', undefined],
    ['PORTAL_CONFIGURATION_ID', 'MARKER9f2c'],
  ])(
    'answers the fixed error without naming %s, logs its name, and touches nothing',
    async (name, value) => {
      stub({ [name]: value });
      const { deps, database, portal, logs } = await setup();
      const answer = await refusal(answerPortal(request(null), deps));
      expect(logs).toEqual([{ code: 'misconfigured', setting: name }]);
      expect(JSON.stringify([answer, logs])).not.toContain('MARKER');
      expect(answer).toEqual(['failed-precondition', 'misconfigured', undefined]);
      expect(JSON.stringify(answer)).not.toContain(name);
      expect([database.mock.calls.length, portal.mock.calls.length]).toEqual([0, 0]);
    },
  );
});
