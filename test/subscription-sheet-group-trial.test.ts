import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import { PRICE_RECURRING } from './support/fake-subscription-sheet-stripe.js';
import { PRICE, UID, setupSheet } from './support/subscription-sheet-setup.js';

const OTHER = 'price_recurring2';

describe('createSubscriptionSheet: prices held as one', () => {
  const build = (priceGroups?: Record<string, string[]>) => {
    const trials = createMemoryTrialStore();
    const t = setupSheet(
      { prices: { [PRICE]: PRICE_RECURRING, [OTHER]: { ...PRICE_RECURRING, id: OTHER } } },
      {
        prices: { [PRICE]: 'subscription', [OTHER]: 'subscription' },
        trialDays: { [PRICE]: 14, [OTHER]: 14 },
        trials,
        ...(priceGroups === undefined ? {} : { priceGroups }),
      },
    );
    return { ...t, trials };
  };

  it('gives one trial for the group: the other price of it has none', async () => {
    const t = build({ plan: [PRICE, OTHER] });
    await t.sheet({ uid: UID, priceId: PRICE });
    expect(t.fake.createCalls[0]?.params.trial_period_days).toBe(14);
    t.fake.setStatus('sub_fake1', 'canceled');
    t.clock.ms += 60 * 60 * 1000;
    await t.sheet({ uid: UID, priceId: OTHER });
    expect(t.fake.createCalls[1]?.params).not.toHaveProperty('trial_period_days');
  });

  it('honours a claim already stored for another price of the group', async () => {
    const t = build({ plan: [PRICE, OTHER] });
    await t.trials.claim(UID, OTHER, 'earlier');
    await t.sheet({ uid: UID, priceId: PRICE });
    expect(t.fake.createCalls[0]?.params).not.toHaveProperty('trial_period_days');
  });

  it('keeps a trial per price without groups', async () => {
    const t = build();
    await t.sheet({ uid: UID, priceId: PRICE });
    t.fake.setStatus('sub_fake1', 'canceled');
    t.clock.ms += 60 * 60 * 1000;
    await t.sheet({ uid: UID, priceId: OTHER });
    expect(t.fake.createCalls[1]?.params.trial_period_days).toBe(14);
  });

  it('refuses a malformed group when it is configured', () => {
    expect(() => build({ plan: [PRICE] })).toThrow(TypeError);
  });
});

describe('the guide on the payment sheet and price groups', () => {
  it('says the sheet uses priceGroups for the trial only', () => {
    const guide = readFileSync('docs/installation-guide.md', 'utf8');
    expect(guide).toContain('takes `priceGroups` for the trial only');
    expect(guide).not.toContain('takes the same `priceGroups` option and the same rule');
  });
});
