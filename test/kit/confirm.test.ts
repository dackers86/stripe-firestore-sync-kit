import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerConfirm } from '../../src/kit/confirm.js';
import { createFirestoreCustomerStore, createFirestoreSubscriptionStore } from '../../src/index.js';
import { createFakeDb } from './support/fake-db.js';

const env = {
  STRIPE_API_KEY: ['sk', 'test', 'x'.repeat(24)].join('_'),
  ERASED_MARK_KEY: 'made-up-erasure-key-for-tests',
  ENFORCE_APP_CHECK: 'off',
};
const stub = (change: Record<string, string | undefined> = {}) => {
  for (const [name, value] of Object.entries({ ...env, ...change })) vi.stubEnv(name, value);
};
afterEach(() => {
  vi.unstubAllEnvs();
});

const session = (over: Record<string, unknown> = {}) => ({
  id: 'cs_test_1',
  status: 'complete',
  mode: 'subscription',
  livemode: false,
  created: 1_700_000_000,
  expires_at: 1_700_086_400,
  metadata: { firebaseUid: 'user_test_1' },
  customer: 'cus_test_1',
  subscription: 'sub_test_0001',
  ...over,
});

async function setup(sessionOver: Record<string, unknown> = {}) {
  const db = createFakeDb();
  await createFirestoreCustomerStore(db).putIfAbsent('user_test_1', 'cus_test_1');
  const read: string[] = [];
  const fetched: string[] = [];
  const logs: unknown[] = [];
  const sessions = vi.fn(() => ({
    mode: 'test' as const,
    checkout: {
      sessions: {
        retrieve: (id: string) => {
          read.push(id);
          return Promise.resolve(session(sessionOver));
        },
      },
    },
  }));
  const subscriptions = vi.fn(() => ({
    mode: 'test' as const,
    retrieve: (id: string) => {
      fetched.push(id);
      return Promise.resolve({
        id,
        customerId: 'cus_test_1',
        uid: 'user_test_1',
        status: 'active',
        priceIds: ['price_monthly'],
        currentPeriodEnd: 1_800_000_000,
        cancelAtPeriodEnd: false,
        livemode: false,
      });
    },
  }));
  const intents: string[] = [];
  const payments = vi.fn(() => ({
    mode: 'test' as const,
    paymentIntents: {
      retrieve: (id: string) => {
        intents.push(id);
        return Promise.resolve({
          id,
          status: 'succeeded',
          amount: 1900,
          currency: 'usd',
          livemode: false,
          created: 1_700_000_000,
          customer: 'cus_test_1',
          metadata: { firebaseUid: 'user_test_1' },
        });
      },
    },
  }));
  const database = vi.fn(() => db);
  const deps = {
    database,
    sessions: sessions as never,
    subscriptions: subscriptions as never,
    payments: payments as never,
    log: (entry: unknown) => logs.push(entry),
  };
  return { db, read, fetched, intents, logs, database, sessions, payments, deps };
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

describe('the confirm callable of the kit', () => {
  it('stores the subscription of a completed session of the signed-in user and answers its id', async () => {
    stub();
    const { deps, fetched, db } = await setup();
    const answer = await answerConfirm(request({ sessionId: 'cs_test_1', uid: 'other' }), deps);
    expect(answer).toEqual({ subscriptionId: 'sub_test_0001' });
    expect(fetched).toEqual(['sub_test_0001']);
    await expect(
      createFirestoreSubscriptionStore(db).storedUser?.('sub_test_0001'),
    ).resolves.toMatchObject({ uid: 'user_test_1' });
  });

  it('refuses a caller who is not signed in before it reads a setting or opens the database', async () => {
    stub({ STRIPE_API_KEY: undefined });
    const { deps, database, sessions, logs } = await setup();
    expect(await refusal(answerConfirm(request({ sessionId: 'cs_test_1' }, null), deps))).toEqual([
      'unauthenticated',
      'unauthenticated',
      undefined,
    ]);
    expect(database).not.toHaveBeenCalled();
    expect(sessions).not.toHaveBeenCalled();
    expect(logs).toEqual([]);
  });

  it("answers a fixed code, with no message of its own, for a session that is not the user's", async () => {
    stub();
    const { deps, fetched } = await setup({ customer: 'cus_other' });
    expect(await refusal(answerConfirm(request({ sessionId: 'cs_test_1' }), deps))).toEqual([
      'failed-precondition',
      'session_not_found',
      undefined,
    ]);
    expect(fetched).toEqual([]);
  });

  it('refuses a one-off payment session as not a subscription, which is the default', async () => {
    stub();
    const { deps } = await setup({ mode: 'payment', subscription: null });
    expect(await refusal(answerConfirm(request({ sessionId: 'cs_test_1' }), deps))).toEqual([
      'failed-precondition',
      'not_a_subscription',
      undefined,
    ]);
  });

  it.each([undefined, 'off', ''])(
    'still refuses a payment session as not a subscription, and builds no payment client, when CONFIRM_PAYMENTS is %j',
    async (value) => {
      stub({ CONFIRM_PAYMENTS: value });
      const { deps, payments, intents } = await setup({
        mode: 'payment',
        subscription: null,
        payment_intent: 'pi_test_0001',
      });
      expect(await refusal(answerConfirm(request({ sessionId: 'cs_test_1' }), deps))).toEqual([
        'failed-precondition',
        'not_a_subscription',
        undefined,
      ]);
      expect(payments).not.toHaveBeenCalled();
      expect(intents).toEqual([]);
    },
  );

  it('stores the payment of a completed payment session and answers its id when CONFIRM_PAYMENTS is on', async () => {
    stub({ CONFIRM_PAYMENTS: 'on' });
    const { deps, db, intents } = await setup({
      mode: 'payment',
      subscription: null,
      payment_intent: 'pi_test_0001',
    });
    await expect(answerConfirm(request({ sessionId: 'cs_test_1' }), deps)).resolves.toEqual({
      paymentId: 'pi_test_0001',
    });
    expect(intents).toEqual(['pi_test_0001']);
    expect(db.docs.has('stripePayments/pi_test_0001')).toBe(true);
  });

  it('still answers a subscription session with its id when CONFIRM_PAYMENTS is on', async () => {
    stub({ CONFIRM_PAYMENTS: 'on' });
    const { deps } = await setup();
    await expect(answerConfirm(request({ sessionId: 'cs_test_1' }), deps)).resolves.toEqual({
      subscriptionId: 'sub_test_0001',
    });
  });

  it('answers misconfigured, naming the setting only in the log, when CONFIRM_PAYMENTS is wrong', async () => {
    stub({ CONFIRM_PAYMENTS: 'yes' });
    const { deps, logs } = await setup();
    expect(await refusal(answerConfirm(request({ sessionId: 'cs_test_1' }), deps))).toEqual([
      'failed-precondition',
      'misconfigured',
      undefined,
    ]);
    expect(logs).toContainEqual({ code: 'misconfigured', setting: 'CONFIRM_PAYMENTS' });
  });

  it('refuses a request with no valid session id', async () => {
    stub();
    const { deps } = await setup();
    expect(await refusal(answerConfirm(request({ sessionId: 'nope' }), deps))).toEqual([
      'invalid-argument',
      'invalid_request',
      undefined,
    ]);
  });

  it('answers misconfigured, naming the setting only in the log, when the erasure key is missing', async () => {
    stub({ ERASED_MARK_KEY: undefined });
    const { deps, logs } = await setup();
    expect(await refusal(answerConfirm(request({ sessionId: 'cs_test_1' }), deps))).toEqual([
      'failed-precondition',
      'misconfigured',
      undefined,
    ]);
    expect(logs).toContainEqual({ code: 'misconfigured', setting: 'ERASED_MARK_KEY' });
  });

  it('refuses a call without App Check when App Check is on', async () => {
    stub({ ENFORCE_APP_CHECK: 'on' });
    const { deps, logs } = await setup();
    expect(await refusal(answerConfirm(request({ sessionId: 'cs_test_1' }), deps))).toEqual([
      'unauthenticated',
      'unauthenticated',
      undefined,
    ]);
    expect(logs).toContainEqual({ code: 'app_check_refused' });
  });
});
