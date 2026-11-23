import { createMemoryCustomerStore } from '../../src/checkout/memory-store.js';
import {
  createSubscriptionSheet,
  type SubscriptionSheetConfigInput,
  type SubscriptionSheetLogEntry,
} from '../../src/payment-sheet/create-subscription-sheet.js';
import {
  createFakeSubscriptionSheetStripe,
  type FakeSubscriptionSheetOptions,
} from './fake-subscription-sheet-stripe.js';

export const PRICE = 'price_recurring1';
export const UID = 'uid-fake-001';
export const NOW = Date.parse('2026-11-23T10:00:00Z');

export function setupSheet(
  options: FakeSubscriptionSheetOptions = {},
  extra: Partial<SubscriptionSheetConfigInput> = {},
) {
  const fake = createFakeSubscriptionSheetStripe(options);
  const store = createMemoryCustomerStore();
  const logs: SubscriptionSheetLogEntry[] = [];
  const clock = { ms: NOW };
  const sheet = createSubscriptionSheet({
    stripe: fake.client,
    store,
    prices: { [PRICE]: 'subscription', price_oneoff1: 'payment' },
    log: (entry) => logs.push(entry),
    now: () => clock.ms,
    sleep: () => new Promise((resolve) => setTimeout(resolve, 0)), // a real turn of the event loop, no real waiting
    ...extra,
  });
  return { fake, store, logs, sheet, clock };
}
