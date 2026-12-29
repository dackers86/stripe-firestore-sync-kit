import { describe, expect, it, vi } from 'vitest';
import { groupTrial } from '../src/checkout/group-trials.js';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import { createMemoryErasedStore } from '../src/erasure/erased-memory-store.js';
import { createSessionHandlers } from '../src/payments/session-handlers.js';
import type { WebhookEvent } from '../src/webhook/handler.js';

const A = 'price_a';
const B = 'price_b';
const C = 'price_c';
const UID = 'user_1';

describe('the claim of a group of prices', () => {
  it('is all or nothing: a claim stored for one price refuses it and leaves nothing taken', async () => {
    const trials = createMemoryTrialStore();
    await trials.claim(UID, C, 'earlier');
    expect(await groupTrial(trials, UID, A, [B, C]).claim('mine')).toBe(false);
    expect(await trials.claim(UID, A, 'x')).toBe(true);
    expect(await trials.claim(UID, B, 'y')).toBe(true);
    expect(await trials.claim(UID, C, 'z')).toBe(false);
  });

  it('gives back what it took when the store fails part way', async () => {
    const trials = createMemoryTrialStore();
    const failing = {
      claim: (uid: string, id: string, claimId: string) =>
        id === C ? Promise.reject(new Error('down')) : trials.claim(uid, id, claimId),
      releaseClaim: trials.releaseClaim.bind(trials),
    };
    await expect(groupTrial(failing, UID, A, [B, C]).claim('mine')).rejects.toThrow('down');
    expect(await trials.claim(UID, A, 'x')).toBe(true);
    expect(await trials.claim(UID, B, 'y')).toBe(true);
  });

  it('releases every price of the group, and only the claim with that id', async () => {
    const trials = createMemoryTrialStore();
    const group = groupTrial(trials, UID, A, [B]);
    await group.claim('mine');
    await group.release('other');
    expect(await trials.claim(UID, A, 'x')).toBe(false);
    await group.release('mine');
    expect(await trials.claim(UID, A, 'x')).toBe(true);
    expect(await trials.claim(UID, B, 'y')).toBe(true);
  });
});

describe('an expired session gives back the trial of the whole group', () => {
  const event = {
    id: 'evt_1',
    type: 'checkout.session.expired',
    data: { object: { id: 'cs_test_1' } },
  } as unknown as WebhookEvent;

  async function expire(priceGroups?: Record<string, string[]>) {
    const trials = createMemoryTrialStore();
    await groupTrial(trials, UID, A, [B]).claim('mine');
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
                metadata: { firebaseUid: UID, trialPriceId: A, trialClaimId: 'mine' },
              }),
          },
        },
      },
      sessions: {
        revision: () => Promise.resolve('absent'),
        apply: vi.fn(() => Promise.resolve('written')),
      } as never,
      erased: createMemoryErasedStore(),
      trials,
      ...(priceGroups === undefined ? {} : { priceGroups }),
    });
    await registry['checkout.session.expired']?.(event);
    return trials;
  }

  it('frees every price of the group when the groups are given', async () => {
    const trials = await expire({ plan: [A, B] });
    expect(await trials.claim(UID, A, 'x')).toBe(true);
    expect(await trials.claim(UID, B, 'y')).toBe(true);
  });

  it('frees the price of the session only without groups', async () => {
    const trials = await expire();
    expect(await trials.claim(UID, A, 'x')).toBe(true);
    expect(await trials.claim(UID, B, 'y')).toBe(false);
  });
});
