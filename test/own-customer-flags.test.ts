import { describe, expect, it, vi } from 'vitest';
import { createFlagHandlers } from '../src/payments/flag-handlers.js';
import { createSessionHandlers } from '../src/payments/session-handlers.js';
import { EventWaitError } from '../src/webhook/wait.js';
import type { WebhookEvent } from '../src/webhook/handler.js';

const OWN = { app: 'mine' };
const DAY = 24 * 3600;
const NOW = 100 * DAY * 1000;
const event = (type: string, object: Record<string, unknown>) =>
  ({ id: 'evt_1', type, data: { object } }) as unknown as WebhookEvent;

function customers(app: string) {
  return {
    retrieve: vi.fn((id: string) => Promise.resolve({ id, metadata: { app } })),
  };
}

const flagStore = (answer: 'written' | 'missing') => ({
  revision: vi.fn(() => Promise.resolve({ refund: 'r', dispute: 'd' })),
  applyFlags: vi.fn(() => Promise.resolve(answer)),
});

interface Rig {
  readonly app: string;
  readonly ageDays?: number;
  readonly uid?: string | null;
  readonly recorded?: boolean;
}

function flagRig({ app, ageDays = 1, uid = 'user_1', recorded = false }: Rig) {
  const flags = flagStore(recorded ? 'written' : 'missing');
  const invoiceFlags = flagStore('missing');
  const payments = {
    revision: vi.fn(() => Promise.resolve('r')),
    apply: vi.fn(() => Promise.resolve('written' as const)),
  };
  const c = customers(app);
  const created = NOW / 1000 - ageDays * DAY;
  const handlers = createFlagHandlers({
    stripe: {
      charges: {
        retrieve: () =>
          Promise.resolve({
            id: 'ch_1',
            payment_intent: 'pi_1',
            created,
            amount: 100,
            amount_refunded: 100,
            refunded: true,
            livemode: false,
          }),
      },
      disputes: { retrieve: () => Promise.reject(new Error('not used')) },
      paymentIntents: {
        retrieve: () =>
          Promise.resolve({
            id: 'pi_1',
            status: 'succeeded',
            amount: 100,
            currency: 'gbp',
            livemode: false,
            created,
            customer: 'cus_1',
            metadata: uid === null ? {} : { firebaseUid: uid },
          }),
      },
      invoices: {
        forPayment: () =>
          Promise.resolve({
            id: 'in_1',
            livemode: false,
            customer: 'cus_1',
            subscription_metadata: { firebaseUid: 'user_1' },
          }),
      },
      customers: c,
    },
    flags,
    invoiceFlags,
    payments,
    erased: false,
    now: () => NOW,
    customerMetadata: OWN,
  } as never);
  const run = () => handlers['charge.refunded']?.(event('charge.refunded', { id: 'ch_1' }));
  return { run, flags, invoiceFlags, payments, c };
}

describe('customerMetadata in the refund and dispute handlers', () => {
  it.each([1, 8])("skips another app's payment that is %i days old", async (ageDays) => {
    const rig = flagRig({ app: 'other', ageDays });
    await expect(rig.run()).resolves.toEqual({ skipped: 'not_own_customer' });
    expect(rig.payments.apply).not.toHaveBeenCalled();
  });

  it('waits for an own payment that has no document yet', async () => {
    const rig = flagRig({ app: 'mine' });
    await expect(rig.run()).rejects.toBeInstanceOf(EventWaitError);
  });

  it('writes an own payment that is still missing after a week', async () => {
    const rig = flagRig({ app: 'mine', ageDays: 8 });
    await expect(rig.run()).rejects.toBeInstanceOf(EventWaitError);
    expect(rig.payments.apply).toHaveBeenCalledOnce();
  });

  it('flags a recorded payment without reading the customer', async () => {
    const rig = flagRig({ app: 'other', recorded: true });
    await expect(rig.run()).resolves.toBeUndefined();
    expect(rig.c.retrieve).not.toHaveBeenCalled();
  });

  it.each([1, 8])("skips another app's invoice payment that is %i days old", async (ageDays) => {
    const rig = flagRig({ app: 'other', ageDays, uid: null });
    await expect(rig.run()).resolves.toEqual({ skipped: 'not_own_customer' });
  });

  it('waits for an own invoice that has no document yet', async () => {
    const rig = flagRig({ app: 'mine', uid: null });
    await expect(rig.run()).rejects.toBeInstanceOf(EventWaitError);
  });
});

interface SessionRig {
  readonly claimId?: string;
  readonly erasedUser?: boolean;
  readonly deleted?: boolean;
}

function sessionRig(
  app: string,
  { claimId, erasedUser = false, deleted = false }: SessionRig = {},
) {
  const sessions = {
    revision: vi.fn(() => Promise.resolve('r')),
    apply: vi.fn(() => Promise.resolve('written' as const)),
  };
  const trials = { releaseClaim: vi.fn(() => Promise.resolve()) };
  const handlers = createSessionHandlers({
    stripe: {
      checkout: {
        sessions: {
          retrieve: () =>
            Promise.resolve({
              id: 'cs_1',
              status: 'expired',
              mode: 'subscription',
              livemode: false,
              created: 1,
              expires_at: 2,
              customer: 'cus_1',
              metadata: {
                firebaseUid: 'user_1',
                trialPriceId: 'price_1',
                ...(claimId === undefined ? {} : { trialClaimId: claimId }),
              },
            }),
        },
      },
      customers: deleted
        ? { retrieve: (id: string) => Promise.resolve({ id, deleted: true }) }
        : customers(app),
    },
    sessions,
    trials,
    erased: erasedUser ? { isErased: () => Promise.resolve(true) } : false,
    customerMetadata: OWN,
  } as never);
  const run = () =>
    handlers['checkout.session.expired']?.(event('checkout.session.expired', { id: 'cs_1' }));
  return { run, sessions, trials };
}

describe('customerMetadata in the session handlers', () => {
  it("skips another app's session, writes nothing and releases no claim without a claim id", async () => {
    const rig = sessionRig('other');
    await expect(rig.run()).resolves.toEqual({ skipped: 'not_own_customer' });
    expect(rig.sessions.apply).not.toHaveBeenCalled();
    expect(rig.trials.releaseClaim).not.toHaveBeenCalled();
  });

  it.each([
    ['lacks the entries', { claimId: 'claim_1' }],
    ['is deleted', { claimId: 'claim_1', deleted: true }],
  ])('gives back the claim of an expired session whose customer %s', async (_, given) => {
    const rig = sessionRig('other', given);
    await expect(rig.run()).resolves.toEqual({ skipped: 'not_own_customer' });
    expect(rig.sessions.apply).not.toHaveBeenCalled();
    expect(rig.trials.releaseClaim).toHaveBeenCalledExactlyOnceWith('user_1', 'price_1', 'claim_1');
  });

  it.each([
    ['an empty claim id', { claimId: '' }],
    ['an erased user', { claimId: 'claim_1', erasedUser: true }],
  ])('releases nothing for a skipped session with %s', async (_, given) => {
    const rig = sessionRig('other', given);
    await expect(rig.run()).resolves.toEqual({ skipped: 'not_own_customer' });
    expect(rig.trials.releaseClaim).not.toHaveBeenCalled();
  });

  it('records an own session and releases its claim', async () => {
    const rig = sessionRig('mine');
    await expect(rig.run()).resolves.toBeUndefined();
    expect(rig.sessions.apply).toHaveBeenCalledOnce();
    expect(rig.trials.releaseClaim).toHaveBeenCalledOnce();
  });
});
