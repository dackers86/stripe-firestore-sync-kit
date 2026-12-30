import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  createCheckoutConfirmation,
  type ConfirmCheckoutLogEntry,
  type ConfirmCheckoutOrPaymentResult,
  type ConfirmCheckoutOptions,
  type ConfirmPaymentOptions,
} from '../src/checkout/confirm-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryErasedStore } from '../src/erasure/erased-memory-store.js';
import type {
  NoCostSessionObject,
  PaymentIntentObject,
  PaymentState,
  SessionObject,
} from '../src/payments/types.js';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import type { SubscriptionSnapshot } from '../src/subscriptions/types.js';

const session = (over: Partial<SessionObject> = {}): SessionObject => ({
  id: 'cs_test_1',
  status: 'complete',
  mode: 'subscription',
  livemode: false,
  created: 1_700_000_000,
  expires_at: 1_700_086_400,
  metadata: { firebaseUid: 'user_1' },
  customer: 'cus_test_1',
  subscription: 'sub_test_0001',
  ...over,
});

const snapshot = (over: Partial<SubscriptionSnapshot> = {}): SubscriptionSnapshot => ({
  id: 'sub_test_0001',
  customerId: 'cus_test_1',
  uid: 'user_1',
  status: 'active',
  priceIds: ['price_test_1'],
  currentPeriodEnd: 1_800_000_000,
  cancelAtPeriodEnd: false,
  livemode: false,
  ...over,
});

interface Setup {
  session?: () => Promise<SessionObject>;
  subscription?: () => Promise<SubscriptionSnapshot | null>;
  afterWrite?: (uid: string) => Promise<void>;
}

async function setup(given: Setup = {}) {
  const read: string[] = [];
  const fetched: string[] = [];
  const hooked: string[] = [];
  const logs: ConfirmCheckoutLogEntry[] = [];
  const customers = createMemoryCustomerStore();
  await customers.putIfAbsent('user_1', 'cus_test_1');
  await customers.putIfAbsent('user_2', 'cus_test_2');
  const subscriptions = createMemorySubscriptionStore();
  const erased = createMemoryErasedStore();
  const options: ConfirmCheckoutOptions = {
    stripe: {
      checkout: {
        sessions: {
          retrieve: (id) => {
            read.push(id);
            return (given.session ?? (() => Promise.resolve(session())))();
          },
        },
      },
    },
    customers,
    sync: {
      erased,
      store: subscriptions,
      source: {
        retrieve: (id) => {
          fetched.push(id);
          return (given.subscription ?? (() => Promise.resolve(snapshot())))();
        },
      },
      afterWrite: async (stored) => {
        hooked.push(stored.uid);
        await given.afterWrite?.(stored.uid);
      },
    },
    log: (entry) => logs.push(entry),
  };
  const confirm = createCheckoutConfirmation(options);
  return { confirm, options, read, fetched, hooked, logs, subscriptions, erased };
}

const ask = { uid: 'user_1', sessionId: 'cs_test_1' };

