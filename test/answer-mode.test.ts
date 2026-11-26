import { describe, expect, it } from 'vitest';
import * as kit from '../src/index.js';
import {
  createFakePaymentSheetStripe,
  PRICE_ONE_OFF,
} from './support/fake-payment-sheet-stripe.js';
import { createFakePortalStripe } from './support/fake-portal-stripe.js';
import { createFakeStripe } from './support/fake-stripe.js';
import {
  createFakeSubscriptionSheetStripe,
  PRICE_RECURRING,
} from './support/fake-subscription-sheet-stripe.js';

type Mode = 'live' | 'test';
const MODES: Mode[] = ['test', 'live'];
/** Every value an answer's `livemode` may arrive with, including missing and malformed ones. */
const VALUES: unknown[] = [false, true, undefined, null, 'false', 'true', 0, 1];
const UID = 'uid-fake-001';

/** One function over a fake client of the mode, in which one part of what Stripe answers carries `value` as its `livemode`. */
interface Subject {
  /** The parts of the answers that carry `livemode`. */
  readonly parts: readonly string[];
  run(mode: Mode, part: string, value: unknown): Promise<string>;
}

/** The `livemode` of each part: the mode's own, apart from the one under test. */
const answers =
  (mode: Mode, part: string, value: unknown) =>
  (name: string): never =>
    (name === part ? value : mode === 'live') as never;

const outcome = (result: { readonly ok: boolean; readonly code?: string }): string =>
  result.ok ? 'ok' : (result.code ?? '');

const SUBJECTS: Record<string, Subject> = {
  checkout: {
    parts: ['session'],
    async run(mode, part, value) {
      const of = answers(mode, part, value);
      const { client } = createFakeStripe({
        session: { url: 'https://checkout.stripe.com/c/pay/cs_fake', livemode: of('session') },
      });
      const checkout = kit.createCheckoutSession({
        stripe: { ...client, mode } as never,
        store: kit.createMemoryCustomerStore(),
        prices: { price_1: 'payment' },
        successUrls: ['https://app.example/ok'],
        cancelUrls: ['https://app.example/no'],
      });
      return outcome(await checkout({ uid: UID, priceId: 'price_1' }));
    },
  },
  portal: {
    parts: ['session'],
    async run(mode, part, value) {
      const of = answers(mode, part, value);
      const { client } = createFakePortalStripe({
        session: { url: 'https://billing.stripe.com/p/session/fake', livemode: of('session') },
      });
      const store = kit.createMemoryCustomerStore();
      await store.putIfAbsent(UID, 'cus_1');
      const portal = kit.createPortalSession({
        stripe: { ...client, mode } as never,
        store,
        returnUrls: ['https://app.example/account'],
      });
      return outcome(await portal({ uid: UID }));
    },
  },
  'payment sheet': {
    parts: ['price', 'key', 'intent'],
    async run(mode, part, value) {
      const of = answers(mode, part, value);
      const { client } = createFakePaymentSheetStripe({
        prices: { price_oneoff1: { ...PRICE_ONE_OFF, livemode: of('price') } },
        key: { secret: 'ek_fake', livemode: of('key') },
        intent: { client_secret: 'pi_fake_secret', livemode: of('intent') },
      });
      const sheet = kit.createPaymentSheet({
        stripe: { ...client, mode } as never,
        store: kit.createMemoryCustomerStore(),
        prices: { price_oneoff1: 'payment' },
      });
      return outcome(await sheet({ uid: UID, priceId: 'price_oneoff1' }));
    },
  },
  'subscription sheet': {
    parts: ['price', 'subscription', 'key'],
    async run(mode, part, value) {
      const of = answers(mode, part, value);
      const { client } = createFakeSubscriptionSheetStripe({
        prices: { price_recurring1: { ...PRICE_RECURRING, livemode: of('price') } },
        created: { livemode: of('subscription') },
        key: { secret: 'ek_fake', livemode: of('key') },
      });
      const sheet = kit.createSubscriptionSheet({
        stripe: { ...client, mode } as never,
        store: kit.createMemoryCustomerStore(),
        prices: { price_recurring1: 'subscription' },
      });
      return outcome(await sheet({ uid: UID, priceId: 'price_recurring1' }));
    },
  },
  'price check': {
    parts: ['price'],
    async run(mode, part, value) {
      const of = answers(mode, part, value);
      const stripe = {
        mode,
        prices: { retrieve: () => Promise.resolve({ livemode: of('price'), recurring: null }) },
      };
      try {
        await kit.assertSupportedPrices({ stripe, prices: { price_1: 'payment' } });
        return 'ok';
      } catch (error) {
        return (error as { code: string }).code;
      }
    },
  },
};

describe.each(Object.entries(SUBJECTS))(
  '%s: key mode by the mode of the answer',
  (name, subject) => {
    const testRefusal = name === 'price check' ? 'live_price_refused' : 'live_mode_refused';

    it.each(MODES)('%s key: accepts only an answer of the same mode', async (mode) => {
      for (const part of subject.parts) {
        for (const value of VALUES) {
          const wanted =
            value === (mode === 'live') ? 'ok' : mode === 'test' ? testRefusal : 'mode_mismatch';
          expect(await subject.run(mode, part, value), `${part} ${String(value)}`).toBe(wanted);
        }
      }
    });
  },
);
