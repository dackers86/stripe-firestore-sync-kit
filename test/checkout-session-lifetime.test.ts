import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  createCheckoutSession,
  createEmbeddedCheckoutSession,
  defineCheckoutConfig,
} from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { sessionExpiry, windowedSessionExpiry } from '../src/checkout/session-expiry.js';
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
    // a one-off is counted from now; a subscription session from the end of the ten-minute window of its idempotency key
    expect(fake.sessionCalls.map((call) => call.expires_at)).toEqual([
      SECONDS + 3600,
      SECONDS + 3600 + 600,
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

describe('sessionLifetimeMinutes with a subscription price: one body for one idempotency key', () => {
  const TEN_MINUTES = 10 * 60 * 1000;

  /** Two calls of one user at the same moment of the ten-minute window, Stripe's clock a few seconds apart between them. */
  async function twoCallsAtOnce(minutes: number, secondsApart: number) {
    let time = Date.parse('2026-12-28T12:00:03Z');
    const waiting: (() => void)[] = [];
    let arrived = 0;
    const fake = createFakeStripe({
      clock: () => time,
      pause: async (call) => {
        if (call !== 'sessions.create') return;
        arrived += 1;
        await new Promise<void>((resolve) => waiting.push(resolve));
      },
    });
    const checkout = createCheckoutSession({
      stripe: fake.client,
      store: createMemoryCustomerStore(),
      prices: { [SUB]: 'subscription' },
      successUrls: ['https://app.example.test/done'],
      cancelUrls: ['https://app.example.test/cancel'],
      now: () => time,
      sleep: () => Promise.resolve(),
      sessionLifetimeMinutes: minutes,
    });
    const first = checkout({ uid: UID, priceId: SUB });
    while (arrived < 1) await new Promise((resolve) => setTimeout(resolve, 0));
    time += secondsApart * 1000;
    const second = checkout({ uid: UID, priceId: SUB });
    while (arrived < 2) await new Promise((resolve) => setTimeout(resolve, 0));
    for (const release of waiting) release();
    return { fake, results: await Promise.all([first, second]) };
  }

  it.each([30, 60, 1440])(
    'sends the same expires_at for the same key, whatever the second (%j minutes)',
    async (minutes) => {
      const { fake, results } = await twoCallsAtOnce(minutes, 7);
      expect(fake.sessionKeys[0]).toBe(fake.sessionKeys[1]);
      expect(fake.sessionCalls[1]?.expires_at).toBe(fake.sessionCalls[0]?.expires_at);
      expect(results.every((result) => result.ok)).toBe(true);
      expect(fake.sessions).toHaveLength(1);
    },
  );

  it.each([30, 45, 60, 1439, 1440])(
    'keeps expires_at inside Stripe limits at every second of the window (%j minutes)',
    (minutes) => {
      const windowStart = Date.parse('2026-12-28T12:10:00Z');
      const expiries = new Set<number>();
      for (let second = 0; second < TEN_MINUTES / 1000; second += 1) {
        const now = windowStart + second * 1000 + 999;
        const expiry = windowedSessionExpiry(now, minutes, TEN_MINUTES);
        expiries.add(expiry);
        const left = expiry - Math.floor(now / 1000);
        expect(left).toBeGreaterThanOrEqual(30 * 60 + 30);
        expect(left).toBeLessThanOrEqual(24 * 60 * 60 - 30);
        expect(left).toBeGreaterThanOrEqual(Math.min(minutes * 60, 24 * 60 * 60 - 630));
      }
      expect(expiries.size).toBe(1);
    },
  );

  it('moves to the next value when the next window starts', () => {
    const start = Date.parse('2026-12-28T12:10:00Z');
    expect(windowedSessionExpiry(start + TEN_MINUTES, 60, TEN_MINUTES)).toBe(
      windowedSessionExpiry(start, 60, TEN_MINUTES) + 600,
    );
  });
});