describe('createCheckoutConfirmation', () => {
  it('stores the subscription the session names and runs the hook before it answers', async () => {
    const { confirm, fetched, hooked, logs, subscriptions } = await setup();
    await expect(confirm(ask)).resolves.toEqual({ ok: true, subscriptionId: 'sub_test_0001' });
    expect(fetched).toEqual(['sub_test_0001']);
    expect(hooked).toEqual(['user_1']);
    await expect(subscriptions.storedUser?.('sub_test_0001')).resolves.toMatchObject({
      uid: 'user_1',
    });
    expect(logs).toEqual([{ code: 'session_confirmed' }]);
  });

  it('refuses a session of another customer, as it refuses one that does not exist', async () => {
    const { confirm, fetched } = await setup();
    await expect(confirm({ ...ask, uid: 'user_2' })).resolves.toEqual({
      ok: false,
      code: 'session_not_found',
    });
    expect(fetched).toEqual([]);
  });

  it('never matches a session without a customer, whatever its email or metadata say', async () => {
    const { confirm, fetched } = await setup({
      session: () => Promise.resolve(session({ customer: null })),
    });
    await expect(confirm(ask)).resolves.toEqual({ ok: false, code: 'session_not_found' });
    expect(fetched).toEqual([]);
  });

  it('refuses a user with no customer without asking Stripe', async () => {
    const { confirm, read } = await setup();
    await expect(confirm({ ...ask, uid: 'user_3' })).resolves.toEqual({
      ok: false,
      code: 'session_not_found',
    });
    expect(read).toEqual([]);
  });

  it('answers session_not_found when Stripe has no such session', async () => {
    const missing = Object.assign(new Error('missing'), {
      statusCode: 404,
      code: 'resource_missing',
    });
    const { confirm } = await setup({ session: () => Promise.reject(missing) });
    await expect(confirm(ask)).resolves.toEqual({ ok: false, code: 'session_not_found' });
  });

  it('refuses a caller who is not signed in and a value that is no session id', async () => {
    const { confirm, read } = await setup();
    await expect(confirm({ ...ask, uid: undefined })).resolves.toEqual({
      ok: false,
      code: 'unauthenticated',
    });
    for (const sessionId of [undefined, 7, '', 'sub_test_1', 'cs_test_1/../x']) {
      await expect(confirm({ ...ask, sessionId })).resolves.toEqual({
        ok: false,
        code: 'invalid_request',
      });
    }
    expect(read).toEqual([]);
  });

  it.each([
    [{ status: 'open' }, 'session_not_complete'],
    [{ status: 'expired' }, 'session_not_complete'],
    [{ mode: 'payment', subscription: null }, 'not_a_subscription'],
    [{ subscription: null }, 'not_a_subscription'],
    [{ id: 'cs_test_other' }, 'session_not_found'],
    [{ livemode: true }, 'live_mode_refused'],
  ])('refuses the session %o with %s', async (over, code) => {
    const { confirm, fetched } = await setup({ session: () => Promise.resolve(session(over)) });
    await expect(confirm(ask)).resolves.toEqual({ ok: false, code });
    expect(fetched).toEqual([]);
  });

  it('refuses an erased user before Stripe is asked', async () => {
    const { confirm, read, erased } = await setup();
    await erased.mark('user_1');
    await expect(confirm(ask)).resolves.toEqual({ ok: false, code: 'user_erased' });
    expect(read).toEqual([]);
  });

  it('does not answer confirmed when the subscription could not be stored for a user', async () => {
    const { confirm } = await setup({ subscription: () => Promise.resolve(null) });
    await expect(confirm(ask)).resolves.toEqual({ ok: false, code: 'not_synced' });
  });

  describe('when the record keeps changing while it is written (the webhook writes it at the same time)', () => {
    /** A store whose every write finds the record changed, as the writer that wins each round stores it. */
    const alwaysConflicting = (
      under: ReturnType<typeof createMemorySubscriptionStore>,
      stored: SubscriptionSnapshot,
    ) => ({
      ...under,
      upsert: async (...args: Parameters<typeof under.upsert>) => {
        await under.upsert({ ...stored, uid: stored.uid ?? 'user_1' }, args[1], args[2]);
        return 'conflict' as const;
      },
    });
    const conflicting = async (stored: SubscriptionSnapshot, noRead = false) => {
      const t = await setup();
      const store = alwaysConflicting(t.subscriptions, stored);
      const unreadable: Partial<typeof store> = { ...store };
      delete unreadable.storedUser;
      const sync = { ...t.options.sync, store: noRead ? (unreadable as typeof store) : store };
      return { ...t, confirm: createCheckoutConfirmation({ ...t.options, sync }) };
    };

    it('answers ok when the stored record belongs to the user, instead of a failure for a stored purchase', async () => {
      const { confirm } = await conflicting(snapshot());
      await expect(confirm(ask)).resolves.toEqual({ ok: true, subscriptionId: 'sub_test_0001' });
    }, 20_000);

    it('keeps the failure when the stored record is for another user or customer', async () => {
      for (const over of [{ uid: 'user_2' }, { customerId: 'cus_test_2' }]) {
        const { confirm } = await conflicting(snapshot(over));
        await expect(confirm(ask)).resolves.toEqual({ ok: false, code: 'upstream_error' });
      }
    }, 20_000);

    it('keeps the failure when the store cannot say who holds the record, or an erased user asks', async () => {
      const blind = await conflicting(snapshot(), true);
      await expect(blind.confirm(ask)).resolves.toEqual({ ok: false, code: 'upstream_error' });
      const erasedOne = await conflicting(snapshot());
      await erasedOne.erased.mark('user_1');
      await expect(erasedOne.confirm(ask)).resolves.toEqual({ ok: false, code: 'user_erased' });
    }, 20_000);
  });

  it('answers upstream_error when the hook fails, so that the app can try again', async () => {
    const { confirm } = await setup({ afterWrite: () => Promise.reject(new Error('no')) });
    await expect(confirm(ask)).resolves.toEqual({ ok: false, code: 'upstream_error' });
  });

  it('says when Stripe rejects the call for good, and logs no message', async () => {
    const rejected = Object.assign(new Error('secret text'), { statusCode: 403 });
    const { confirm, logs } = await setup({ session: () => Promise.reject(rejected) });
    await expect(confirm(ask)).resolves.toEqual({ ok: false, code: 'upstream_rejected' });
    expect(JSON.stringify(logs)).not.toContain('secret text');
  });

  it('checks its parts when it is created', async () => {
    const { options } = await setup();
    const build = (over: object) => () => createCheckoutConfirmation({ ...options, ...over });
    expect(build({ stripe: {} })).toThrow('checkout.sessions.retrieve');
    expect(build({ customers: {} })).toThrow('get');
    expect(build({ sync: { ...options.sync, source: {} } })).toThrow('retrieve');
    expect(build({ sync: { ...options.sync, erased: undefined } })).toThrow('erased');
  });
});

