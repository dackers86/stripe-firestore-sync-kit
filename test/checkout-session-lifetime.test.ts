import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  createCheckoutSession,
  createEmbeddedCheckoutSession,
  defineCheckoutConfig,
} from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { sessionExpiry } from '../src/checkout/session-expiry.js';
import { createFakeStripe } from './support/fake-stripe.js';

const PAY = 'price_fakePayment1';
const SUB = 'price_fakeSubscribe1';
const UID = 'uid-fake-001';
const START = Date.parse('2026-12-28T12:00:00Z');
const SECONDS = START / 1000;

function base(minutes?: unknown) {
  const fake = createFakeStripe({ clock: () => START });
  return {
    fake,
    input: {
      stripe: fake.client,
      store: createMemoryCustomerStore(),
      prices: { [PAY]: 'payment', [SUB]: 'subscription' } as const,
      successUrls: ['https://app.example.test/done'],
      cancelUrls: ['https://app.example.test/cancel'],
      returnUrls: ['https://app.example.test/return'],
      now: () => START,
      sleep: () => Promise.resolve(),
      ...(minutes === undefined ? {} : { sessionLifetimeMinutes: minutes as number }),
    },
  };
}

describe('sessionLifetimeMinutes: how long a Checkout session stays open', () => {
  it('sends nothing when it is not set', async () => {
    const { fake, input } = base();
    await createCheckoutSession(input)({ uid: UID, priceId: PAY });
    await createCheckoutSession(input)({ uid: 'uid-fake-002', priceId: SUB });
    expect(fake.sessionCalls).toHaveLength(2);
    for (const call of fake.sessionCalls) expect(call).not.toHaveProperty('expires_at');
  });

  it('sets expires_at on a one-off and on a subscription session', async () => {
    const { fake, input } = base(60);
    const checkout = createCheckoutSession(input);
    expect(await checkout({ uid: UID, priceId: PAY })).toMatchObject({ ok: true });
    expect(await checkout({ uid: 'uid-fake-002', priceId: SUB })).toMatchObject({ ok: true });
    expect(fake.sessionCalls.map((call) => call.expires_at)).toEqual([
      SECONDS + 3600,
      SECONDS + 3600,
    ]);
  });

  it('sets it on the embedded form too', async () => {
    const { fake, input } = base(120);
    const embedded = createEmbeddedCheckoutSession(input);
    await embedded({ uid: UID, priceId: PAY });
    expect(fake.sessionCalls[0]?.expires_at).toBe(SECONDS + 7200);
  });

  it('keeps a few seconds of margin at both limits of Stripe', () => {
    expect(sessionExpiry(START, 30) - SECONDS).toBeGreaterThan(30 * 60);
    expect(sessionExpiry(START, 1440) - SECONDS).toBeLessThan(24 * 60 * 60);
    expect(sessionExpiry(START + 999, 60)).toBe(SECONDS + 3600);
  });

  it('does not change which open subscription session is handed out again', async () => {
    const { fake, input } = base(60);
    const checkout = createCheckoutSession(input);
    const first = await checkout({ uid: UID, priceId: SUB });
    const second = await checkout({ uid: UID, priceId: SUB });
    expect(second).toEqual(first);
    expect(fake.sessionCalls).toHaveLength(1);
  });

  it.each([29, 1441, 0, -30, 60.5, Number.NaN, Number.POSITIVE_INFINITY, '60', null, true])(
    'refuses %j when the config is defined, before any call',
    (value) => {
      const { input } = base();
      expect(() =>
        defineCheckoutConfig({ ...input, sessionLifetimeMinutes: value as number }),
      ).toThrow(TypeError);
      expect(() =>
        createCheckoutSession({ ...input, sessionLifetimeMinutes: value as number }),
      ).toThrow(TypeError);
    },
  );

  it.each([30, 45, 1440])('accepts %j', (value) => {
    const { input } = base(value);
    expect(() => createCheckoutSession(input)).not.toThrow();
  });

  it('is described in the guide, with the note on open sessions', () => {
    const guide = readFileSync('docs/installation-guide.md', 'utf8');
    expect(guide).toMatch(/\| `sessionLifetimeMinutes`/);
    expect(guide).toContain('30 to 1440');
    expect(guide).toContain('A session that is already open keeps the time it was made with');
  });
});
