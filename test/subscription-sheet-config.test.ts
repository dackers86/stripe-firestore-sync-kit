import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryTrialStore } from '../src/checkout/memory-trial-store.js';
import {
  defineSubscriptionSheetConfig,
  type SubscriptionSheetConfigInput,
} from '../src/payment-sheet/create-subscription-sheet.js';
import { createFakeSubscriptionSheetStripe } from './support/fake-subscription-sheet-stripe.js';
import { PRICE } from './support/subscription-sheet-setup.js';

describe('defineSubscriptionSheetConfig', () => {
  const base = (): SubscriptionSheetConfigInput => ({
    stripe: createFakeSubscriptionSheetStripe().client,
    store: createMemoryCustomerStore(),
    prices: { [PRICE]: 'subscription' },
  });

  it('refuses a stripe client or a store that lacks a call', () => {
    expect(() => defineSubscriptionSheetConfig({ ...base(), stripe: undefined as never })).toThrow(
      TypeError,
    );
    expect(() => defineSubscriptionSheetConfig({ ...base(), stripe: {} as never })).toThrow(
      /subscriptions/,
    );
    for (const name of ['list', 'retrieve', 'create'] as const) {
      const client = base().stripe;
      const stripe = { ...client, subscriptions: { ...client.subscriptions, [name]: undefined } };
      expect(() => defineSubscriptionSheetConfig({ ...base(), stripe })).toThrow(TypeError);
    }
    expect(() => defineSubscriptionSheetConfig({ ...base(), store: {} as never })).toThrow(/store/);
  });

  it('refuses an empty allowlist, a bad price id and a bad mode', () => {
    expect(() => defineSubscriptionSheetConfig({ ...base(), prices: {} })).toThrow(/at least one/);
    expect(() =>
      defineSubscriptionSheetConfig({ ...base(), prices: { nope: 'subscription' } }),
    ).toThrow(TypeError);
    expect(() =>
      defineSubscriptionSheetConfig({ ...base(), prices: { [PRICE]: 'setup' as never } }),
    ).toThrow(TypeError);
  });

  it('copies the allowlist, so editing the list passed in later cannot widen it', () => {
    const prices: Record<string, 'subscription' | 'payment'> = { [PRICE]: 'subscription' };
    const config = defineSubscriptionSheetConfig({ ...base(), prices });
    prices['price_added'] = 'subscription';
    expect(Object.keys(config.prices)).toEqual([PRICE]);
  });

  it('checks the quantities and the trial days, and needs a trial store for a trial', () => {
    expect(() => defineSubscriptionSheetConfig({ ...base(), quantities: { [PRICE]: 0 } })).toThrow(
      /quantities/,
    );
    const trials = createMemoryTrialStore();
    const ok = defineSubscriptionSheetConfig({ ...base(), trialDays: { [PRICE]: 30 }, trials });
    expect(ok.trialDays).toEqual({ [PRICE]: 30 });
    for (const days of [0, 731, 1.5, '14', null, Number.NaN]) {
      expect(() =>
        defineSubscriptionSheetConfig({ ...base(), trialDays: { [PRICE]: days as never }, trials }),
      ).toThrow(/trialDays/);
    }
    expect(() =>
      defineSubscriptionSheetConfig({ ...base(), trialDays: { price_unknown1: 5 }, trials }),
    ).toThrow(/trialDays/);
    expect(() =>
      defineSubscriptionSheetConfig({ ...base(), trialDays: [] as never, trials }),
    ).toThrow(/trialDays/);
    expect(() => defineSubscriptionSheetConfig({ ...base(), trialDays: { [PRICE]: 14 } })).toThrow(
      /trials store/,
    );
    expect(() =>
      defineSubscriptionSheetConfig({ ...base(), trialDays: { [PRICE]: 14 }, trials: {} as never }),
    ).toThrow(/trials store/);
    expect(() => defineSubscriptionSheetConfig({ ...base(), trialDays: {} })).not.toThrow();
  });

  it('refuses a trial on a price that is sold in payment mode', () => {
    expect(() =>
      defineSubscriptionSheetConfig({
        ...base(),
        prices: { [PRICE]: 'subscription', price_oneoff1: 'payment' },
        trialDays: { price_oneoff1: 7 },
        trials: createMemoryTrialStore(),
      }),
    ).toThrow(/subscription price ids/);
  });
});

describe('what the subscription sheet can reach', () => {
  it('has no way to grant access: its source imports no database, entitlement, claims or subscription module and names no claim call', () => {
    const text = readFileSync('src/payment-sheet/create-subscription-sheet.ts', 'utf8');
    const imports = [...text.matchAll(/from '([^']+)'/g)].map((m) => m[1] ?? '');
    expect(imports.length).toBeGreaterThan(0);
    expect(
      imports.filter((i) => /entitle|claims|firestore|firebase|subscriptions\//i.test(i)),
    ).toEqual([]);
    expect(text).not.toMatch(/setCustomUserClaims|\.collection\(|runTransaction/);
  });
});
