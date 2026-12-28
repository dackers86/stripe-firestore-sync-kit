import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createCheckoutSession } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createFakeStripe } from './support/fake-stripe.js';

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const WITH_ID = 'https://app.example.test/done?session_id={CHECKOUT_SESSION_ID}';
const OTHER = 'https://app.example.test/other';
const CANCEL = 'https://app.example.test/cancelled';

describe('a hosted success url may hold the session id placeholder', () => {
  it('sends the listed entry to Stripe as it is, as the default and as the request', async () => {
    const fake = createFakeStripe();
    const checkout = createCheckoutSession({
      stripe: fake.client,
      store: createMemoryCustomerStore(),
      prices: { price_once: 'payment' },
      successUrls: [WITH_ID, OTHER],
      cancelUrls: [CANCEL],
    });
    expect(await checkout({ uid: 'uid-1', priceId: 'price_once' })).toMatchObject({ ok: true });
    expect(
      await checkout({ uid: 'uid-1', priceId: 'price_once', successUrl: WITH_ID }),
    ).toMatchObject({ ok: true });
    expect(fake.sessionCalls.map((call) => call.success_url)).toEqual([WITH_ID, WITH_ID]);
  });

  it('refuses the same address with another query string', async () => {
    const fake = createFakeStripe();
    const checkout = createCheckoutSession({
      stripe: fake.client,
      store: createMemoryCustomerStore(),
      prices: { price_once: 'payment' },
      successUrls: [WITH_ID],
      cancelUrls: [CANCEL],
    });
    const result = await checkout({
      uid: 'uid-1',
      priceId: 'price_once',
      successUrl: 'https://app.example.test/done?session_id=cs_test_1',
    });
    expect(result).toEqual({ ok: false, code: 'url_not_allowed' });
  });
});

describe('the pages say what the success page does', () => {
  it('has an After the redirect section that names the stored documents, the wait and the token', () => {
    const guide = read('docs/installation-guide.md');
    const start = guide.indexOf('### After the redirect');
    expect(start).toBeGreaterThan(0);
    const section = guide.slice(start, guide.indexOf('### Embedded Checkout', start));
    for (const phrase of [
      'Do not give access because the success page was opened',
      '`stripeSubscriptions`',
      '`stripePayments`',
      'about a minute',
      '`getIdToken(true)`',
      '{CHECKOUT_SESSION_ID}',
    ]) {
      expect(section, phrase).toContain(phrase);
    }
  });

  it('points the first payment page and the concept page to it', () => {
    expect(read('docs/first-payment-test-mode.md')).toContain(
      'installation-guide.md#after-the-redirect',
    );
    expect(read('okf/concepts/checkout-session.md')).toContain(
      '`{CHECKOUT_SESSION_ID}` in it is replaced',
    );
  });
});