describe('createCheckoutConfirmation with a one-off payment session', () => {
  const intent = (over: Partial<PaymentIntentObject> = {}): PaymentIntentObject => ({
    id: 'pi_test_0001',
    status: 'succeeded',
    amount: 1900,
    currency: 'usd',
    livemode: false,
    created: 1_700_000_000,
    customer: 'cus_test_1',
    metadata: { firebaseUid: 'user_1' },
    ...over,
  });
  const paid = (over: Partial<SessionObject> = {}) =>
    session({ mode: 'payment', subscription: null, payment_intent: 'pi_test_0001', ...over });

  async function paymentSetup(
    given: { intent?: PaymentIntentObject; session?: SessionObject } = {},
  ) {
    const base = await setup({ session: () => Promise.resolve(given.session ?? paid()) });
    const written = new Map<string, PaymentState>();
    const fetched: string[] = [];
    const payments: ConfirmPaymentOptions = {
      stripe: {
        paymentIntents: {
          retrieve: (id) => {
            fetched.push(id);
            return Promise.resolve(given.intent ?? intent());
          },
        },
      },
      payments: {
        revision: () => Promise.resolve('r0'),
        apply: (id, state) => {
          written.set(id, state);
          return Promise.resolve('written');
        },
      },
      now: () => 1_700_000_500_000,
    };
    return { ...base, payments, written, fetched: fetched, subscriptionsFetched: base.fetched };
  }

  it('answers not_a_subscription for a payment session unless the option is given', async () => {
    const { confirm, subscriptionsFetched } = await paymentSetup();
    await expect(confirm(ask)).resolves.toEqual({ ok: false, code: 'not_a_subscription' });
    expect(subscriptionsFetched).toEqual([]);
  });

  it('stores the payment of a completed payment session of the user, from what Stripe says now', async () => {
    const { options, payments, written, fetched, logs } = await paymentSetup();
    const confirm = createCheckoutConfirmation({ ...options, payments });
    await expect(confirm(ask)).resolves.toEqual({ ok: true, paymentId: 'pi_test_0001' });
    expect(fetched).toEqual(['pi_test_0001']);
    expect(written.get('pi_test_0001')).toMatchObject({
      status: 'succeeded',
      amount: 1900,
      currency: 'usd',
      firebaseUid: 'user_1',
    });
    expect(logs).toEqual([{ code: 'session_confirmed' }]);
  });

  it('refuses a payment that belongs to another user and writes nothing', async () => {
    const { options, payments, written } = await paymentSetup({
      intent: intent({ metadata: { firebaseUid: 'user_2' } }),
    });
    const confirm = createCheckoutConfirmation({ ...options, payments });
    await expect(confirm(ask)).resolves.toEqual({ ok: false, code: 'session_not_found' });
    expect(written.size).toBe(0);
  });

  it('refuses a payment of the other mode and writes nothing', async () => {
    const { options, payments, written } = await paymentSetup({
      intent: intent({ livemode: true }),
    });
    const confirm = createCheckoutConfirmation({ ...options, payments });
    await expect(confirm(ask)).resolves.toEqual({ ok: false, code: 'live_mode_refused' });
    expect(written.size).toBe(0);
  });

  it('refuses a session of another customer before it reads the payment', async () => {
    const { options, payments, fetched } = await paymentSetup({
      session: paid({ customer: 'cus_other' }),
    });
    const confirm = createCheckoutConfirmation({ ...options, payments });
    await expect(confirm(ask)).resolves.toEqual({ ok: false, code: 'session_not_found' });
    expect(fetched).toEqual([]);
  });

  it('answers not_synced for a completed payment session with no PaymentIntent, and not_complete for an open one', async () => {
    const none = await paymentSetup({ session: paid({ payment_intent: null }) });
    await expect(
      createCheckoutConfirmation({ ...none.options, payments: none.payments })(ask),
    ).resolves.toEqual({ ok: false, code: 'not_synced' });
    const open = await paymentSetup({ session: paid({ status: 'open' }) });
    await expect(
      createCheckoutConfirmation({ ...open.options, payments: open.payments })(ask),
    ).resolves.toEqual({ ok: false, code: 'session_not_complete' });
  });

  describe('an order with nothing to pay', () => {
    const free = (over: Partial<NoCostSessionObject> = {}): NoCostSessionObject => ({
      id: 'cs_test_1',
      status: 'complete',
      payment_status: 'no_payment_required',
      payment_intent: null,
      amount_total: 0,
      currency: 'usd',
      livemode: false,
      created: 1_700_000_000,
      customer: 'cus_test_1',
      metadata: { firebaseUid: 'user_1' },
      ...over,
    });
    async function freeSetup(fetchedSession: NoCostSessionObject | null = free()) {
      const set = await paymentSetup({ session: paid({ payment_intent: null }) });
      const fetched: string[] = [];
      const payments: ConfirmPaymentOptions = {
        ...set.payments,
        stripe: {
          ...set.payments.stripe,
          ...(fetchedSession === null
            ? {}
            : {
                noCostSessions: {
                  retrieve: (id: string) => {
                    fetched.push(id);
                    return Promise.resolve(fetchedSession);
                  },
                },
              }),
        },
      };
      return { ...set, payments, fetched };
    }

    it('stores the record the webhook writes, under the session id, and answers ok', async () => {
      const { options, payments, written, fetched, logs } = await freeSetup();
      const answer = await createCheckoutConfirmation({ ...options, payments })(ask);
      expect(answer).toEqual({ ok: true, paymentId: 'cs_test_1' });
      expect(fetched).toEqual(['cs_test_1']);
      expect(written.get('cs_test_1')).toEqual({
        status: 'succeeded',
        amount: 0,
        currency: 'usd',
        firebaseUid: 'user_1',
        customerId: 'cus_test_1',
        created: 1_700_000_000,
        observedAt: 1_700_000_500_000,
        failureCode: null,
      });
      expect(logs).toEqual([{ code: 'session_confirmed' }]);
    });

    it('refuses a session with no user id, or with another user id, and writes nothing', async () => {
      for (const metadata of [null, {}, { firebaseUid: 'user_2' }]) {
        const { options, payments, written } = await freeSetup(free({ metadata }));
        await expect(createCheckoutConfirmation({ ...options, payments })(ask)).resolves.toEqual({
          ok: false,
          code: 'session_not_found',
        });
        expect(written.size).toBe(0);
      }
    });

    it('stays not_synced when the payment client cannot fetch a session', async () => {
      const { options, payments, written } = await freeSetup(null);
      await expect(createCheckoutConfirmation({ ...options, payments })(ask)).resolves.toEqual({
        ok: false,
        code: 'not_synced',
      });
      expect(written.size).toBe(0);
    });

    it.each([
      ['something still to pay', { amount_total: 500, payment_status: 'unpaid' }],
      ['a PaymentIntent', { payment_intent: 'pi_test_0001' }],
      ['not complete', { status: 'open' }],
    ])('writes nothing when the fetched session has %s', async (_name, over) => {
      const { options, payments, written } = await freeSetup(free(over));
      await expect(createCheckoutConfirmation({ ...options, payments })(ask)).resolves.toEqual({
        ok: false,
        code: 'not_synced',
      });
      expect(written.size).toBe(0);
    });

    it('refuses a session of the other mode or of another customer, and writes nothing', async () => {
      const live = await freeSetup(free({ livemode: true }));
      await expect(
        createCheckoutConfirmation({ ...live.options, payments: live.payments })(ask),
      ).resolves.toMatchObject({ ok: false });
      const other = await freeSetup(free({ customer: 'cus_test_2' }));
      await expect(
        createCheckoutConfirmation({ ...other.options, payments: other.payments })(ask),
      ).resolves.toEqual({ ok: false, code: 'session_not_found' });
      expect(live.written.size + other.written.size).toBe(0);
    });

    it('refuses an erased user and writes nothing', async () => {
      const { options, payments, written, erased } = await freeSetup();
      await erased.mark('user_1');
      await expect(createCheckoutConfirmation({ ...options, payments })(ask)).resolves.toEqual({
        ok: false,
        code: 'user_erased',
      });
      expect(written.size).toBe(0);
    });
  });

  it('still confirms a subscription session when the option is given', async () => {
    const base = await setup();
    const { payments } = await paymentSetup();
    await expect(createCheckoutConfirmation({ ...base.options, payments })(ask)).resolves.toEqual({
      ok: true,
      subscriptionId: 'sub_test_0001',
    });
  });

  it('refuses a payment client of the other mode at creation, and a client without the call', async () => {
    const { options, payments } = await paymentSetup();
    expect(() =>
      createCheckoutConfirmation({
        ...options,
        payments: { ...payments, stripe: Object.assign({ ...payments.stripe }, { mode: 'live' }) },
      }),
    ).toThrow(TypeError);
    expect(() =>
      createCheckoutConfirmation({
        ...options,
        payments: { ...payments, stripe: {} as never },
      }),
    ).toThrow(TypeError);
  });

  it('refuses a user who is erased after the payment was fetched, and writes nothing', async () => {
    const { options, payments, written, erased } = await paymentSetup();
    const confirm = createCheckoutConfirmation({
      ...options,
      payments: {
        ...payments,
        stripe: {
          paymentIntents: {
            retrieve: async (id: string) => {
              const found = await payments.stripe.paymentIntents.retrieve(id);
              await erased.mark('user_1');
              return found;
            },
          },
        },
      },
    });
    await expect(confirm(ask)).resolves.toEqual({ ok: false, code: 'user_erased' });
    expect(written.size).toBe(0);
  });

  it('refuses a user who is erased while the payment is written, so the answer is not ok', async () => {
    const { options, payments, erased } = await paymentSetup();
    const confirm = createCheckoutConfirmation({
      ...options,
      payments: {
        ...payments,
        payments: {
          ...payments.payments,
          apply: async (id, state, revision) => {
            const written = await payments.payments.apply(id, state, revision);
            await erased.mark('user_1');
            return written;
          },
        },
      },
    });
    await expect(confirm(ask)).resolves.toEqual({ ok: false, code: 'user_erased' });
  });

  it('gives a payments value that may be undefined an answer type that holds a payment', async () => {
    const { options, payments } = await paymentSetup();
    const maybe: ConfirmPaymentOptions | undefined = Math.random() < 2 ? payments : undefined;
    const confirm = createCheckoutConfirmation({ ...options, payments: maybe });
    const result = await confirm(ask);
    expectTypeOf(result).toEqualTypeOf<ConfirmCheckoutOrPaymentResult>();
    expect(result).toEqual({ ok: true, paymentId: 'pi_test_0001' });
  });
});
